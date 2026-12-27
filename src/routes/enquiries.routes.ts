import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireRole, requireAdminOrPerm } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { buildEmailCtaHtml, getEmailSiteOrigin, renderRentzEmailHtml, sendEmail } from "../services/email.service";
import { resolveDeleteAction } from "../utils/deletePolicy";

const router = Router();

const enquirySchema = z.object({
  name: z.string().min(1),
  enquiryType: z.string().min(1),
  message: z.string().min(1),
  phone: z.string().min(5),
  email: z.string().email(),
});

router.post("/", async (req, res) => {
  const data = enquirySchema.parse(req.body);
  const enquiry = await prisma.contactEnquiry.create({
    data: {
      id: `ENQ-${Date.now().toString().slice(-5)}`,
      ...data,
      status: "PENDING",
    },
  });
  res.status(201).json({
    enquiry: {
      ...enquiry,
      createdAt: enquiry.createdAt.toISOString(),
    },
  });
});

router.get("/", requireAuth, requireAdminOrPerm("master-contact"), async (_req, res) => {
  const list = await prisma.contactEnquiry.findMany({
    where: { deletedAt: null },
    orderBy: { createdAt: "desc" },
  });
  res.json({
    enquiries: list.map((e) => ({
      ...e,
      createdAt: e.createdAt.toISOString(),
    })),
  });
});

router.patch("/:id/status", requireAuth, requireAdminOrPerm("master-contact-reply"), async (req, res) => {
  const id = String(req.params.id);
  const { status } = z
    .object({
      status: z.enum(["PENDING", "ON_HOLD", "RESOLVED", "NEW"]),
    })
    .parse(req.body);

  const existing = await prisma.contactEnquiry.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError("Enquiry not found", 404);
  }
  const updated = await prisma.contactEnquiry.update({
    where: { id },
    data: { status },
  });
  res.json({
    enquiry: {
      ...updated,
      createdAt: updated.createdAt.toISOString(),
    },
  });
});

router.post("/:id/reply", requireAuth, requireAdminOrPerm("master-contact-reply"), async (req, res) => {
  const id = String(req.params.id);
  const { subject, message, status } = z
    .object({
      subject: z.string().optional(),
      message: z.string().min(2),
      status: z.enum(["PENDING", "ON_HOLD", "RESOLVED"]).optional().default("RESOLVED"),
    })
    .parse(req.body);

  const existing = await prisma.contactEnquiry.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError("Enquiry not found", 404);
  }

  const emailSubject = subject?.trim() || `Re: RentZ Enquiry ${existing.id} (${existing.enquiryType})`;
  const safeHtmlMessage = message
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br/>");

  const contactUrl = `${getEmailSiteOrigin()}/contact`;
  const emailRes = await sendEmail({
    to: existing.email,
    subject: emailSubject,
    html: renderRentzEmailHtml({
      title: `Response to your enquiry (${existing.id})`,
      bodyHtml: `
        <p style="margin:0 0 12px;">Hi ${existing.name},</p>
        <p style="margin:0 0 14px;">Thank you for reaching out to RentZ regarding <strong>${existing.enquiryType}</strong>.</p>
        <div style="padding:14px 16px;background-color:#f8fafc;border-left:3px solid #118C0D;border-radius:8px;margin-bottom:14px;">
          ${safeHtmlMessage}
        </div>
        ${buildEmailCtaHtml(contactUrl, "Visit RentZ Support")}
      `,
    }),
    text: `Hi ${existing.name},\n\n${message}\n\nVisit RentZ Support: ${contactUrl}\n\nThis is an auto-generated email — please do not reply. For any queries, contact support@rentz.live.`,
  });

  if (!emailRes.sent) {
    throw new AppError(emailRes.reason || "Failed to send enquiry reply email.", 500);
  }

  const updated = await prisma.contactEnquiry.update({
    where: { id },
    data: { status },
  });

  res.json({
    sent: true,
    enquiry: {
      ...updated,
      createdAt: updated.createdAt.toISOString(),
    },
  });
});

router.patch("/:id/toggle", requireAuth, requireAdminOrPerm("master-contact-reply"), async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.contactEnquiry.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError("Enquiry not found", 404);
  }
  const updated = await prisma.contactEnquiry.update({
    where: { id },
    data: { status: existing.status === "NEW" ? "RESOLVED" : "NEW" },
  });
  res.json({
    enquiry: {
      ...updated,
      createdAt: updated.createdAt.toISOString(),
    },
  });
});

router.delete(
  "/:id",
  requireAuth,
  requireAdminOrPerm("master-contact-delete", "enquiries-hard-delete"),
  async (req, res) => {
    const id = String(req.params.id);
    const mode = resolveDeleteAction({
      user: req.user!,
      requestedMode: req.query.mode,
      softPermKeys: ["master-contact-delete"],
      hardPermKeys: ["enquiries-hard-delete"],
    });
    if (mode === "hard") {
      await prisma.contactEnquiry.delete({ where: { id } });
      res.json({ success: true, mode: "hard" });
      return;
    }
    const enquiry = await prisma.contactEnquiry.update({
      where: { id },
      data: { deletedAt: new Date(), deletedBy: req.user!.email },
    });
    res.json({ success: true, mode: "soft", enquiry });
  }
);

router.post(
  "/:id/restore",
  requireAuth,
  requireAdminOrPerm("enquiries-restore", "enquiries-hard-delete"),
  async (req, res) => {
    const id = String(req.params.id);
    const updated = await prisma.contactEnquiry.update({
      where: { id },
      data: { deletedAt: null, deletedBy: null },
    });
    res.json({
      enquiry: {
        ...updated,
        createdAt: updated.createdAt.toISOString(),
      },
    });
  }
);

export default router;
