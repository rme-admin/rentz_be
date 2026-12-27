import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requirePortalPerm } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { serializeItem } from "../utils/serializers";

const router = Router();

const wishlistUpsertSchema = z.object({
  itemId: z.string().min(1),
  quantity: z.number().int().min(1).default(1),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  rateTier: z.enum(["daily", "weekly", "monthly"]).optional(),
  fulfillmentChosen: z.enum(["delivery", "pickup"]).optional(),
  selectedPickupHubId: z.string().optional(),
});

const wishlistPatchSchema = z.object({
  quantity: z.number().int().min(1).optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  rateTier: z.enum(["daily", "weekly", "monthly"]).optional(),
  fulfillmentChosen: z.enum(["delivery", "pickup"]).optional(),
  selectedPickupHubId: z.string().nullable().optional(),
});

function serializeWishlistEntry(entry: {
  id: string;
  quantity: number;
  startDate: string | null;
  endDate: string | null;
  rateTier: string | null;
  fulfillmentChosen: string | null;
  selectedPickupHubId: string | null;
  createdAt: Date;
  item: Parameters<typeof serializeItem>[0];
}) {
  return {
    id: entry.id,
    item: serializeItem(entry.item),
    quantity: entry.quantity,
    startDate: entry.startDate ?? undefined,
    endDate: entry.endDate ?? undefined,
    rateTier: (entry.rateTier as "daily" | "weekly" | "monthly") ?? undefined,
    fulfillmentChosen: (entry.fulfillmentChosen as "delivery" | "pickup") ?? undefined,
    selectedPickupHubId: entry.selectedPickupHubId ?? undefined,
    createdAt: entry.createdAt.toISOString(),
  };
}

router.get("/", requireAuth, async (req, res) => {
  const entries = await prisma.wishlistItem.findMany({
    where: { userId: req.user!.id },
    include: {
      item: {
        include: {
          owner: true,
          pickupHubs: { include: { hub: true } },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  res.json({ wishlist: entries.map(serializeWishlistEntry) });
});

router.post("/", requireAuth, requirePortalPerm("user-portal-wishlist"), async (req, res) => {
  const data = wishlistUpsertSchema.parse(req.body);

  const item = await prisma.item.findUnique({ where: { id: data.itemId } });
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

  const entry = await prisma.wishlistItem.upsert({
    where: {
      userId_itemId: {
        userId: req.user!.id,
        itemId: data.itemId,
      },
    },
    update: {
      quantity: data.quantity,
      ...(data.startDate !== undefined && { startDate: data.startDate }),
      ...(data.endDate !== undefined && { endDate: data.endDate }),
      ...(data.rateTier !== undefined && { rateTier: data.rateTier }),
      ...(data.fulfillmentChosen !== undefined && { fulfillmentChosen: data.fulfillmentChosen }),
      ...(data.selectedPickupHubId !== undefined && { selectedPickupHubId: data.selectedPickupHubId }),
    },
    create: {
      userId: req.user!.id,
      itemId: data.itemId,
      quantity: data.quantity,
      startDate: data.startDate ?? null,
      endDate: data.endDate ?? null,
      rateTier: data.rateTier ?? null,
      fulfillmentChosen: data.fulfillmentChosen ?? null,
      selectedPickupHubId: data.selectedPickupHubId ?? null,
    },
    include: {
      item: {
        include: {
          owner: true,
          pickupHubs: { include: { hub: true } },
        },
      },
    },
  });

  res.status(201).json({ wishlistItem: serializeWishlistEntry(entry) });
});

router.patch("/:itemId", requireAuth, requirePortalPerm("user-portal-wishlist"), async (req, res) => {
  const itemId = String(req.params.itemId);
  const data = wishlistPatchSchema.parse(req.body);

  const existing = await prisma.wishlistItem.findUnique({
    where: { userId_itemId: { userId: req.user!.id, itemId } },
    include: { item: true },
  });
  if (!existing) {
    throw new AppError("Wishlist item not found", 404);
  }

  if (data.quantity !== undefined) {
    if (existing.item.stock < 1) {
      throw new AppError("Item is currently out of stock", 400);
    }
    if (data.quantity > existing.item.stock) {
      throw new AppError(
        `Requested quantity (${data.quantity}) exceeds available stock (${existing.item.stock})`,
        400
      );
    }
  }

  const updated = await prisma.wishlistItem.update({
    where: { userId_itemId: { userId: req.user!.id, itemId } },
    data: {
      ...(data.quantity !== undefined && { quantity: data.quantity }),
      ...(data.startDate !== undefined && { startDate: data.startDate }),
      ...(data.endDate !== undefined && { endDate: data.endDate }),
      ...(data.rateTier !== undefined && { rateTier: data.rateTier }),
      ...(data.fulfillmentChosen !== undefined && { fulfillmentChosen: data.fulfillmentChosen }),
      ...(data.selectedPickupHubId !== undefined && { selectedPickupHubId: data.selectedPickupHubId }),
    },
    include: {
      item: {
        include: {
          owner: true,
          pickupHubs: { include: { hub: true } },
        },
      },
    },
  });

  res.json({ wishlistItem: serializeWishlistEntry(updated) });
});

router.delete("/:itemId", requireAuth, requirePortalPerm("user-portal-wishlist"), async (req, res) => {
  const itemId = String(req.params.itemId);
  await prisma.wishlistItem.deleteMany({
    where: { userId: req.user!.id, itemId },
  });
  res.json({ success: true });
});

router.delete("/", requireAuth, requirePortalPerm("user-portal-wishlist"), async (req, res) => {
  await prisma.wishlistItem.deleteMany({
    where: { userId: req.user!.id },
  });
  res.json({ success: true });
});

export default router;
