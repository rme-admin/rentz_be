import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireRole } from "../middleware/auth";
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

  // Enforce mandatory DigiLocker eKYC + age & PAN gating
  const ekyc = (req.user!.ekycData as Record<string, unknown> | null) || {};
  if (!ekyc.digilockerVerified) {
    throw new AppError("Please complete DigiLocker eKYC verification before booking.", 403);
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
  const totalAdvance = baseRental + estimatedDeliveryFee + safetyDeposit;

  const selectedHub =
    data.fulfillmentChosen === "pickup" && data.selectedPickupHubId
      ? item.pickupHubs.find((ph) => ph.hubId === data.selectedPickupHubId)?.hub ?? null
      : null;

  const randomNum = Math.floor(1000 + Math.random() * 9000);
  const requestId = `RZ-2026-${randomNum}`;
  const itemSnapshot = serializeItem(item);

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
      status: "PENDING_ADMIN_KYC",
      adminKycReview: {
        status: "PENDING",
        isNameMatched: false,
        isPhotoMatched: false,
        isDobMatched: false,
        videoCallRequired: isHighValue,
        videoCallCompleted: false,
        notes: "",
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

  sendRentalStatusEmail({
    to: req.user!.email,
    renterName: `${req.user!.firstName} ${req.user!.lastName}`,
    requestId: created.id,
    itemTitle: `${item.title} (Qty: ${data.quantity})`,
    status: "PENDING_ADMIN_KYC",
    note: "Your rental request has been submitted and is awaiting RentZ eKYC verification.",
  }).catch(() => {});

  res.status(201).json({ request: serializeRentalRequest(created) });
});

router.patch("/:id/admin-kyc", requireAuth, requireRole("admin"), async (req, res) => {
  const id = String(req.params.id);
  const body = z
    .object({
      decision: z.enum(["APPROVED", "REJECTED", "NEED_INFO"]),
      isNameMatched: z.boolean().default(false),
      isPhotoMatched: z.boolean().default(false),
      isDobMatched: z.boolean().default(false),
      videoCallRequired: z.boolean().default(false),
      videoCallCompleted: z.boolean().default(false),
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
        notes: body.notes,
        reviewedBy: `${req.user!.firstName} ${req.user!.lastName}`.trim(),
        reviewedAt: new Date().toISOString(),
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

  const updated = await prisma.rentalRequest.update({
    where: { id },
    data: {
      status: "RETURN_REQUESTED",
      returnDetails: {
        returnRequestedAt: new Date().toISOString(),
        returnApprovedAt: null,
        damageDeduction: 0,
        notes: "Renter requested item return.",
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
    note: "Return inspection has been requested. Your deposit will be settled after verification.",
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
  const latePenalty = financials.latePenalty || 0;
  const totalDeductions = latePenalty + damageDeduction;
  const remainingDepositRefund = Math.max(0, financials.safetyDeposit - totalDeductions);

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
        },
        returnDetails: {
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
    note: `Return settled! Refund amount: ₹${remainingDepositRefund}. ${notes}`,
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

  const extraDaysRent = lateDays * itemSnapshot.rates.daily * (existing.quantity || 1);
  const penaltyPercent =
    itemSnapshot.lateFeeDailyPercent || feeConfig.lateInterestDailyPercent || 1.5;
  const penaltyOnly =
    lateDays *
    Math.round(itemSnapshot.rates.daily * (penaltyPercent / 100)) *
    (existing.quantity || 1);
  const latePenalty = extraDaysRent + penaltyOnly;
  const refundAmount = Math.max(0, financials.safetyDeposit - latePenalty);

  const updated = await prisma.rentalRequest.update({
    where: { id },
    data: {
      simulatedExtraDays: currentSimDays,
      financials: {
        ...financials,
        lateDays,
        extraDaysRent,
        latePenalty,
        refundAmount,
      },
    },
    include: { renter: true },
  });

  res.json({ request: serializeRentalRequest(updated) });
});

router.delete("/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const id = String(req.params.id);
  await prisma.rentalRequest.delete({ where: { id } });
  res.json({ success: true });
});

export default router;
