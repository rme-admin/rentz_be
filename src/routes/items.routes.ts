import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireAdminOrPerm } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { serializeItem } from "../utils/serializers";
import { slugify } from "../utils/slugify";

const router = Router();

const itemInputSchema = z.object({
  title: z.string().min(2),
  slug: z.string().optional(),
  category: z.string().min(1),
  keywords: z.array(z.string()).max(10).optional().default([]),
  description: z.string().min(1),
  images: z.array(z.string()).optional().default([]),
  rates: z.object({
    daily: z.number().nonnegative(),
    weekly: z.number().nonnegative(),
    monthly: z.number().nonnegative(),
    enabledTiers: z
      .object({
        daily: z.boolean(),
        weekly: z.boolean(),
        monthly: z.boolean(),
      })
      .optional(),
  }),
  safetyDeposit: z.number().nonnegative(),
  lateFeeDailyPercent: z.number().nonnegative().default(1.5),
  lateFeePerDay: z.number().nonnegative(),
  stock: z.number().int().nonnegative().default(1),
  condition: z.enum(["Brand New", "Like New", "Good"]).default("Like New"),
  fulfillment: z.enum(["delivery", "pickup", "both"]).default("both"),
  hasHomeDelivery: z.boolean().optional(),
  isOfficialFleet: z.boolean().optional().default(false),
  status: z.enum(["active", "pending_approval", "rejected", "inactive"]).optional(),
  deliveryFeeRange: z.object({
    min: z.number().nonnegative(),
    max: z.number().nonnegative(),
    defaultEstimate: z.number().nonnegative(),
  }),
  pickupHubIds: z.array(z.string()).optional(),
  pickupHubs: z.array(z.object({ id: z.string() })).optional(),
  specifications: z
    .array(z.object({ id: z.string(), name: z.string(), value: z.string() }))
    .optional()
    .default([]),
  idRequirements: z.object({
    requiredCount: z.union([z.literal(1), z.literal(2)]),
    allowedTypes: z.array(z.string()),
    mandatoryTypes: z.array(z.string()),
  }),
  ownerLocation: z.string().optional(),
  ownerPhone: z.string().optional(),
  featured: z.boolean().optional().default(false),
});

router.get("/", async (req, res) => {
  const { status, category, search, hubId, ownerId, featured } = req.query;

  const where: Record<string, unknown> = {};

  if (status && status !== "all") {
    where.status = String(status);
  } else if (!status) {
    where.status = "active";
  }

  if (category && category !== "All Items") {
    where.category = String(category);
  }

  if (ownerId) {
    where.ownerId = String(ownerId);
  }

  if (featured === "true") {
    where.featured = true;
  }

  if (hubId) {
    where.pickupHubs = { some: { hubId: String(hubId) } };
  }

  const items = await prisma.item.findMany({
    where,
    include: {
      owner: true,
      pickupHubs: { include: { hub: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  let serialized = items.map(serializeItem);

  if (search) {
    const q = String(search).toLowerCase().trim();
    serialized = serialized.filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        it.description.toLowerCase().includes(q) ||
        it.category.toLowerCase().includes(q) ||
        (it.keywords as string[]).some((k) => k.toLowerCase().includes(q))
    );
  }

  res.json({ items: serialized });
});

router.get("/:idOrSlug", async (req, res) => {
  const { idOrSlug } = req.params;
  const item = await prisma.item.findFirst({
    where: {
      OR: [{ id: idOrSlug }, { slug: idOrSlug }],
    },
    include: {
      owner: true,
      pickupHubs: { include: { hub: true } },
    },
  });

  if (!item) {
    throw new AppError("Item not found", 404);
  }

  res.json({ item: serializeItem(item) });
});

router.post("/", requireAuth, async (req, res) => {
  const data = itemInputSchema.parse(req.body);
  const currentOwner = await prisma.user.findUnique({ where: { id: req.user!.id } });
  const isOfficialHubLender = currentOwner?.lenderType === "official_hub";
  if (
    req.user!.role !== "admin" &&
    !isOfficialHubLender &&
    currentOwner?.ownerKycStatus !== "APPROVED"
  ) {
    throw new AppError(
      "Your lender account is pending verification. Complete eKYC approval before listing products.",
      403
    );
  }

  const baseSlug = slugify(data.slug || data.title) || `item-${Date.now()}`;
  const slugExists = await prisma.item.findUnique({ where: { slug: baseSlug } });
  const finalSlug = slugExists ? `${baseSlug}-${Date.now().toString().slice(-4)}` : baseSlug;

  const hubIds =
    data.pickupHubIds ??
    (data.pickupHubs ? data.pickupHubs.map((h) => h.id) : []);

  const itemStatus =
    data.status ?? (req.user!.role === "admin" ? "active" : "pending_approval");

  const created = await prisma.item.create({
    data: {
      id: `item-${Date.now()}`,
      slug: finalSlug,
      title: data.title,
      category: data.category,
      keywords: data.keywords.slice(0, 3),
      description: data.description,
      images: data.images,
      rates: data.rates,
      safetyDeposit: data.safetyDeposit,
      lateFeeDailyPercent: data.lateFeeDailyPercent,
      lateFeePerDay: data.lateFeePerDay,
      stock: data.stock,
      rating: 5.0,
      reviewCount: 1,
      condition: data.condition,
      fulfillment: data.fulfillment,
      hasHomeDelivery: data.hasHomeDelivery ?? data.fulfillment !== "pickup",
      isOfficialFleet: req.user!.role === "admin" ? data.isOfficialFleet : isOfficialHubLender,
      status: itemStatus,
      deliveryFeeRange: data.deliveryFeeRange,
      specifications: data.specifications,
      idRequirements: data.idRequirements,
      ownerId: req.user!.id,
      ownerLocation: data.ownerLocation || req.user!.address,
      ownerPhone: data.ownerPhone || req.user!.phone,
      featured: data.featured,
      pickupHubs:
        hubIds.length > 0
          ? { create: hubIds.map((hubId) => ({ hubId })) }
          : undefined,
    },
    include: {
      owner: true,
      pickupHubs: { include: { hub: true } },
    },
  });

  res.status(201).json({ item: serializeItem(created) });
});

router.put("/:id", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.item.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError("Item not found", 404);
  }
  if (existing.ownerId !== req.user!.id && req.user!.role !== "admin") {
    throw new AppError("Not authorized to update this item", 403);
  }

  const data = itemInputSchema.partial().parse(req.body);
  if (
    req.user!.role !== "admin" &&
    (data.status === "active" || data.status === "pending_approval")
  ) {
    const currentOwner = await prisma.user.findUnique({ where: { id: existing.ownerId } });
    if (
      currentOwner?.lenderType !== "official_hub" &&
      currentOwner?.ownerKycStatus !== "APPROVED"
    ) {
      throw new AppError(
        "Your lender account is pending verification. Products cannot be activated until eKYC is approved.",
        403
      );
    }
  }
  const hubIds =
    data.pickupHubIds ??
    (data.pickupHubs ? data.pickupHubs.map((h) => h.id) : undefined);

  const updated = await prisma.$transaction(async (tx) => {
    if (hubIds !== undefined) {
      await tx.itemPickupHub.deleteMany({ where: { itemId: id } });
      if (hubIds.length > 0) {
        await tx.itemPickupHub.createMany({
          data: hubIds.map((hubId) => ({ itemId: id, hubId })),
          skipDuplicates: true,
        });
      }
    }

    return tx.item.update({
      where: { id },
      data: {
        ...(data.title !== undefined && { title: data.title }),
        ...(data.category !== undefined && { category: data.category }),
        ...(data.keywords !== undefined && { keywords: data.keywords.slice(0, 3) }),
        ...(data.description !== undefined && { description: data.description }),
        ...(data.images !== undefined && { images: data.images }),
        ...(data.rates !== undefined && { rates: data.rates }),
        ...(data.safetyDeposit !== undefined && { safetyDeposit: data.safetyDeposit }),
        ...(data.lateFeeDailyPercent !== undefined && { lateFeeDailyPercent: data.lateFeeDailyPercent }),
        ...(data.lateFeePerDay !== undefined && { lateFeePerDay: data.lateFeePerDay }),
        ...(data.stock !== undefined && { stock: data.stock }),
        ...(data.condition !== undefined && { condition: data.condition }),
        ...(data.fulfillment !== undefined && { fulfillment: data.fulfillment }),
        ...(data.hasHomeDelivery !== undefined && { hasHomeDelivery: data.hasHomeDelivery }),
        ...(data.status !== undefined && { status: data.status }),
        ...(data.deliveryFeeRange !== undefined && { deliveryFeeRange: data.deliveryFeeRange }),
        ...(data.specifications !== undefined && { specifications: data.specifications }),
        ...(data.idRequirements !== undefined && { idRequirements: data.idRequirements }),
        ...(data.ownerLocation !== undefined && { ownerLocation: data.ownerLocation }),
        ...(data.featured !== undefined && { featured: data.featured }),
      },
      include: {
        owner: true,
        pickupHubs: { include: { hub: true } },
      },
    });
  });

  res.json({ item: serializeItem(updated) });
});

router.patch("/:id/review", requireAuth, requireAdminOrPerm("requests-listing-action"), async (req, res) => {
  const id = String(req.params.id);
  const { status } = z.object({ status: z.enum(["approved", "rejected"]) }).parse(req.body);

  const updated = await prisma.item.update({
    where: { id },
    data: { status: status === "approved" ? "active" : "rejected" },
    include: {
      owner: true,
      pickupHubs: { include: { hub: true } },
    },
  });

  res.json({ item: serializeItem(updated) });
});

router.delete("/:id", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.item.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError("Item not found", 404);
  }
  if (existing.ownerId !== req.user!.id && req.user!.role !== "admin") {
    throw new AppError("Not authorized to delete this item", 403);
  }

  await prisma.item.delete({ where: { id } });
  res.json({ success: true });
});

export default router;
