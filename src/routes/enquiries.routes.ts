import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireRole } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";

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
      status: "NEW",
    },
  });
  res.status(201).json({
    enquiry: {
      ...enquiry,
      createdAt: enquiry.createdAt.toISOString(),
    },
  });
});

router.get("/", requireAuth, requireRole("admin"), async (_req, res) => {
  const list = await prisma.contactEnquiry.findMany({
    orderBy: { createdAt: "desc" },
  });
  res.json({
    enquiries: list.map((e) => ({
      ...e,
      createdAt: e.createdAt.toISOString(),
    })),
  });
});

router.patch("/:id/toggle", requireAuth, requireRole("admin"), async (req, res) => {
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

router.delete("/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const id = String(req.params.id);
  await prisma.contactEnquiry.delete({ where: { id } });
  res.json({ success: true });
});

export default router;
