import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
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

router.post("/create-order", requireAuth, async (req, res) => {
  const { amount, receipt } = z
    .object({
      amount: z.number().positive(),
      receipt: z.string().min(1),
    })
    .parse(req.body);

  const order = await createRazorpayOrder(amount, receipt);
  res.json(order);
});

router.post("/verify", requireAuth, async (req, res) => {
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
