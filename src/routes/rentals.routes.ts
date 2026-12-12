import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireAdminOrPerm } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { computeRentalCost, ItemRates } from "../utils/rates";
import { serializeItem, serializeRentalRequest } from "../utils/serializers";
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
    rateTier: z.enum(["daily", "weekly", "monthly"]),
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

router.get("/", requireAuth, async (req, res) => {
  const { scope, status } = req.query;

  const where: Record<string, unknown> = {};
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
    include: { renter: true },
    orderBy: { createdAt: "desc" },
  });

  res.json({ requests: requests.map(serializeRentalRequest) });
});

router.get("/:id", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const request = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { renter: true, item: true },
  });

  if (!request) {
    throw new AppError("Rental request not found", 404);
  }

  if (
    req.user!.role !== "admin" &&
    request.renterId !== req.user!.id &&
    request.item.ownerId !== req.user!.id
  ) {
    throw new AppError("Not authorized to view this rental request", 403);
  }

  res.json({ request: serializeRentalRequest(request) });
});

router.post("/", requireAuth, async (req, res) => {
  const data = createRentalSchema.parse(req.body);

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
    if (!ekyc.panVerified) {
      throw new AppError(
        `PAN verification is required for rentals valued above ₹${cashfreeCfg.highValueThreshold.toLocaleString("en-IN")}.`,
        403
      );
    }
  }

  const rates = item.rates as unknown as ItemRates;
  const deliveryFeeRange = item.deliveryFeeRange as {
    min: number;
    max: number;
    defaultEstimate: number;
  };

  const { baseRental: unitBaseRental } = computeRentalCost(rates, data.duration.totalDays);
  const baseRental = unitBaseRental * data.quantity;
  const estimatedDeliveryFee =
    data.fulfillmentChosen === "delivery" ? deliveryFeeRange.defaultEstimate : 0;
  const safetyDeposit = item.safetyDeposit * data.quantity;
  // Advance paid upfront = refundable security deposit + delivery fee (rent & late/damage fees are deducted from deposit on return)
  const totalAdvance = safetyDeposit + estimatedDeliveryFee;

  const selectedHub =
    data.fulfillmentChosen === "pickup" && data.selectedPickupHubId
      ? item.pickupHubs.find((ph) => ph.hubId === data.selectedPickupHubId)?.hub ?? null
      : null;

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
      if (rules.requireForUnverifiedEkyc && !ekyc.digilockerVerified && ekyc.status !== "VERIFIED") {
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
      duration: data.duration,
      financials: {
        baseRental,
        safetyDeposit,
        deliveryFee: estimatedDeliveryFee,
        totalAdvancePaid: totalAdvance,
        lateDays: 0,
        latePenalty: 0,
        refundAmount: safetyDeposit,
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

  res.status(201).json({ request: serializeRentalRequest(created) });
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

router.post("/:id/resubmit-kyc", requireAuth, async (req, res) => {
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
        .min(1),
      liveSelfieUrl: z.string().optional(),
    })
    .parse(req.body);

  const existing = await prisma.rentalRequest.findUnique({ where: { id } });
  if (!existing) throw new AppError("Rental request not found", 404);
  if (existing.renterId !== req.user!.id) {
    throw new AppError("Not authorized", 403);
  }

  const prevReview = (existing.adminKycReview as Record<string, unknown> | null) || {};
  const updated = await prisma.rentalRequest.update({
    where: { id },
    data: {
      submittedIdProofs: body.submittedIdProofs,
      liveSelfieUrl: body.liveSelfieUrl ?? existing.liveSelfieUrl,
      status: "PENDING_ADMIN_KYC",
      adminKycReview: {
        ...prevReview,
        status: "PENDING",
      },
    },
    include: { renter: true },
  });

  res.json({ request: serializeRentalRequest(updated) });
});

router.patch("/:id/review", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const { status, finalizedDeliveryFee, rejectionReason } = z
    .object({
      status: z.enum(["APPROVED_AWAITING_PAYMENT", "REJECTED"]),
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
  if (existing.item.ownerId !== req.user!.id && req.user!.role !== "admin") {
    throw new AppError("Only the item owner or admin can review this request", 403);
  }

  const currentFinancials = existing.financials as Record<string, number>;
  const updatedFee =
    finalizedDeliveryFee !== undefined
      ? finalizedDeliveryFee
      : existing.finalizedDeliveryFee;
  const totalAdvance =
    currentFinancials.baseRental + updatedFee + currentFinancials.safetyDeposit;

  const updated = await prisma.rentalRequest.update({
    where: { id },
    data: {
      status,
      finalizedDeliveryFee: updatedFee,
      financials: {
        ...currentFinancials,
        deliveryFee: updatedFee,
        totalAdvancePaid: totalAdvance,
      },
      rejectionReason: status === "REJECTED" ? rejectionReason ?? null : null,
    },
    include: { renter: true },
  });

  sendRentalStatusEmail({
    to: existing.renter.email,
    renterName: `${existing.renter.firstName} ${existing.renter.lastName}`,
    requestId: updated.id,
    itemTitle: existing.item.title,
    status,
    note:
      status === "APPROVED_AWAITING_PAYMENT"
        ? `Approved! Please sign the agreement and pay ₹${totalAdvance} to activate your rental.`
        : `Rejection reason: ${rejectionReason || "Not specified"}`,
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated) });
});

router.post("/:id/sign-and-pay", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const { signature, paymentId, method, signatureImage } = z
    .object({
      signature: z.string().min(1),
      paymentId: z.string().min(1),
      method: z.string().min(1),
      signatureImage: z.string().optional(),
    })
    .parse(req.body);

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
          orderId: `order_${Date.now()}`,
          paidAt: now,
          amountPaid: financials.totalAdvancePaid,
          method,
        },
        invoice: {
          invoiceNumber,
          issuedAt: now,
          totalAmount: financials.totalAdvancePaid,
          taxAmount: Math.round(financials.baseRental * 0.18),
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
    note: `Payment of ₹${financials.totalAdvancePaid} received (Invoice: ${invoiceNumber}).`,
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated) });
});

router.post("/:id/request-return", requireAuth, async (req, res) => {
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
              baseRental +
                (financials.deliveryFee || 0) +
                (financials.safetyDeposit || 0) -
                (financials.totalAdvancePaid || 0)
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
  const { damageDeduction, notes } = z
    .object({
      damageDeduction: z.number().nonnegative().default(0),
      notes: z.string().default(""),
    })
    .parse(req.body);

  const existing = await prisma.rentalRequest.findUnique({
    where: { id },
    include: { item: true, renter: true },
  });
  if (!existing) {
    throw new AppError("Rental request not found", 404);
  }
  if (existing.item.ownerId !== req.user!.id && req.user!.role !== "admin") {
    throw new AppError("Only the item owner or admin can approve return", 403);
  }

  const financials = existing.financials as Record<string, number>;
  const existingReturn = (existing.returnDetails as Record<string, unknown> | null) || {};
  const returnDeliveryFee = Number(existingReturn.returnDeliveryFee || 0);
  const baseRental = financials.baseRental || 0;
  const deliveryFee = financials.deliveryFee || 0;
  const safetyDeposit = financials.safetyDeposit || 0;
  const totalAdvancePaid = financials.totalAdvancePaid || 0;
  const latePenalty = financials.latePenalty || 0;
  // Base rental & initial delivery are paid in totalAdvancePaid; deduct only unpaid extension delta, late penalty, damage, and return pickup fee from deposit
  const unpaidRentalDelta = Math.max(0, baseRental + deliveryFee + safetyDeposit - totalAdvancePaid);
  const totalDeductions = unpaidRentalDelta + latePenalty + damageDeduction + returnDeliveryFee;
  const remainingDepositRefund = Math.max(0, safetyDeposit - totalDeductions);
  const balanceDue = Math.max(0, totalDeductions - safetyDeposit);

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
          refundAmount: remainingDepositRefund,
          balanceDue,
        },
        returnDetails: {
          ...existingReturn,
          returnRequestedAt:
            (existingReturn.returnRequestedAt as string) || new Date().toISOString(),
          returnApprovedAt: new Date().toISOString(),
          damageDeduction,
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
        ? `Return settled! Total charges exceeded deposit by ₹${balanceDue}. ${notes}`
        : `Return settled! Refund amount: ₹${remainingDepositRefund}. ${notes}`,
  }).catch(() => {});

  res.json({ request: serializeRentalRequest(updated) });
});

router.post("/:id/simulate-extra-days", requireAuth, async (req, res) => {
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
  const unpaidRentalDelta = Math.max(
    0,
    (financials.baseRental || 0) +
      (financials.deliveryFee || 0) +
      (financials.safetyDeposit || 0) -
      (financials.totalAdvancePaid || 0)
  );
  const totalCharges = unpaidRentalDelta + latePenalty;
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

router.delete("/:id", requireAuth, requireAdminOrPerm("orders-delete"), async (req, res) => {
  const id = String(req.params.id);
  await prisma.rentalRequest.delete({ where: { id } });
  res.json({ success: true });
});

export default router;
