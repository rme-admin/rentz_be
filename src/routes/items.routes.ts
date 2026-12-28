import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireAdminOrPerm, hasUserPortalPerm } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { serializeItem } from "../utils/serializers";
import { slugify } from "../utils/slugify";
import { resolveDeleteAction } from "../utils/deletePolicy";

const router = Router();

const itemInputSchema = z.object({
  title: z.string().min(2),
  slug: z.string().optional(),
  category: z.string().min(1),
  keywords: z.array(z.string()).max(10).optional().default([]),
  description: z.string().min(1),
  images: z.array(z.string()).optional().default([]),
  rates: z.object({
    hourly: z.number().nonnegative().optional().default(0),
    daily: z.number().nonnegative(),
    weekly: z.number().nonnegative(),
    monthly: z.number().nonnegative(),
    enabledTiers: z
      .object({
        hourly: z.boolean().optional().default(false),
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
  const { status, category, search, hubId, ownerId, featured, page, limit, sort } = req.query;

  const where: Record<string, unknown> = { deletedAt: null };

  if (status && status !== "all") {
    where.status = String(status);
  } else if (!status) {
    where.status = "active";
  }

  if (category && category !== "All Items") {
    const catName = String(category).trim();
    const matchedCat = await prisma.productCategory.findFirst({
      where: { name: catName },
    });
    if (matchedCat) {
      const subCats = await prisma.productCategory.findMany({
        where: { parentId: matchedCat.id, isActive: true, deletedAt: null },
        select: { name: true },
      });
      const names = Array.from(new Set([matchedCat.name, ...subCats.map((s) => s.name)]));
      where.category = { in: names };
    } else {
      where.category = catName;
    }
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
    orderBy: [{ featured: "desc" }, { createdAt: "desc" }],
  });

  const getEffectiveDailyPrice = (ratesVal: unknown): number => {
    const r = (ratesVal || {}) as {
      daily?: number;
      weekly?: number;
      monthly?: number;
      hourly?: number;
    };
    if (typeof r.daily === "number" && r.daily > 0) return r.daily;
    if (typeof r.weekly === "number" && r.weekly > 0) return Math.round(r.weekly / 7);
    if (typeof r.monthly === "number" && r.monthly > 0) return Math.round(r.monthly / 30);
    if (typeof r.hourly === "number" && r.hourly > 0) return Math.round(r.hourly * 24);
    return 0;
  };

  let serialized = items.map(serializeItem);

  const minPriceParam = req.query.minPrice != null ? Number(req.query.minPrice) : null;
  const maxPriceParam = req.query.maxPrice != null ? Number(req.query.maxPrice) : null;
  const minRatingParam = req.query.minRating != null ? Number(req.query.minRating) : null;

  if (
    (minPriceParam !== null && Number.isFinite(minPriceParam)) ||
    (maxPriceParam !== null && Number.isFinite(maxPriceParam)) ||
    (minRatingParam !== null && Number.isFinite(minRatingParam))
  ) {
    serialized = serialized.filter((it) => {
      const price = getEffectiveDailyPrice(it.rates);
      if (minPriceParam !== null && Number.isFinite(minPriceParam) && price < minPriceParam) {
        return false;
      }
      if (maxPriceParam !== null && Number.isFinite(maxPriceParam) && price > maxPriceParam) {
        return false;
      }
      if (
        minRatingParam !== null &&
        Number.isFinite(minRatingParam) &&
        Number((it.rating || 0).toFixed(1)) < minRatingParam
      ) {
        return false;
      }
      return true;
    });
  }

  if (search) {
    const q = String(search).toLowerCase().trim();
    const tokens = q.split(/\s+/).filter(Boolean);
    const scored = serialized
      .map((it) => {
        const title = it.title.toLowerCase();
        const desc = it.description.toLowerCase();
        const cat = it.category.toLowerCase();
        const kws = (it.keywords as string[]).map((k) => k.toLowerCase());
        let score = 0;
        if (title === q) score += 120;
        else if (title.startsWith(q)) score += 70;
        else if (title.includes(q)) score += 45;
        if (kws.some((k) => k === q)) score += 50;
        else if (kws.some((k) => k.includes(q))) score += 25;
        if (cat.includes(q)) score += 20;
        if (desc.includes(q)) score += 10;
        for (const t of tokens) {
          if (title.includes(t)) score += 15;
          if (kws.some((k) => k.includes(t))) score += 10;
          if (desc.includes(t)) score += 4;
        }
        if (score > 0 && it.featured) score += 15;
        return { it, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    serialized = scored.map((x) => x.it);
  } else if (sort === "price_asc") {
    serialized.sort(
      (a, b) => getEffectiveDailyPrice(a.rates) - getEffectiveDailyPrice(b.rates)
    );
  } else if (sort === "price_desc") {
    serialized.sort(
      (a, b) => getEffectiveDailyPrice(b.rates) - getEffectiveDailyPrice(a.rates)
    );
  } else if (sort === "rating") {
    serialized.sort(
      (a, b) =>
        (b.rating || 0) - (a.rating || 0) ||
        (b.reviewCount || 0) - (a.reviewCount || 0)
    );
  } else {
    // Recommended (featured) items first, then newest
    serialized.sort((a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)));
  }

  const total = serialized.length;
  const pageNum = page ? Math.max(1, Number(page) || 1) : 1;
  const limitNum = limit ? Math.max(1, Math.min(100, Number(limit) || 12)) : 0;
  const pagedItems =
    limitNum > 0 ? serialized.slice((pageNum - 1) * limitNum, pageNum * limitNum) : serialized;

  res.json({
    items: pagedItems,
    total,
    page: pageNum,
    limit: limitNum || total,
    hasMore: limitNum > 0 ? pageNum * limitNum < total : false,
  });
});

router.post(
  "/bulk",
  requireAuth,
  requireAdminOrPerm("products-bulk-import", "items-create", "official-listing"),
  async (req, res) => {
    const bulkRowSchema = z.object({
      title: z.string().min(2),
      category: z.string().min(2),
      description: z.string().optional().default("Verified RentZ rental equipment."),
      dailyRate: z.number().positive(),
      weeklyRate: z.number().positive().optional(),
      monthlyRate: z.number().positive().optional(),
      safetyDeposit: z.number().nonnegative().default(1000),
      stock: z.number().int().min(1).default(1),
      condition: z.string().optional().default("Like New"),
      fulfillment: z.enum(["both", "pickup", "delivery"]).optional().default("both"),
      hubNamesOrIds: z.array(z.string()).optional().default([]),
      imageUrl: z.string().optional().default(""),
      keywords: z.array(z.string()).optional().default([]),
      featured: z.boolean().optional().default(false),
    });

    const { rows } = z.object({ rows: z.array(bulkRowSchema).min(1).max(200) }).parse(req.body);
    const allHubs = await prisma.pickupHub.findMany();
    const createdItems = [];

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const baseSlug = slugify(r.title) || `item-${Date.now()}-${i}`;
      const existingSlug = await prisma.item.findUnique({ where: { slug: baseSlug } });
      const finalSlug = existingSlug ? `${baseSlug}-${Date.now().toString().slice(-4)}-${i}` : baseSlug;

      const matchedHubIds = r.hubNamesOrIds
        .map((hRef) => {
          const clean = hRef.trim().toLowerCase();
          return allHubs.find(
            (h) => h.id.toLowerCase() === clean || h.name.toLowerCase() === clean
          )?.id;
        })
        .filter((id): id is string => Boolean(id));

      const weekly = r.weeklyRate ?? Math.round(r.dailyRate * 5);
      const monthly = r.monthlyRate ?? Math.round(r.dailyRate * 12);

      const created = await prisma.item.create({
        data: {
          id: `item-bulk-${Date.now()}-${i}`,
          slug: finalSlug,
          title: r.title.trim(),
          category: r.category.trim(),
          keywords: r.keywords.slice(0, 3),
          description: r.description.trim() || r.title.trim(),
          images: r.imageUrl.trim() ? [r.imageUrl.trim()] : [],
          rates: { daily: r.dailyRate, weekly, monthly },
          safetyDeposit: r.safetyDeposit,
          lateFeeDailyPercent: 1.5,
          lateFeePerDay: Math.round(r.safetyDeposit * 0.015),
          stock: r.stock,
          rating: 0,
          reviewCount: 0,
          condition: r.condition,
          fulfillment: r.fulfillment,
          hasHomeDelivery: r.fulfillment !== "pickup",
          isOfficialFleet: req.user!.role === "admin",
          status: req.user!.role === "admin" ? "active" : "pending_approval",
          deliveryFeeRange: { min: 79, max: 149, defaultEstimate: 99 },
          specifications: [],
          idRequirements: { mandatoryIds: ["Aadhaar Card"], requireLiveSelfie: false },
          ownerId: req.user!.id,
          ownerLocation: req.user!.address || "Manipal",
          ownerPhone: req.user!.phone,
          featured: r.featured,
          pickupHubs:
            matchedHubIds.length > 0
              ? { create: matchedHubIds.map((hubId) => ({ hubId })) }
              : undefined,
        },
        include: { owner: true, pickupHubs: { include: { hub: true } } },
      });
      createdItems.push(serializeItem(created));
    }

    res.status(201).json({ count: createdItems.length, items: createdItems });
  }
);

router.get("/:idOrSlug", async (req, res) => {
  const { idOrSlug } = req.params;
  const item = await prisma.item.findFirst({
    where: {
      deletedAt: null,
      OR: [{ id: idOrSlug }, { slug: idOrSlug }],
    },
    include: {
      owner: true,
      pickupHubs: { include: { hub: true } },
      reviews: {
        include: {
          user: { select: { firstName: true, lastName: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 30,
      },
    },
  });

  if (!item) {
    throw new AppError("Item not found", 404);
  }

  res.json({ item: serializeItem(item) });
});

router.post("/", requireAuth, async (req, res) => {
  if (
    req.user!.role !== "admin" &&
    req.user!.role !== "employee" &&
    !hasUserPortalPerm(req.user!, "lender-portal-new-item")
  ) {
    throw new AppError(
      "Creating new listings is currently restricted for your role by the administrator.",
      403
    );
  }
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

  const assignedHubIds = Array.isArray(currentOwner?.assignedHubIds)
    ? (currentOwner!.assignedHubIds as string[])
    : [];
  if (req.user!.role !== "admin" && assignedHubIds.length > 0 && hubIds.length > 0) {
    const unauthorized = hubIds.find((hid) => !assignedHubIds.includes(hid));
    if (unauthorized) {
      throw new AppError(
        "You can only list items inside your assigned service zone(s)/hub(s).",
        403
      );
    }
  }

  const policyRow = await prisma.platformConfig.findUnique({
    where: { key: "lender_policy_config" },
  });
  const requireApproval =
    (policyRow?.value as { requireLenderListingApproval?: boolean } | undefined)
      ?.requireLenderListingApproval !== false;

  const itemStatus =
    req.user!.role === "admin"
      ? data.status ?? "active"
      : requireApproval
      ? "pending_approval"
      : "active";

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
      rating: 0,
      reviewCount: 0,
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
  if (
    req.user!.role !== "admin" &&
    req.user!.role !== "employee" &&
    existing.ownerId === req.user!.id &&
    !hasUserPortalPerm(req.user!, "lender-portal-edit-item")
  ) {
    throw new AppError(
      "Deleting listings is currently restricted for your role by the administrator.",
      403
    );
  }
  if (existing.ownerId !== req.user!.id && req.user!.role !== "admin") {
    throw new AppError("Not authorized to update this item", 403);
  }
  if (
    req.user!.role !== "admin" &&
    req.user!.role !== "employee" &&
    !hasUserPortalPerm(req.user!, "lender-portal-edit-item")
  ) {
    throw new AppError(
      "Editing listings is currently restricted for your role by the administrator.",
      403
    );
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

  if (req.user!.role !== "admin" && hubIds && hubIds.length > 0) {
    const ownerRec = await prisma.user.findUnique({ where: { id: existing.ownerId } });
    const assignedHubIds = Array.isArray(ownerRec?.assignedHubIds)
      ? (ownerRec!.assignedHubIds as string[])
      : [];
    if (assignedHubIds.length > 0) {
      const unauthorized = hubIds.find((hid) => !assignedHubIds.includes(hid));
      if (unauthorized) {
        throw new AppError(
          "You can only assign items to your authorized service zone(s)/hub(s).",
          403
        );
      }
    }
  }

  if (
    req.user!.role !== "admin" &&
    data.status === "active" &&
    (existing.status === "pending_approval" || existing.status === "rejected")
  ) {
    const policyRow = await prisma.platformConfig.findUnique({
      where: { key: "lender_policy_config" },
    });
    const requireApproval =
      (policyRow?.value as { requireLenderListingApproval?: boolean } | undefined)
        ?.requireLenderListingApproval !== false;
    if (requireApproval) {
      throw new AppError(
        "Admin approval is required before this listing can become active.",
        403
      );
    }
  }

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
  if (
    req.user!.role !== "admin" &&
    req.user!.role !== "employee" &&
    existing.ownerId === req.user!.id &&
    !hasUserPortalPerm(req.user!, "lender-portal-edit-item")
  ) {
    throw new AppError(
      "Deleting listings is currently restricted for your role by the administrator.",
      403
    );
  }

  const mode = resolveDeleteAction({
    user: req.user!,
    requestedMode: req.query.mode,
    softPermKeys: ["items-delete"],
    hardPermKeys: ["items-hard-delete"],
    allowOwnerBypass: true,
    isOwner: existing.ownerId === req.user!.id,
  });

  if (mode === "hard") {
    await prisma.item.delete({ where: { id } });
    res.json({ success: true, mode: "hard" });
    return;
  }

  const updated = await prisma.item.update({
    where: { id },
    data: {
      deletedAt: new Date(),
      deletedBy: req.user!.email,
      status: "inactive",
    },
    include: {
      owner: true,
      pickupHubs: { include: { hub: true } },
    },
  });
  res.json({ success: true, mode: "soft", item: serializeItem(updated) });
});

router.post(
  "/:id/restore",
  requireAuth,
  requireAdminOrPerm("items-restore", "items-hard-delete"),
  async (req, res) => {
    const id = String(req.params.id);
    const updated = await prisma.item.update({
      where: { id },
      data: { deletedAt: null, deletedBy: null, status: "active" },
      include: {
        owner: true,
        pickupHubs: { include: { hub: true } },
      },
    });
    res.json({ item: serializeItem(updated) });
  }
);

export default router;
