import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requirePortalPerm } from "../middleware/auth";
import {
  createRazorpayOrder,
  getRazorpayConfigFromDb,
  verifyRazorpaySignature,
} from "../services/razorpay.service";
import { AppError } from "../middleware/errorHandler";

const router = Router();

router.get("/config-public", async (_req, res) => {
  const cfg = await getRazorpayConfigFromDb();
  res.json({
    keyId: cfg.keyId,
    currency: cfg.currency,
    isLiveMode: cfg.isLiveMode,
    autoRefundDeposit: cfg.autoRefundDeposit,
  });
});

router.post("/create-order", requireAuth, requirePortalPerm("user-portal-booking", "user-portal-rentals"), async (req, res) => {
  const { receipt } = z
    .object({
      amount: z.number().positive().optional(),
      receipt: z.string().min(1),
    })
    .parse(req.body);

  // Authoritatively look up booking in PostgreSQL so client cannot tamper with payment amount
  const rental = await prisma.rentalRequest.findUnique({
    where: { id: receipt },
  });
  if (!rental) {
    throw new AppError("Booking not found for payment", 404);
  }
  if (rental.renterId !== req.user!.id && req.user!.role !== "admin") {
    throw new AppError("Not authorized to initiate payment for this booking", 403);
  }
  if (rental.status !== "APPROVED_AWAITING_PAYMENT") {
    throw new AppError("This booking is not currently awaiting payment.", 400);
  }

  const fin = rental.financials as Record<string, number>;
  const authoritativeAmount =
    (fin.safetyDeposit || 0) +
    (rental.finalizedDeliveryFee ?? fin.deliveryFee ?? 0) +
    (fin.platformFee || 0);

  if (authoritativeAmount <= 0) {
    throw new AppError("Computed payable amount must be positive", 400);
  }

  const order = await createRazorpayOrder(authoritativeAmount, receipt);
  res.json({
    ...order,
    authoritativeAmount,
  });
});

router.post("/verify", requireAuth, requirePortalPerm("user-portal-booking", "user-portal-rentals"), async (req, res) => {
  const { orderId, paymentId, signature } = z
    .object({
      orderId: z.string().min(1),
      paymentId: z.string().min(1),
      signature: z.string().default(""),
    })
    .parse(req.body);

  const valid = await verifyRazorpaySignature(orderId, paymentId, signature);
  if (!valid) {
    throw new AppError("Invalid Razorpay payment signature", 400);
  }
  res.json({ verified: true, orderId, paymentId });
});

export default router;
