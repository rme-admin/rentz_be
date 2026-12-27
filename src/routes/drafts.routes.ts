import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requirePortalPerm } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";

const router = Router();

const upsertDraftSchema = z.object({
  itemId: z.string().min(1),
  itemTitle: z.string().min(1),
  itemImage: z.string().optional().nullable(),
  draftData: z.record(z.string(), z.unknown()),
});

// GET /api/drafts - Get current user's active draft orders (non-expired)
router.get("/", requireAuth, async (req, res) => {
  const now = new Date();
  await prisma.draftOrder.deleteMany({
    where: { userId: req.user!.id, expiresAt: { lt: now } },
  });

  const drafts = await prisma.draftOrder.findMany({
    where: { userId: req.user!.id },
    orderBy: { updatedAt: "desc" },
  });

  res.json({ drafts });
});

// PUT /api/drafts - Save or update a draft order (auto-expires after 24 hours)
router.put("/", requireAuth, requirePortalPerm("user-portal-booking"), async (req, res) => {
  const data = upsertDraftSchema.parse(req.body);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  const draft = await prisma.draftOrder.upsert({
    where: {
      userId_itemId: {
        userId: req.user!.id,
        itemId: data.itemId,
      },
    },
    create: {
      userId: req.user!.id,
      itemId: data.itemId,
      itemTitle: data.itemTitle,
      itemImage: data.itemImage || null,
      draftData: data.draftData as object,
      expiresAt,
    },
    update: {
      itemTitle: data.itemTitle,
      itemImage: data.itemImage || null,
      draftData: data.draftData as object,
      reminder15mSent: false,
      reminder30mSent: false,
      reminder8hSent: false,
      expiresAt,
    },
  });

  res.json({ draft });
});

// DELETE /api/drafts/by-item/:itemId - Discard draft for a specific item
router.delete("/by-item/:itemId", requireAuth, requirePortalPerm("user-portal-booking"), async (req, res) => {
  const itemId = String(req.params.itemId);
  await prisma.draftOrder.deleteMany({
    where: { userId: req.user!.id, itemId },
  });
  res.json({ ok: true });
});

// DELETE /api/drafts/:id - Discard a specific draft order
router.delete("/:id", requireAuth, requirePortalPerm("user-portal-booking"), async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.draftOrder.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError("Draft order not found.", 404);
  }
  if (existing.userId !== req.user!.id) {
    throw new AppError("Not authorized to discard this draft.", 403);
  }
  await prisma.draftOrder.delete({ where: { id } });
  res.json({ ok: true });
});

export default router;
