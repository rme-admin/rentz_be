import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requirePortalPerm } from "../middleware/auth";
import {
  captureRazorpayPayment,
  createRazorpayOrder,
  fetchRazorpayPaymentById,
  getRazorpayConfigFromDb,
  verifyRazorpaySignature,
  verifyRazorpayWebhookSignature,
} from "../services/razorpay.service";
import { sendRentalStatusEmail } from "../services/email.service";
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

  // Always generate a unique receipt per payment attempt so Razorpay UPI/GPay retries never hit "order is already paid"
  const uniqueReceipt = `${rental.id}_${Date.now()}`.slice(0, 40);
  const order = await createRazorpayOrder(authoritativeAmount, uniqueReceipt, {
    rentalRequestId: rental.id,
    renterId: req.user!.id,
  });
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

/**
 * Razorpay Asynchronous Webhook Handler
 * Automatically activates rentals if a UPI/NetBanking payment captures after the user closed the browser tab,
 * records async payment failures, and marks refunds as processed.
 */
router.post("/webhook", async (req, res) => {
  const signature = String(req.headers["x-razorpay-signature"] || "");
  const rawBody = (req as typeof req & { rawBody?: Buffer }).rawBody;
  if (!rawBody || !signature) {
    throw new AppError("Missing Razorpay webhook signature or payload", 400);
  }

  const valid = await verifyRazorpayWebhookSignature(rawBody, signature);
  if (!valid) {
    throw new AppError("Invalid Razorpay webhook signature", 400);
  }

  const event = req.body as {
    event?: string;
    payload?: {
      payment?: {
        entity?: {
          id?: string;
          order_id?: string;
          method?: string;
          amount?: number;
          notes?: Record<string, string>;
          error_description?: string;
        };
      };
      refund?: {
        entity?: {
          id?: string;
          payment_id?: string;
          notes?: Record<string, string>;
        };
      };
    };
  };

  const eventName = event.event || "";
  const paymentEntity = event.payload?.payment?.entity;
  const refundEntity = event.payload?.refund?.entity;
  const rentalRequestId =
    paymentEntity?.notes?.rentalRequestId || refundEntity?.notes?.rentalRequestId;

  if (rentalRequestId && (eventName === "payment.captured" || eventName === "order.paid")) {
    const rental = await prisma.rentalRequest.findUnique({
      where: { id: rentalRequestId },
      include: { item: true, renter: true },
    });
    if (rental && rental.status === "APPROVED_AWAITING_PAYMENT") {
      const existingPayment = (rental.payment as Record<string, unknown> | null) || {};
      await prisma.$transaction(async (tx) => {
        await tx.item.update({
          where: { id: rental.itemId },
          data: { stock: { decrement: rental.quantity } },
        });
        await tx.rentalRequest.update({
          where: { id: rental.id },
          data: {
            status: "ACTIVE",
            payment: {
              ...existingPayment,
              paymentId: String(paymentEntity?.id || existingPayment.paymentId || `WH_${Date.now()}`),
              orderId: String(paymentEntity?.order_id || existingPayment.orderId || ""),
              method: paymentEntity?.method ? `Razorpay (${paymentEntity.method})` : "Razorpay Webhook",
              paidAt: new Date().toISOString(),
              paidViaWebhook: true,
            },
          },
        });
      });

      sendRentalStatusEmail({
        to: rental.renter.email,
        renterName: `${rental.renter.firstName} ${rental.renter.lastName}`,
        requestId: rental.id,
        itemTitle: rental.item.title,
        status: "ACTIVE",
        note: `Payment confirmed asynchronously via Razorpay (${paymentEntity?.id || ""}). Your rental is now ACTIVE!`,
      }).catch(() => {});
    }
  } else if (rentalRequestId && eventName === "payment.authorized") {
    const rental = await prisma.rentalRequest.findUnique({
      where: { id: rentalRequestId },
      include: { item: true, renter: true },
    });
    if (rental && rental.status === "APPROVED_AWAITING_PAYMENT" && paymentEntity?.id && paymentEntity?.amount) {
      const captured = await captureRazorpayPayment(paymentEntity.id, paymentEntity.amount).catch(() => false);
      const existingPayment = (rental.payment as Record<string, unknown> | null) || {};
      if (captured) {
        await prisma.$transaction(async (tx) => {
          await tx.item.update({
            where: { id: rental.itemId },
            data: { stock: { decrement: rental.quantity } },
          });
          await tx.rentalRequest.update({
            where: { id: rental.id },
            data: {
              status: "ACTIVE",
              payment: {
                ...existingPayment,
                paymentId: paymentEntity.id,
                orderId: String(paymentEntity.order_id || existingPayment.orderId || ""),
                method: paymentEntity.method ? `Razorpay (${paymentEntity.method})` : "Razorpay Webhook",
                paidAt: new Date().toISOString(),
                paidViaWebhook: true,
              },
            },
          });
        });
        sendRentalStatusEmail({
          to: rental.renter.email,
          renterName: `${rental.renter.firstName} ${rental.renter.lastName}`,
          requestId: rental.id,
          itemTitle: rental.item.title,
          status: "ACTIVE",
          note: `Your pending Razorpay payment (${paymentEntity.id}) has been captured! Your rental is now ACTIVE.`,
        }).catch(() => {});
      } else {
        await prisma.rentalRequest.update({
          where: { id: rental.id },
          data: {
            payment: {
              ...existingPayment,
              pendingPaymentId: paymentEntity.id,
              pendingStatus: "AUTHORIZED_PENDING_CAPTURE",
              pendingUpdatedAt: new Date().toISOString(),
            },
          },
        });
        sendRentalStatusEmail({
          to: rental.renter.email,
          renterName: `${rental.renter.firstName} ${rental.renter.lastName}`,
          requestId: rental.id,
          itemTitle: rental.item.title,
          status: rental.status,
          note: `Your payment (${paymentEntity.id}) is currently authorized/pending bank confirmation. We will notify you once captured.`,
        }).catch(() => {});
      }
    }
  } else if (rentalRequestId && eventName === "payment.failed") {
    const rental = await prisma.rentalRequest.findUnique({
      where: { id: rentalRequestId },
      include: { item: true, renter: true },
    });
    if (rental) {
      const existingPayment = (rental.payment as Record<string, unknown> | null) || {};
      const failureReason = paymentEntity?.error_description || "Payment failed";
      await prisma.rentalRequest.update({
        where: { id: rental.id },
        data: {
          payment: {
            ...existingPayment,
            lastFailureReason: failureReason,
            lastFailureAt: new Date().toISOString(),
          },
        },
      });
      sendRentalStatusEmail({
        to: rental.renter.email,
        renterName: `${rental.renter.firstName} ${rental.renter.lastName}`,
        requestId: rental.id,
        itemTitle: rental.item.title,
        status: rental.status,
        note: `Your Razorpay payment attempt did not succeed (${failureReason}). Please retry payment on My Rentals.`,
      }).catch(() => {});
    }
  } else if (rentalRequestId && eventName === "refund.processed") {
    const rental = await prisma.rentalRequest.findUnique({ where: { id: rentalRequestId } });
    if (rental) {
      const fin = (rental.financials as Record<string, unknown>) || {};
      await prisma.rentalRequest.update({
        where: { id: rental.id },
        data: {
          financials: {
            ...fin,
            refundId: String(refundEntity?.id || fin.refundId || ""),
            refundStatus: "PROCESSED",
            refundProcessedAt: new Date().toISOString(),
          },
        },
      });
    }
  }

  res.json({ received: true, event: eventName });
});

router.post("/verify-razorpay-transaction", requireAuth, async (req, res) => {
  const perms = Array.isArray(
    (req.user as typeof req.user & { rbacRole?: { permissions?: unknown } })?.rbacRole?.permissions
  )
    ? ((req.user as typeof req.user & { rbacRole?: { permissions?: string[] } }).rbacRole
        ?.permissions ?? [])
    : [];
  const allowed =
    req.user!.role === "admin" ||
    (req.user!.role === "employee" && (perms.includes("*") || perms.includes("orders-edit")));
  if (!allowed) {
    throw new AppError("Only administrators or authorized staff can verify Razorpay transactions", 403);
  }

  const { paymentId } = z
    .object({
      paymentId: z.string().trim().min(4, "Razorpay Payment ID is required"),
    })
    .parse(req.body);

  const tx = await fetchRazorpayPaymentById(paymentId);
  res.json({ transaction: tx });
});

export default router;
