import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireAdminOrPerm } from "../middleware/auth";
import { resolveDeleteAction } from "../utils/deletePolicy";

const router = Router();

router.get(
  "/",
  requireAuth,
  requireAdminOrPerm("templates-letterhead", "master-pages", "master-docs"),
  async (_req, res) => {
    const prints = await prisma.letterheadPrint.findMany({
      where: { deletedAt: null },
      orderBy: { printedAt: "desc" },
      take: 100,
    });
    res.json({ prints });
  }
);

router.post(
  "/",
  requireAuth,
  requireAdminOrPerm("templates-letterhead", "master-pages", "master-docs"),
  async (req, res) => {
    const data = z
      .object({
        referenceId: z.string().optional(),
        title: z.string().optional().default("Official RentZ Letterhead"),
        pageFormat: z.enum(["A4", "Legal", "Letter", "A5"]).default("A4"),
        blocks: z.array(z.record(z.string(), z.unknown())).default([]),
        headerMeta: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(req.body);

    const refId =
      data.referenceId?.trim() ||
      `RZ-LTR-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

    const existing = await prisma.letterheadPrint.findUnique({
      where: { referenceId: refId },
    });
    const finalRefId = existing
      ? `${refId}-${Date.now().toString().slice(-3)}`
      : refId;

    const printedByName =
      `${req.user!.firstName} ${req.user!.lastName}`.trim() || req.user!.email;

    const created = await prisma.letterheadPrint.create({
      data: {
        referenceId: finalRefId,
        title: data.title.trim() || "Official RentZ Letterhead",
        pageFormat: data.pageFormat,
        blocks: data.blocks as import("../../generated/prisma/client").Prisma.InputJsonValue,
        headerMeta: data.headerMeta
          ? (data.headerMeta as import("../../generated/prisma/client").Prisma.InputJsonValue)
          : undefined,
        printedById: req.user!.id,
        printedByName,
      },
    });

    res.status(201).json({ print: created });
  }
);

router.delete(
  "/:id",
  requireAuth,
  requireAdminOrPerm(
    "templates-letterhead",
    "master-pages",
    "letterhead-soft-delete",
    "letterhead-hard-delete"
  ),
  async (req, res) => {
    const id = String(req.params.id);
    const mode = resolveDeleteAction({
      user: req.user!,
      requestedMode: req.query.mode,
      softPermKeys: ["letterhead-soft-delete", "templates-letterhead", "master-pages"],
      hardPermKeys: ["letterhead-hard-delete"],
    });
    if (mode === "hard") {
      await prisma.letterheadPrint.delete({ where: { id } });
      res.json({ success: true, mode: "hard" });
      return;
    }
    const print = await prisma.letterheadPrint.update({
      where: { id },
      data: { deletedAt: new Date(), deletedBy: req.user!.email },
    });
    res.json({ success: true, mode: "soft", print });
  }
);

router.post(
  "/:id/restore",
  requireAuth,
  requireAdminOrPerm("letterhead-restore", "letterhead-hard-delete"),
  async (req, res) => {
    const id = String(req.params.id);
    const print = await prisma.letterheadPrint.update({
      where: { id },
      data: { deletedAt: null, deletedBy: null },
    });
    res.json({ print });
  }
);

export default router;
