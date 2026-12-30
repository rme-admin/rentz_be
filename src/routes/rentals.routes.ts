import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireAdminOrPerm, requirePortalPerm, hasUserPortalPerm, requireRole } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import {
  computeRentalCost,
  computeEndDateForPlan,
  computeInclusiveDays,
  ItemRates,
} from "../utils/rates";
import {
  createRazorpayRefund,
  getRazorpayConfigFromDb,
  verifyRazorpaySignature,
} from "../services/razorpay.service";
import { resolveDeleteAction } from "../utils/deletePolicy";
import {
  getEkycMaskRulesFromDb,
  serializeItem,
  serializeRentalRequest,
  ViewerRoleType,
} from "../utils/serializers";
import { sendRentalStatusEmail } from "../services/email.service";
import { getCashfreeConfigFromDb } from "../services/cashfree.service";

const router = Router();

const createRentalSchema = z.object({
  itemId: z.string().min(1),
  quantity: z.number().int().min(1).default(1),
  duration: z.object({
    startDate: z.string().min(1),
    endDate: z.string().min(1),
    totalDays: z.number().int().positive(),
    rateTier: z.enum(["hourly", "daily", "weekly", "monthly"]),
    planCount: z.number().int().positive().optional(),
  }),
  fulfillmentChosen: z.enum(["delivery", "pickup"]),
  deliveryAddress: z.string().optional(),
  selectedPickupHubId: z.string().optional(),
  submittedIdProofs: z
    .array(
      z.object({
        idType: z.string(),
        idNumber: z.string(),
        documentUrl: z.string(),
      })
    )
    .default([]),
  liveSelfieUrl: z.string().optional(),
});

const quoteSchema = z.object({
  itemId: z.string().min(1),
  quantity: z.number().int().min(1).default(1),
  rateTier: z.enum(["hourly", "daily", "weekly", "monthly"]),
  startDate: z.string().min(1),
  planCount: z.number().int().min(1).default(1),
  endDate: z.string().optional(),
  useManualEndDate: z.boolean().optional().default(false),
  fulfillmentChosen: z.enum(["delivery", "pickup"]).default("delivery"),
});

async function calculateServerBookingQuote(params: {
  item: {
    id: string;
    rates: unknown;
    deliveryFeeRange: unknown;
    safetyDeposit: number;
    stock: number;
    lateFeeDailyPercent: number;
    lateFeePerDay: number;
    owner?: { linkedHubId?: string | null; phone?: string | null } | null;
    pickupHubs?: Array<{ hubId: string; hub: { id: string; name: string; phone: string | null } }>;
  };
  quantity: number;
  rateTier: "hourly" | "daily" | "weekly" | "monthly";
  startDate: string;
  planCount: number;
  endDateInput?: string;
  useManualEndDate?: boolean;
  fulfillmentChosen: "delivery" | "pickup";
}) {
  const safeQty = Math.max(1, Math.min(params.quantity, Math.max(1, params.item.stock)));
  const rates = params.item.rates as unknown as ItemRates;
  const deliveryFeeRange = params.item.deliveryFeeRange as {
    min: number;
    max: number;
    defaultEstimate: number;
  };

  const resolvedEndDate =
    params.useManualEndDate && params.endDateInput
      ? params.endDateInput
      : computeEndDateForPlan(params.startDate, params.rateTier, params.planCount);

  let durationUnits: number;
  if (params.rateTier === "hourly") {
    durationUnits = Math.max(1, params.planCount);
  } else if (params.rateTier === "daily") {
    const inclusive = computeInclusiveDays(params.startDate, resolvedEndDate);
    durationUnits = Math.max(1, inclusive - 1);
  } else {
    durationUnits = computeInclusiveDays(params.startDate, resolvedEndDate);
  }

  const {
    rateTier: appliedTier,
    baseRental: unitBaseRental,
    billingUnits,
  } = computeRentalCost(rates, durationUnits, params.rateTier, {
    startDate: params.startDate,
    endDate: resolvedEndDate,
    planCount: params.planCount,
  });

  const baseRental = unitBaseRental * safeQty;
  const safetyDeposit = params.item.safetyDeposit * safeQty;
  const estimatedDeliveryFee =
    params.fulfillmentChosen === "delivery" ? deliveryFeeRange.defaultEstimate : 0;

  const [feeCfgRow, cashfreeCfg] = await Promise.all([
    prisma.platformConfig.findUnique({ where: { key: "fee_config" } }),
    getCashfreeConfigFromDb(),
  ]);
  const feeCfgVal = (feeCfgRow?.value as { renterConvenienceFee?: number } | null) || {};
  const platformFee = Math.max(0, Number(feeCfgVal.renterConvenienceFee || 0));
  const upfrontPayableTotal = safetyDeposit + estimatedDeliveryFee + platformFee;

  let hubName = "";
  let hubPhone = "";
  const ownerLinkedHubId = params.item.owner?.linkedHubId;
  if (ownerLinkedHubId) {
    const matchedHub =
      params.item.pickupHubs?.find((ph) => ph.hub.id === ownerLinkedHubId)?.hub ||
      (await prisma.pickupHub.findUnique({
        where: { id: ownerLinkedHubId },
        select: { id: true, name: true, phone: true },
      }));
    if (matchedHub) {
      hubName = matchedHub.name;
      hubPhone = matchedHub.phone || "";
    }
  }
  if (!hubPhone && params.item.pickupHubs?.[0]?.hub) {
    hubName = hubName || params.item.pickupHubs[0].hub.name;
    hubPhone = params.item.pickupHubs[0].hub.phone || "";
  }

  return {
    quantity: safeQty,
    startDate: params.startDate,
    endDate: resolvedEndDate,
    totalDays: durationUnits,
    billingUnits,
    rateTier: appliedTier,
    baseRental,
    safetyDeposit,
    estimatedDeliveryFee,
    platformFee,
    upfrontPayableTotal,
    extensionDeadlineHours: cashfreeCfg.extensionDeadlineHours || 32,
    lateFeeDailyPercent: params.item.lateFeeDailyPercent,
    lateFeePerDay: params.item.lateFeePerDay,
    hubName,
    hubPhone,
  };
}

// POST /api/rentals/calculate-quote — Server-authoritative duration & price quote
router.post("/calculate-quote", async (req, res) => {
  const data = quoteSchema.parse(req.body);
  const item = await prisma.item.findUnique({
    where: { id: data.itemId },
    include: { owner: true, pickupHubs: { include: { hub: true } } },
  });
  if (!item) {
    throw new AppError("Item not found", 404);
  }
  const quote = await calculateServerBookingQuote({
    item,
    quantity: data.quantity,
    rateTier: data.rateTier,
    startDate: data.startDate,
    planCount: data.planCount,
    endDateInput: data.endDate,
    useManualEndDate: data.useManualEndDate,
    fulfillmentChosen: data.fulfillmentChosen,
  });
  res.json({ quote });
});

router.get("/", requireAuth, async (req, res) => {
  const { scope, status } = req.query;

  const where: Record<string, unknown> = { deletedAt: null };
  if (status) {
    where.status = String(status);
  }

  if (req.user!.role === "admin" && scope !== "renter" && scope !== "owner") {
    // Admin sees all
  } else if (scope === "owner") {
    where.item = { ownerId: req.user!.id };
  } else if (scope === "renter") {
    where.renterId = req.user!.id;
  } else {
    where.OR = [
      { renterId: req.user!.id },
      { item: { ownerId: req.user!.id } },
    ];
  }

  const requests = await prisma.rentalRequest.findMany({
    where,
    include: { renter: true, review: true },
    orderBy: { createdAt: "desc" },
  });

  const viewerRole: ViewerRoleType =
    req.user!.role === "admin" ? "admin" : req.user!.role === "employee" ? "employee" : "user";
  const maskRules = viewerRole === "admin" ? undefined : await getEkycMaskRulesFromDb();
  res.json({
    requests: requests.map((r) =>
      serializeRentalRequest(r, {
        maskSensitive: viewerRole !== "admin",
        viewerRole,
        maskRules,
      })
    ),
  });
});

router.get("/:id", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const request = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { renter: true, item: true, review: true },
  });

  if (!request || request.deletedAt) {
    throw new AppError("Rental request not found", 404);
  }

  if (
    req.user!.role !== "admin" &&
    request.renterId !== req.user!.id &&
    request.item.ownerId !== req.user!.id
  ) {
    throw new AppError("Not authorized to view this rental request", 403);
  }

  const viewerRole: ViewerRoleType =
    req.user!.role === "admin" ? "admin" : req.user!.role === "employee" ? "employee" : "user";
  const maskRules = viewerRole === "admin" ? undefined : await getEkycMaskRulesFromDb();
  res.json({
    request: serializeRentalRequest(request, {
      maskSensitive: viewerRole !== "admin",
      viewerRole,
      maskRules,
    }),
  });
});

router.post("/", requireAuth, requirePortalPerm("user-portal-booking"), async (req, res) => {
  const data = createRentalSchema.parse(req.body);
  if (!data.liveSelfieUrl || !data.liveSelfieUrl.trim()) {
    throw new AppError(
      "Please capture a live front-camera photo before submitting your booking.",
      400
    );
  }

  const item = await prisma.item.findUnique({
    where: { id: data.itemId },
    include: { owner: true, pickupHubs: { include: { hub: true } } },
  });

  if (!item) {
    throw new AppError("Item not found", 404);
  }
  if (item.stock < 1) {
    throw new AppError("Item is currently out of stock", 400);
  }
  if (data.quantity > item.stock) {
    throw new AppError(
      `Requested quantity (${data.quantity}) exceeds available stock (${item.stock})`,
      400
    );
  }

  // Block new bookings if user has any OVERDUE rental
  const overdueRental = await prisma.rentalRequest.findFirst({
    where: { renterId: req.user!.id, status: "OVERDUE" },
  });
  if (overdueRental) {
    throw new AppError(
      `You have an overdue rental (${overdueRental.id}). Please return and settle it before booking new items.`,
      403
    );
  }

  // Enforce mandatory DigiLocker eKYC + 1-year expiry / admin re-verify + age & PAN gating
  const ekyc = (req.user!.ekycData as Record<string, unknown> | null) || {};
  if (!ekyc.digilockerVerified) {
    throw new AppError("Please complete DigiLocker eKYC verification before booking.", 403);
  }
  if (ekyc.forceReverify === true) {
    throw new AppError(
      "Admin has requested eKYC re-verification. Please re-verify via DigiLocker before booking.",
      403
    );
  }
  if (
    typeof ekyc.ekycExpiresAt === "string" &&
    new Date(ekyc.ekycExpiresAt).getTime() < Date.now()
  ) {
    throw new AppError(
      "Your DigiLocker eKYC has expired (1-year validity). Please re-verify via DigiLocker.",
      403
    );
  }

  const cashfreeCfg = await getCashfreeConfigFromDb();
  const isHighValue = item.safetyDeposit > cashfreeCfg.highValueThreshold;
  const userAge = typeof ekyc.age === "number" ? ekyc.age : 0;

  if (isHighValue) {
    if (userAge < 18) {
      throw new AppError(
        `Age 18+ is required for items valued above ₹${cashfreeCfg.highValueThreshold.toLocaleString("en-IN")}.`,
        403
      );
    }
    if (!ekyc.panVerified && !(cashfreeCfg.ekycMode === "manual" && ekyc.status === "VERIFIED" && Boolean(ekyc.panNumber))) {
      throw new AppError(
        `PAN verification is required for rentals valued above ₹${cashfreeCfg.highValueThreshold.toLocaleString("en-IN")}.`,
        403
      );
    }
  }

  const deliveryFeeRange = item.deliveryFeeRange as {
    min: number;
    max: number;
    defaultEstimate: number;
  };

  // Recompute duration & pricing authoritatively on backend so client price manipulation is impossible
  const serverQuote = await calculateServerBookingQuote({
    item,
    quantity: data.quantity,
    rateTier: data.duration.rateTier,
    startDate: data.duration.startDate,
    planCount: data.duration.planCount || data.duration.totalDays,
    endDateInput: data.duration.endDate,
    useManualEndDate: !data.duration.planCount,
    fulfillmentChosen: data.fulfillmentChosen,
  });

  const baseRental = serverQuote.baseRental;
  const estimatedDeliveryFee = serverQuote.estimatedDeliveryFee;
  const safetyDeposit = serverQuote.safetyDeposit;
  const platformFee = serverQuote.platformFee;
  // Upfront payable = Advance Deposit + Delivery Charge + Platform Fee (Rent is deducted from deposit on return)
  const totalAdvance = serverQuote.upfrontPayableTotal;

  const selectedHub =
    data.fulfillmentChosen === "pickup" && data.selectedPickupHubId
      ? item.pickupHubs.find((ph) => ph.hubId === data.selectedPickupHubId)?.hub ?? null
      : null;

  const rates = item.rates as unknown as ItemRates;
  const randomNum = Math.floor(1000 + Math.random() * 9000);
  const requestId = `RZ-2026-${randomNum}`;
  const itemSnapshot = serializeItem(item);

  const rulesRow = await prisma.platformConfig.findUnique({
    where: { key: "customer_verification_rules" },
  });
  const rules = (rulesRow?.value as {
    enabled?: boolean;
    requireForAll?: boolean;
    minItemValue?: number;
    minDailyRate?: number;
    requireForLowRatingBelow?: number;
    requireForOverdueOrRejectedHistory?: boolean;
    requireForUnverifiedEkyc?: boolean;
  } | null) || {
    enabled: true,
    requireForAll: false,
    minItemValue: 5000,
    minDailyRate: 0,
    requireForLowRatingBelow: 4.0,
    requireForOverdueOrRejectedHistory: true,
    requireForUnverifiedEkyc: true,
  };

  let needsCustomerVerification = false;
  if (rules.enabled !== false) {
    if (rules.requireForAll) {
      needsCustomerVerification = true;
    } else {
      if ((rules.minItemValue ?? 0) > 0 && safetyDeposit >= (rules.minItemValue ?? 0)) {
        needsCustomerVerification = true;
      }
      if ((rules.minDailyRate ?? 0) > 0 && (rates.daily ?? 0) >= (rules.minDailyRate ?? 0)) {
        needsCustomerVerification = true;
      }
      if (
        (rules.requireForLowRatingBelow ?? 0) > 0 &&
        (req.user!.rating ?? 4.8) < (rules.requireForLowRatingBelow ?? 0)
      ) {
        needsCustomerVerification = true;
      }
      if (
        rules.requireForUnverifiedEkyc &&
        !ekyc.digilockerVerified &&
        ekyc.status !== "VERIFIED" &&
        ekyc.status !== "APPROVED"
      ) {
        needsCustomerVerification = true;
      }
      if (!needsCustomerVerification && rules.requireForOverdueOrRejectedHistory) {
        const badHistory = await prisma.rentalRequest.findFirst({
          where: {
            renterId: req.user!.id,
            status: { in: ["OVERDUE", "REJECTED"] },
          },
          select: { id: true },
        });
        if (badHistory) needsCustomerVerification = true;
      }
    }
  }

  const initialStatus = needsCustomerVerification ? "PENDING_ADMIN_KYC" : "PENDING_APPROVAL";

  const created = await prisma.rentalRequest.create({
    data: {
      id: requestId,
      itemId: item.id,
      itemSnapshot,
      renterId: req.user!.id,
      quantity: data.quantity,
      submittedIdProofs: data.submittedIdProofs,
      liveSelfieUrl: data.liveSelfieUrl ?? null,
      fulfillmentChosen: data.fulfillmentChosen,
      deliveryAddress:
        data.fulfillmentChosen === "delivery"
          ? data.deliveryAddress || req.user!.address
          : null,
      selectedPickupHub: selectedHub ? (selectedHub as unknown as object) : undefined,
      deliveryFeeRange,
      finalizedDeliveryFee: estimatedDeliveryFee,
      duration: {
        startDate: serverQuote.startDate,
        endDate: serverQuote.endDate,
        totalDays: serverQuote.totalDays,
        rateTier: serverQuote.rateTier,
        ...(data.duration.planCount ? { planCount: data.duration.planCount } : {}),
      },
      financials: {
        baseRental,
        safetyDeposit,
        deliveryFee: estimatedDeliveryFee,
        platformFee,
        totalAdvancePaid: totalAdvance,
        lateDays: 0,
        latePenalty: 0,
        refundAmount: Math.max(0, safetyDeposit - baseRental),
        lateInterestRateDisplay: `${item.lateFeeDailyPercent}% / day (₹${item.lateFeePerDay}/day)`,
      },
      status: initialStatus,
      adminKycReview: {
        status: needsCustomerVerification ? "PENDING" : "AUTO_CLEARED",
        isNameMatched: !needsCustomerVerification,
        isPhotoMatched: !needsCustomerVerification,
        isDobMatched: !needsCustomerVerification,
        videoCallRequired: isHighValue,
        videoCallCompleted: false,
        videoCallLink: "",
        notes: needsCustomerVerification ? "" : "Auto-cleared by Customer Verification rules.",
      },
      agreement: {
        agreementId: `AGR-${randomNum}`,
        documentNumber: `DOC-RZ-2026-${randomNum}`,
        signedAt: null,
        signature: null,
        termsAgreed: false,
      },
      payment: {
        paymentId: null,
        orderId: null,
        paidAt: null,
        amountPaid: 0,
      },
      simulatedExtraDays: 0,
    },
    include: { renter: true },
  });

  // Remove from wishlist if it was saved there (each item is requested separately)
  await prisma.wishlistItem.deleteMany({
    where: { userId: req.user!.id, itemId: item.id },
  });

  // Remove any saved draft order for this item now that booking is submitted
  await prisma.draftOrder.deleteMany({
    where: { userId: req.user!.id, itemId: item.id },
  });

  sendRentalStatusEmail({
    to: req.user!.email,
    renterName: `${req.user!.firstName} ${req.user!.lastName}`,
    requestId: created.id,
    itemTitle: `${item.title} (Qty: ${data.quantity})`,
    status: initialStatus,
    note:
      initialStatus === "PENDING_ADMIN_KYC"
        ? "Your rental request has been submitted and is awaiting RentZ Customer Verification."
        : "Your rental request has been submitted and forwarded to the lender for approval.",
  }).catch(() => {});

  const serialized = serializeRentalRequest(created);
  res.status(201).json({
    request: serialized,
    requestId: created.id,
    referenceId: created.id,
  });
});

router.patch("/:id/admin-kyc", requireAuth, requireAdminOrPerm("requests-ekyc-action"), async (req, res) => {
  const id = String(req.params.id);
  const body = z
    .object({
      decision: z.enum(["APPROVED", "REJECTED", "NEED_INFO"]),
      isNameMatched: z.boolean().default(false),
      isPhotoMatched: z.boolean().default(false),
      isDobMatched: z.boolean().default(false),
      videoCallRequired: z.boolean().default(false),
      videoCallCompleted: z.boolean().default(false),
      videoCallLink: z.string().optional().default(""),
      notes: z.string().default(""),
      rejectionReason: z.string().optional(),
    })
    .parse(req.body);

  const existing = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { renter: true },
  });
  if (!existing) {
    throw new AppError("Rental request not found", 404);
  }

  const nextStatus =
    body.decision === "APPROVED"
      ? "PENDING_APPROVAL"
      : body.decision === "NEED_INFO"
      ? "ADMIN_KYC_NEED_INFO"
      : "REJECTED";

  const reviewerUser = req.user as typeof req.user & { rbacRole?: { name?: string } | null };
  const reviewedByName =
    `${req.user!.firstName} ${req.user!.lastName}`.trim() || req.user!.email;
  const reviewedByRole =
    reviewerUser.rbacRole?.name
      ? `${req.user!.role} (${reviewerUser.rbacRole.name})`
      : req.user!.role;
  const nowIso = new Date().toISOString();
  const prevAdminReview = existing.adminKycReview as { reviewHistory?: Record<string, unknown>[] } | null;
  const prevHistory = Array.isArray(prevAdminReview?.reviewHistory)
    ? prevAdminReview.reviewHistory
    : [];
  const roundEntry = {
    round: prevHistory.length + 1,
    status: body.decision,
    reviewedById: req.user!.id,
    reviewedByName,
    reviewedByEmail: req.user!.email,
    reviewedByRole,
    reviewedAt: nowIso,
    notes: body.notes,
  };

  const updated = await prisma.rentalRequest.update({
    where: { id },
    data: {
      status: nextStatus,
      rejectionReason:
        body.decision === "REJECTED"
          ? body.rejectionReason || body.notes || "eKYC verification failed."
          : null,
      adminKycReview: {
        status: body.decision,
        isNameMatched: body.isNameMatched,
        isPhotoMatched: body.isPhotoMatched,
        isDobMatched: body.isDobMatched,
        videoCallRequired: body.videoCallRequired,
        videoCallCompleted: body.videoCallCompleted,
        videoCallLink: body.videoCallLink,
        notes: body.notes,
        reviewedBy: reviewedByName,
        reviewedById: req.user!.id,
        reviewedByName,
        reviewedByEmail: req.user!.email,
        reviewedByRole,
        reviewedAt: nowIso,
        reviewHistory: [...prevHistory, roundEntry] as import("../../generated/prisma/client").Prisma.InputJsonValue,
      },
    },
    include: { renter: true },
  });

  const itemSnap = existing.itemSnapshot as { title?: string };
  sendRentalStatusEmail({
    to: existing.renter.email,
    renterName: `${existing.renter.firstName} ${existing.renter.lastName}`,
    requestId: existing.id,
    itemTitle: itemSnap.title || "Rental Equipment",
    status: nextStatus,
    note:
      body.decision === "APPROVED"
        ? "Your identity verification passed. Your request has been forwarded to the lender for final confirmation."
        : body.decision === "NEED_INFO"
        ? `Additional verification required: ${body.notes || "Please update your ID proof or complete video verification."}`
        : body.rejectionReason || body.notes || "eKYC verification rejected.",
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated) });
});

router.post("/:id/resubmit-kyc", requireAuth, requirePortalPerm("user-portal-rentals", "user-portal-booking"), async (req, res) => {
  const id = String(req.params.id);
  const body = z
    .object({
      submittedIdProofs: z
        .array(
          z.object({
            idType: z.string(),
            idNumber: z.string(),
            documentUrl: z.string(),
          })
        )
        .default([]),
      liveSelfieUrl: z.string().optional(),
      additionalDocUrl: z.string().optional(),
      customerResponseNote: z.string().optional(),
    })
    .parse(req.body);

  if (
    !body.liveSelfieUrl?.trim() &&
    !body.additionalDocUrl?.trim() &&
    !body.customerResponseNote?.trim() &&
    body.submittedIdProofs.length === 0
  ) {
    throw new AppError(
      "Please capture a new live photo, upload a document, or enter your clarification note.",
      400
    );
  }

  const existing = await prisma.rentalRequest.findUnique({ where: { id } });
  if (!existing) throw new AppError("Rental request not found", 404);
  if (existing.renterId !== req.user!.id) {
    throw new AppError("Not authorized", 403);
  }

  const prevReview = (existing.adminKycReview as Record<string, unknown> | null) || {};
  const existingProofs = Array.isArray(existing.submittedIdProofs)
    ? (existing.submittedIdProofs as Array<{ idType: string; idNumber: string; documentUrl: string }>)
    : [];
  const nextProofs =
    body.submittedIdProofs.length > 0
      ? body.submittedIdProofs
      : body.additionalDocUrl?.trim()
      ? [
          ...existingProofs,
          {
            idType: "Additional Verification Document",
            idNumber: "Follow-up",
            documentUrl: body.additionalDocUrl.trim(),
          },
        ]
      : existingProofs;

  const updated = await prisma.rentalRequest.update({
    where: { id },
    data: {
      submittedIdProofs: nextProofs as unknown as import("../../generated/prisma/client").Prisma.InputJsonValue,
      liveSelfieUrl: body.liveSelfieUrl?.trim() || existing.liveSelfieUrl,
      status: prevReview.requestedByRole === "owner" ? "PENDING_APPROVAL" : "PENDING_ADMIN_KYC",
      adminKycReview: {
        ...prevReview,
        status: "PENDING",
        customerResponseNote: body.customerResponseNote?.trim() || undefined,
        customerAdditionalDocUrl: body.additionalDocUrl?.trim() || undefined,
        customerRespondedAt: new Date().toISOString(),
      },
    },
    include: { renter: true },
  });

  res.json({ request: serializeRentalRequest(updated) });
});

router.patch("/:id/need-info", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const body = z
    .object({
      notes: z.string().min(1, "Please specify what additional details or photo you need."),
      videoCallRequired: z.boolean().default(false),
      videoCallLink: z.string().optional().default(""),
    })
    .parse(req.body);

  const existing = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { item: true, renter: true },
  });
  if (!existing) throw new AppError("Rental request not found", 404);

  const perms = Array.isArray((req.user as typeof req.user & { rbacRole?: { permissions?: unknown } })?.rbacRole?.permissions)
    ? ((req.user as typeof req.user & { rbacRole?: { permissions?: string[] } }).rbacRole?.permissions ?? [])
    : [];
  const isStaffAuthorized =
    req.user!.role === "admin" ||
    (req.user!.role === "employee" &&
      (perms.includes("*") ||
        perms.includes("requests-ekyc-action") ||
        perms.includes("orders-edit")));

  if (existing.item.ownerId !== req.user!.id && !isStaffAuthorized) {
    throw new AppError("Only the item lender or authorized RentZ staff can request more info.", 403);
  }
  if (!isStaffAuthorized && existing.item.ownerId === req.user!.id && !hasUserPortalPerm(req.user!, "lender-portal-dashboard")) {
    throw new AppError("Lender dashboard actions are currently restricted for your role.", 403);
  }

  const prevReview = (existing.adminKycReview as Record<string, unknown> | null) || {};
  const reviewerName = `${req.user!.firstName} ${req.user!.lastName}`.trim() || req.user!.email;

  const updated = await prisma.rentalRequest.update({
    where: { id },
    data: {
      status: "ADMIN_KYC_NEED_INFO",
      adminKycReview: {
        ...prevReview,
        status: "NEED_INFO",
        videoCallRequired: body.videoCallRequired,
        videoCallLink: body.videoCallLink,
        notes: body.notes.trim(),
        requestedByRole: req.user!.role,
        reviewedBy: reviewerName,
        reviewedAt: new Date().toISOString(),
      },
    },
    include: { renter: true },
  });

  sendRentalStatusEmail({
    to: existing.renter.email,
    renterName: `${existing.renter.firstName} ${existing.renter.lastName}`,
    requestId: existing.id,
    itemTitle: existing.item.title,
    status: "ADMIN_KYC_NEED_INFO",
    note: `Additional verification required before approval: ${body.notes.trim()}`,
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated) });
});

router.patch("/:id/review", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const { status, finalizedDeliveryFee, rejectionReason } = z
    .object({
      status: z.enum(["APPROVED_AWAITING_PAYMENT", "REJECTED", "ACTIVE"]),
      finalizedDeliveryFee: z.number().nonnegative().optional(),
      rejectionReason: z.string().optional(),
    })
    .parse(req.body);

  const existing = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { item: true, renter: true },
  });
  if (!existing) {
    throw new AppError("Rental request not found", 404);
  }
  const perms = Array.isArray((req.user as typeof req.user & { rbacRole?: { permissions?: unknown } })?.rbacRole?.permissions)
    ? ((req.user as typeof req.user & { rbacRole?: { permissions?: string[] } }).rbacRole?.permissions ?? [])
    : [];
  const isStaffAuthorized =
    req.user!.role === "admin" ||
    (req.user!.role === "employee" && (perms.includes("*") || perms.includes("orders-edit")));

  if (existing.item.ownerId !== req.user!.id && !isStaffAuthorized) {
    throw new AppError("Only the item owner or admin can review this request", 403);
  }
  if (status === "ACTIVE" && !isStaffAuthorized) {
    throw new AppError("Only administrators or authorized staff can manually activate a booking as paid", 403);
  }
  if (!isStaffAuthorized && existing.item.ownerId === req.user!.id && !hasUserPortalPerm(req.user!, "lender-portal-dashboard")) {
    throw new AppError("Lender dashboard actions are currently restricted for your role.", 403);
  }

  const currentFinancials = existing.financials as Record<string, number>;
  const existingPayment = (existing.payment as Record<string, unknown> | null) || {};
  const updatedFee =
    finalizedDeliveryFee !== undefined
      ? finalizedDeliveryFee
      : existing.finalizedDeliveryFee;
  const platformFee = Number(currentFinancials.platformFee || 0);
  // Upfront payable = Advance Deposit + Delivery Charge + Platform Fee (Rent is deducted on return)
  const totalAdvance = currentFinancials.safetyDeposit + updatedFee + platformFee;

  const updated = await prisma.$transaction(async (tx) => {
    if (status === "ACTIVE" && existing.status !== "ACTIVE") {
      await tx.item.update({
        where: { id: existing.itemId },
        data: { stock: { decrement: existing.quantity } },
      });
    }
    return tx.rentalRequest.update({
      where: { id },
      data: {
        status,
        finalizedDeliveryFee: updatedFee,
        financials: {
          ...currentFinancials,
          deliveryFee: updatedFee,
          totalAdvancePaid: totalAdvance,
        },
        ...(status === "ACTIVE"
          ? {
              payment: {
                ...existingPayment,
                paymentId: (existingPayment.paymentId as string) || `MANUAL_${Date.now()}`,
                method: (existingPayment.method as string) || "Admin Marked Paid",
                paidAt: (existingPayment.paidAt as string) || new Date().toISOString(),
                verifiedByAdmin: true,
              },
            }
          : {}),
        rejectionReason: status === "REJECTED" ? rejectionReason ?? null : null,
      },
      include: { renter: true },
    });
  });

  sendRentalStatusEmail({
    to: existing.renter.email,
    renterName: `${existing.renter.firstName} ${existing.renter.lastName}`,
    requestId: updated.id,
    itemTitle: existing.item.title,
    status,
    note:
      status === "ACTIVE"
        ? `Payment confirmed by RentZ admin! Your rental is now ACTIVE.`
        : status === "APPROVED_AWAITING_PAYMENT"
          ? `Approved! Please sign the agreement and pay ₹${totalAdvance} to activate your rental.`
          : `Rejection reason: ${rejectionReason || "Not specified"}`,
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated) });
});

router.post("/:id/mark-paid", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const { paymentId, orderId, method, transactionDate, proofUrl, note } = z
    .object({
      paymentId: z.string().optional(),
      orderId: z.string().optional(),
      method: z.string().optional(),
      transactionDate: z.string().optional(),
      proofUrl: z.string().optional(),
      note: z.string().optional(),
    })
    .parse(req.body || {});

  const perms = Array.isArray((req.user as typeof req.user & { rbacRole?: { permissions?: unknown } })?.rbacRole?.permissions)
    ? ((req.user as typeof req.user & { rbacRole?: { permissions?: string[] } }).rbacRole?.permissions ?? [])
    : [];
  const isStaffAuthorized =
    req.user!.role === "admin" ||
    (req.user!.role === "employee" && (perms.includes("*") || perms.includes("orders-edit")));
  if (!isStaffAuthorized) {
    throw new AppError("Only admin or authorized staff can mark an order as paid", 403);
  }

  const existing = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { item: true, renter: true },
  });
  if (!existing) {
    throw new AppError("Rental request not found", 404);
  }
  if (existing.status !== "APPROVED_AWAITING_PAYMENT") {
    throw new AppError(`Only APPROVED_AWAITING_PAYMENT orders can be marked paid (current: ${existing.status})`, 400);
  }

  const currentFinancials = existing.financials as Record<string, number>;
  const existingPayment = (existing.payment as Record<string, unknown> | null) || {};
  const platformFee = Number(currentFinancials.platformFee || 0);
  const deliveryFee = existing.finalizedDeliveryFee ?? currentFinancials.deliveryFee ?? 0;
  const totalAdvance = (currentFinancials.safetyDeposit || 0) + deliveryFee + platformFee;

  const updated = await prisma.$transaction(async (tx) => {
    await tx.item.update({
      where: { id: existing.itemId },
      data: { stock: { decrement: existing.quantity } },
    });
    return tx.rentalRequest.update({
      where: { id },
      data: {
        status: "ACTIVE",
        financials: {
          ...currentFinancials,
          deliveryFee,
          totalAdvancePaid: totalAdvance,
        },
        payment: {
          ...existingPayment,
          paymentId: paymentId?.trim() || `MANUAL_${Date.now()}`,
          orderId: orderId?.trim() || (existingPayment.orderId as string) || undefined,
          method: method?.trim() || "Direct / UPI / Cash (Marked Paid by Admin)",
          paidAt: transactionDate?.trim() || new Date().toISOString(),
          proofUrl: proofUrl?.trim() || undefined,
          verifiedByAdmin: true,
          note: note?.trim() || undefined,
        },
      },
      include: { renter: true },
    });
  });

  sendRentalStatusEmail({
    to: existing.renter.email,
    renterName: `${existing.renter.firstName} ${existing.renter.lastName}`,
    requestId: updated.id,
    itemTitle: existing.item.title,
    status: "ACTIVE",
    note: `Advance payment of ₹${totalAdvance} confirmed by RentZ admin. Your rental is now ACTIVE!`,
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated) });
});

router.post("/:id/sign-and-pay", requireAuth, requirePortalPerm("user-portal-booking", "user-portal-rentals"), async (req, res) => {
  const id = String(req.params.id);
  const { signature, paymentId, method, signatureImage, orderId, razorpaySignature } = z
    .object({
      signature: z.string().min(1),
      paymentId: z.string().min(1),
      method: z.string().min(1),
      signatureImage: z.string().optional(),
      orderId: z.string().optional(),
      razorpaySignature: z.string().optional(),
    })
    .parse(req.body);

  if (orderId && razorpaySignature !== undefined) {
    const validSig = await verifyRazorpaySignature(orderId, paymentId, razorpaySignature);
    if (!validSig) {
      throw new AppError("Razorpay payment signature verification failed.", 400);
    }
  }

  const existing = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { item: true, renter: true },
  });
  if (!existing) {
    throw new AppError("Rental request not found", 404);
  }
  if (existing.renterId !== req.user!.id && req.user!.role !== "admin") {
    throw new AppError("Not authorized", 403);
  }
  if (existing.item.stock < existing.quantity) {
    throw new AppError(
      `Insufficient stock (${existing.item.stock} available, ${existing.quantity} requested)`,
      400
    );
  }

  const financials = existing.financials as Record<string, number>;
  const deliveryFee = existing.finalizedDeliveryFee ?? financials.deliveryFee ?? 0;
  const platformFee = financials.platformFee || 0;
  const expectedUpfrontTotal = (financials.safetyDeposit || 0) + deliveryFee + platformFee;
  const agreement = existing.agreement as Record<string, unknown>;
  const now = new Date().toISOString();
  const suffix = existing.id.split("-")[2] || Date.now().toString().slice(-4);
  const invoiceNumber = `INV-RZ-2026-${suffix}`;

  const updated = await prisma.$transaction(async (tx) => {
    await tx.item.update({
      where: { id: existing.itemId },
      data: { stock: { decrement: existing.quantity } },
    });

    return tx.rentalRequest.update({
      where: { id },
      data: {
        status: "ACTIVE",
        financials: {
          ...financials,
          deliveryFee,
          totalAdvancePaid: expectedUpfrontTotal,
        },
        agreement: {
          ...agreement,
          signature,
          signatureImage:
            signatureImage ?? (agreement.signatureImage as string | null) ?? null,
          signedAt: now,
          termsAgreed: true,
        },
        payment: {
          paymentId,
          orderId: orderId || `order_${Date.now()}`,
          paidAt: now,
          amountPaid: expectedUpfrontTotal,
          method,
        },
        invoice: {
          invoiceNumber,
          issuedAt: now,
          totalAmount: expectedUpfrontTotal,
          taxAmount: Math.round((financials.baseRental || 0) * 0.18),
          razorpayId: paymentId,
        },
      },
      include: { renter: true },
    });
  });

  sendRentalStatusEmail({
    to: existing.renter.email,
    renterName: `${existing.renter.firstName} ${existing.renter.lastName}`,
    requestId: updated.id,
    itemTitle: existing.item.title,
    status: "ACTIVE",
    note: `Payment of ₹${expectedUpfrontTotal} received (Invoice: ${invoiceNumber}).`,
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated) });
});

router.post("/:id/request-return", requireAuth, requirePortalPerm("user-portal-rentals"), async (req, res) => {
  const id = String(req.params.id);
  const { returnMode, returnAddress } = z
    .object({
      returnMode: z.enum(["hub", "delivery"]).default("hub"),
      returnAddress: z.string().optional(),
    })
    .parse(req.body || {});

  const existing = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { item: true, renter: true },
  });
  if (!existing) {
    throw new AppError("Rental request not found", 404);
  }
  if (existing.renterId !== req.user!.id && req.user!.role !== "admin") {
    throw new AppError("Not authorized", 403);
  }

  const deliveryFeeRange = existing.deliveryFeeRange as { defaultEstimate?: number } | null;
  const returnDeliveryFee =
    returnMode === "delivery"
      ? existing.finalizedDeliveryFee || deliveryFeeRange?.defaultEstimate || 0
      : 0;
  const resolvedReturnAddress =
    returnMode === "delivery" ? returnAddress || existing.deliveryAddress || "" : "";

  const updated = await prisma.rentalRequest.update({
    where: { id },
    data: {
      status: "RETURN_REQUESTED",
      returnDetails: {
        returnRequestedAt: new Date().toISOString(),
        returnApprovedAt: null,
        returnMode,
        returnAddress: resolvedReturnAddress,
        returnDeliveryFee,
        damageDeduction: 0,
        previousStatus: existing.status,
        notes:
          returnMode === "delivery"
            ? `Home pickup return requested (Pickup fee: ₹${returnDeliveryFee}).`
            : "Collection hub return requested (₹0 fee).",
      },
    },
    include: { renter: true },
  });

  sendRentalStatusEmail({
    to: existing.renter.email,
    renterName: `${existing.renter.firstName} ${existing.renter.lastName}`,
    requestId: updated.id,
    itemTitle: existing.item.title,
    status: "RETURN_REQUESTED",
    note:
      returnMode === "delivery"
        ? `Home pickup return requested at ${resolvedReturnAddress || "your delivery address"} (Fee: ₹${returnDeliveryFee}).`
        : "Hub return requested. Please drop off the item at the collection hub for inspection.",
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated) });
});

router.post("/:id/reject-return", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const { reason } = z
    .object({
      reason: z.string().min(3).default("Return location mismatch or item not ready for pickup."),
    })
    .parse(req.body || {});

  const existing = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { item: true, renter: true },
  });
  if (!existing) {
    throw new AppError("Rental request not found", 404);
  }
  if (existing.item.ownerId !== req.user!.id && req.user!.role !== "admin") {
    throw new AppError("Only the item owner or admin can reject a return request", 403);
  }
  if (req.user!.role !== "admin" && !hasUserPortalPerm(req.user!, "lender-portal-dashboard")) {
    throw new AppError("Lender dashboard actions are currently restricted for your role.", 403);
  }

  const existingReturn = (existing.returnDetails as Record<string, unknown> | null) || {};
  const financials = existing.financials as Record<string, number>;
  const duration = existing.duration as { endDate: string };
  const isPastDue =
    (financials.lateDays || 0) > 0 ||
    new Date(duration.endDate).getTime() < Date.now() ||
    existingReturn.previousStatus === "OVERDUE";
  const revertStatus = isPastDue ? "OVERDUE" : "ACTIVE";

  const updated = await prisma.rentalRequest.update({
    where: { id },
    data: {
      status: revertStatus,
      returnDetails: {
        ...existingReturn,
        rejectedAt: new Date().toISOString(),
        rejectionReason: reason,
        notes: `Return rejected: ${reason}`,
      },
    },
    include: { renter: true },
  });

  sendRentalStatusEmail({
    to: existing.renter.email,
    renterName: `${existing.renter.firstName} ${existing.renter.lastName}`,
    requestId: updated.id,
    itemTitle: existing.item.title,
    status: revertStatus,
    note: `Your return request was rejected (${reason}). Please re-submit with the original delivery address or return at a Collection Hub.`,
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated) });
});

router.post("/:id/extend", requireAuth, requireAdminOrPerm("orders-extend"), async (req, res) => {
  const id = String(req.params.id);
  const { newEndDate, extraDays } = z
    .object({
      newEndDate: z.string().min(8),
      extraDays: z.number().int().min(1),
    })
    .parse(req.body);

  const existing = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { item: true, renter: true },
  });
  if (!existing) {
    throw new AppError("Rental request not found", 404);
  }

  const duration = existing.duration as {
    startDate: string;
    endDate: string;
    totalDays: number;
    rateTier: "daily" | "weekly" | "monthly";
  };
  const rates = existing.item.rates as unknown as ItemRates;
  const newTotalDays = duration.totalDays + extraDays;
  const { baseRental: unitBaseRental } = computeRentalCost(rates, newTotalDays);
  const baseRental = unitBaseRental * existing.quantity;
  const financials = existing.financials as Record<string, number>;

  const updated = await prisma.rentalRequest.update({
    where: { id },
    data: {
      status: existing.status === "OVERDUE" ? "ACTIVE" : existing.status,
      simulatedExtraDays: 0,
      duration: {
        ...duration,
        endDate: newEndDate,
        totalDays: newTotalDays,
      },
      financials: {
        ...financials,
        baseRental,
        lateDays: 0,
        extraDaysRent: 0,
        latePenalty: 0,
        refundAmount: Math.max(
          0,
          (financials.safetyDeposit || 0) -
            Math.max(
              0,
              baseRental -
                Math.max(
                  0,
                  (financials.totalAdvancePaid || 0) -
                    ((financials.safetyDeposit || 0) +
                      (financials.deliveryFee || 0) +
                      (financials.platformFee || 0))
                )
            )
        ),
      },
    },
    include: { renter: true },
  });

  sendRentalStatusEmail({
    to: existing.renter.email,
    renterName: `${existing.renter.firstName} ${existing.renter.lastName}`,
    requestId: updated.id,
    itemTitle: existing.item.title,
    status: updated.status,
    note: `Admin extended your rental end date to ${newEndDate} (${newTotalDays} total days).`,
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated) });
});

router.post("/:id/approve-return", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const { damageDeduction, damageItems, notes, collectedRentalAmount } = z
    .object({
      damageDeduction: z.number().nonnegative().default(0),
      damageItems: z
        .array(
          z.object({
            id: z.string(),
            detail: z.string().min(1),
            amount: z.number().nonnegative(),
            proofUrl: z.string().optional(),
          })
        )
        .optional(),
      notes: z.string().default(""),
      collectedRentalAmount: z.number().nonnegative().optional(),
    })
    .parse(req.body);

  const existing = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { item: true, renter: true },
  });
  if (!existing) {
    throw new AppError("Rental request not found", 404);
  }
  const perms = Array.isArray((req.user as typeof req.user & { rbacRole?: { permissions?: unknown } })?.rbacRole?.permissions)
    ? ((req.user as typeof req.user & { rbacRole?: { permissions?: string[] } }).rbacRole?.permissions ?? [])
    : [];
  const isStaffSettler =
    req.user!.role === "admin" ||
    (req.user!.role === "employee" && (perms.includes("*") || perms.includes("orders-edit") || perms.includes("orders-settle")));

  if (existing.item.ownerId !== req.user!.id && !isStaffSettler) {
    throw new AppError("Only the item owner or admin can approve return", 403);
  }
  if (!isStaffSettler && !hasUserPortalPerm(req.user!, "lender-portal-dashboard")) {
    throw new AppError("Lender dashboard actions are currently restricted for your role.", 403);
  }

  const financials = existing.financials as Record<string, number>;
  const existingReturn = (existing.returnDetails as Record<string, unknown> | null) || {};
  const existingPayment = (existing.payment as Record<string, unknown> | null) || {};
  const returnDeliveryFee = Number(existingReturn.returnDeliveryFee || 0);
  const baseRental = financials.baseRental || 0;
  // Admin/staff can override rent on early return (e.g. 5 days instead of 20 days); default collects full agreed rent
  const effectiveRentToCollect =
    isStaffSettler && collectedRentalAmount !== undefined
      ? collectedRentalAmount
      : baseRental;
  const effectiveDamageDeduction =
    damageItems && damageItems.length > 0
      ? damageItems.reduce((sum, item) => sum + item.amount, 0)
      : damageDeduction;
  const deliveryFee = financials.deliveryFee || 0;
  const platformFee = financials.platformFee || 0;
  const safetyDeposit = financials.safetyDeposit || 0;
  const totalAdvancePaid = financials.totalAdvancePaid || 0;
  const latePenalty = financials.latePenalty || 0;
  // Rent is NOT collected upfront; deduct rent + late penalty + damage + return pickup fee from the advance deposit
  const alreadyPrepaidRent = Math.max(
    0,
    totalAdvancePaid - (safetyDeposit + deliveryFee + platformFee)
  );
  const unpaidRental = Math.max(0, effectiveRentToCollect - alreadyPrepaidRent);
  const totalDeductions = unpaidRental + latePenalty + effectiveDamageDeduction + returnDeliveryFee;
  const remainingDepositRefund = Math.max(0, safetyDeposit - totalDeductions);
  const balanceDue = Math.max(0, totalDeductions - safetyDeposit);

  // Attempt automatic Razorpay escrow refund only when autoRefundDeposit is enabled and no damage dispute
  let refundId: string | undefined;
  let refundStatus: string = remainingDepositRefund > 0 ? "PENDING_ADMIN_RELEASE" : "NOT_APPLICABLE";
  let refundProcessedAt: string | undefined;

  if (remainingDepositRefund > 0) {
    const rzpCfg = await getRazorpayConfigFromDb().catch(() => null);
    const paymentId = typeof existingPayment.paymentId === "string" ? existingPayment.paymentId : "";
    if (rzpCfg?.autoRefundDeposit && effectiveDamageDeduction === 0 && paymentId) {
      try {
        const refundRes = await createRazorpayRefund(paymentId, remainingDepositRefund, {
          rentalRequestId: existing.id,
        });
        refundId = refundRes.refundId;
        refundStatus = "PROCESSED";
        refundProcessedAt = new Date().toISOString();
      } catch {
        refundStatus = "PENDING_ADMIN_RELEASE";
      }
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    await tx.item.update({
      where: { id: existing.itemId },
      data: { stock: { increment: existing.quantity } },
    });

    return tx.rentalRequest.update({
      where: { id },
      data: {
        status: "COMPLETED",
        financials: {
          ...financials,
          collectedRent: effectiveRentToCollect,
          unpaidRentalDeducted: unpaidRental,
          refundAmount: remainingDepositRefund,
          balanceDue,
          refundStatus,
          ...(refundId ? { refundId } : {}),
          ...(refundProcessedAt ? { refundProcessedAt } : {}),
        },
        returnDetails: {
          ...existingReturn,
          returnRequestedAt:
            (existingReturn.returnRequestedAt as string) || new Date().toISOString(),
          returnApprovedAt: new Date().toISOString(),
          damageDeduction: effectiveDamageDeduction,
          ...(damageItems && damageItems.length > 0 ? { damageItems } : {}),
          collectedRentalAmount: effectiveRentToCollect,
          notes,
        },
      },
      include: { renter: true },
    });
  });

  sendRentalStatusEmail({
    to: existing.renter.email,
    renterName: `${existing.renter.firstName} ${existing.renter.lastName}`,
    requestId: updated.id,
    itemTitle: existing.item.title,
    status: "COMPLETED",
    note:
      balanceDue > 0
        ? `Return settled! Rent ₹${unpaidRental} + charges exceeded deposit by ₹${balanceDue}. ${notes}`
        : `Return settled! Rent ₹${unpaidRental} deducted; deposit refund amount: ₹${remainingDepositRefund} (${refundStatus === "PROCESSED" ? `Razorpay Refund ${refundId || ""} initiated` : "pending release"}). ${notes}`,
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated) });
});

router.post("/:id/refund", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const { amount } = z
    .object({
      amount: z.number().positive().optional(),
    })
    .parse(req.body || {});

  const perms = Array.isArray((req.user as typeof req.user & { rbacRole?: { permissions?: unknown } })?.rbacRole?.permissions)
    ? ((req.user as typeof req.user & { rbacRole?: { permissions?: string[] } }).rbacRole?.permissions ?? [])
    : [];
  const isStaffSettler =
    req.user!.role === "admin" ||
    (req.user!.role === "employee" && (perms.includes("*") || perms.includes("orders-settle")));
  if (!isStaffSettler) {
    throw new AppError("Only administrators or authorized staff can release Razorpay refunds", 403);
  }

  const existing = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { item: true, renter: true },
  });
  if (!existing) {
    throw new AppError("Rental request not found", 404);
  }

  const fin = (existing.financials as Record<string, unknown>) || {};
  const existingPayment = (existing.payment as Record<string, unknown> | null) || {};
  const paymentId = typeof existingPayment.paymentId === "string" ? existingPayment.paymentId : "";
  if (!paymentId) {
    throw new AppError("No Razorpay payment ID recorded for this booking", 400);
  }
  if (fin.refundStatus === "PROCESSED") {
    throw new AppError(`Refund ${String(fin.refundId || "")} has already been processed`, 400);
  }

  const refundAmt = amount ?? Number(fin.refundAmount || 0);
  if (refundAmt <= 0 || refundAmt > Number(fin.safetyDeposit || 0)) {
    throw new AppError("Refund amount must be positive and within the held safety deposit", 400);
  }

  const refundRes = await createRazorpayRefund(paymentId, refundAmt, {
    rentalRequestId: existing.id,
  });

  const updated = await prisma.rentalRequest.update({
    where: { id },
    data: {
      financials: {
        ...fin,
        refundAmount: refundAmt,
        refundId: refundRes.refundId,
        refundStatus: "PROCESSED",
        refundProcessedAt: new Date().toISOString(),
        refundSimulated: Boolean(refundRes.simulated),
      },
    },
    include: { renter: true },
  });

  sendRentalStatusEmail({
    to: existing.renter.email,
    renterName: `${existing.renter.firstName} ${existing.renter.lastName}`,
    requestId: updated.id,
    itemTitle: existing.item.title,
    status: updated.status,
    note: `Advance refund of ₹${refundAmt} has been processed via Razorpay (${refundRes.refundId}).`,
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated), refund: refundRes });
});

router.post("/:id/simulate-extra-days", requireAuth, requireRole("admin"), async (req, res) => {
  const id = String(req.params.id);
  const { extraDays } = z.object({ extraDays: z.number().int() }).parse(req.body);

  const existing = await prisma.rentalRequest.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError("Rental request not found", 404);
  }

  const feeConfigRow = await prisma.platformConfig.findUnique({
    where: { key: "fee_config" },
  });
  const feeConfig = (feeConfigRow?.value as { lateInterestDailyPercent?: number }) || {};

  const currentSimDays = (existing.simulatedExtraDays || 0) + extraDays;
  const lateDays = Math.max(0, currentSimDays);
  const itemSnapshot = existing.itemSnapshot as {
    rates: { daily: number };
    lateFeeDailyPercent?: number;
  };
  const financials = existing.financials as Record<string, number>;

  // Always use the item's DAILY rent amount * daily interest multiplier (even for weekly/monthly bookings)
  const multiplier =
    itemSnapshot.lateFeeDailyPercent || feeConfig.lateInterestDailyPercent || 1.5;
  const dailyRate = itemSnapshot.rates.daily;
  const extraDaysRent = lateDays * dailyRate * (existing.quantity || 1);
  const latePenalty = Math.round(lateDays * dailyRate * multiplier * (existing.quantity || 1));
  const alreadyPrepaidRent = Math.max(
    0,
    (financials.totalAdvancePaid || 0) -
      ((financials.safetyDeposit || 0) +
        (financials.deliveryFee || 0) +
        (financials.platformFee || 0))
  );
  const unpaidRental = Math.max(0, (financials.baseRental || 0) - alreadyPrepaidRent);
  const totalCharges = unpaidRental + latePenalty;
  const refundAmount = Math.max(0, (financials.safetyDeposit || 0) - totalCharges);
  const balanceDue = Math.max(0, totalCharges - (financials.safetyDeposit || 0));

  const updatedStatus =
    existing.status === "ACTIVE" || existing.status === "OVERDUE"
      ? lateDays > 0
        ? "OVERDUE"
        : "ACTIVE"
      : existing.status;

  const updated = await prisma.rentalRequest.update({
    where: { id },
    data: {
      status: updatedStatus,
      simulatedExtraDays: currentSimDays,
      financials: {
        ...financials,
        lateDays,
        extraDaysRent,
        latePenalty,
        refundAmount,
        balanceDue,
      },
    },
    include: { renter: true },
  });

  res.json({ request: serializeRentalRequest(updated) });
});

router.post("/:id/rate", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const { rating, comment } = z
    .object({
      rating: z.number().int().min(1).max(5),
      comment: z.string().max(1000).optional(),
    })
    .parse(req.body);

  const existing = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { item: true, renter: true, review: true },
  });

  if (!existing || existing.deletedAt) {
    throw new AppError("Rental request not found", 404);
  }
  if (existing.renterId !== req.user!.id) {
    throw new AppError("Only the customer who rented this item can submit a rating.", 403);
  }
  if (existing.status !== "COMPLETED") {
    throw new AppError(
      "You can rate this product only after returning it and completing settlement.",
      400
    );
  }

  const trimmedComment = comment?.trim() ? comment.trim() : null;

  const result = await prisma.$transaction(async (tx) => {
    const review = await tx.itemReview.upsert({
      where: { rentalRequestId: existing.id },
      update: {
        rating,
        comment: trimmedComment,
      },
      create: {
        itemId: existing.itemId,
        rentalRequestId: existing.id,
        userId: req.user!.id,
        rating,
        comment: trimmedComment,
      },
    });

    const stats = await tx.itemReview.aggregate({
      where: { itemId: existing.itemId },
      _avg: { rating: true },
      _count: { id: true },
    });

    const avgRating = Number((stats._avg.rating || 0).toFixed(1));
    const reviewCount = stats._count.id;

    await tx.item.update({
      where: { id: existing.itemId },
      data: {
        rating: avgRating,
        reviewCount,
      },
    });

    const updatedRequest = await tx.rentalRequest.findUnique({
      where: { id: existing.id },
      include: { renter: true, review: true },
    });

    return { review, avgRating, reviewCount, updatedRequest };
  });

  res.status(201).json({
    review: {
      id: result.review.id,
      rating: result.review.rating,
      comment: result.review.comment,
      createdAt: result.review.createdAt.toISOString(),
    },
    itemRating: result.avgRating,
    itemReviewCount: result.reviewCount,
    request: result.updatedRequest ? serializeRentalRequest(result.updatedRequest) : undefined,
  });
});

router.delete("/:id", requireAuth, requireAdminOrPerm("orders-delete", "orders-hard-delete"), async (req, res) => {
  const id = String(req.params.id);
  const mode = resolveDeleteAction({
    user: req.user!,
    requestedMode: req.query.mode,
    softPermKeys: ["orders-delete"],
    hardPermKeys: ["orders-hard-delete"],
  });

  if (mode === "hard") {
    await prisma.rentalRequest.delete({ where: { id } });
  } else {
    await prisma.rentalRequest.update({
      where: { id },
      data: { deletedAt: new Date(), deletedBy: req.user!.id },
    });
  }
  res.json({ success: true, mode });
});

router.post("/:id/restore", requireAuth, requireAdminOrPerm("orders-restore", "orders-hard-delete"), async (req, res) => {
  const id = String(req.params.id);
  const request = await prisma.rentalRequest.update({
    where: { id },
    data: { deletedAt: null, deletedBy: null },
    include: { renter: true },
  });
  res.json({ success: true, request: serializeRentalRequest(request) });
});

export default router;
