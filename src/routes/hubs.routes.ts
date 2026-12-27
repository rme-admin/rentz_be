import { Router } from "express";
import { z } from "zod";
import { Prisma } from "../../generated/prisma/client";
import { prisma } from "../config/prisma";
import { requireAuth, requireAdminOrPerm } from "../middleware/auth";
import { resolveDeleteAction } from "../utils/deletePolicy";

const router = Router();

const hubSchema = z.object({
  name: z.string().min(1),
  address: z.string().min(1),
  timings: z.string().min(1),
  phone: z.string().optional(),
  city: z.string().optional(),
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
  radiusKm: z.number().min(0.5).optional().default(10),
  servicePolygon: z
    .array(z.object({ lat: z.number(), lng: z.number() }))
    .nullable()
    .optional(),
  isActive: z.boolean().optional().default(true),
});

router.get("/", async (_req, res) => {
  const hubs = await prisma.pickupHub.findMany({
    where: { deletedAt: null },
    orderBy: { name: "asc" },
  });
  res.json({ hubs });
});

router.post("/", requireAuth, requireAdminOrPerm("master-hubs-edit"), async (req, res) => {
  const { servicePolygon, ...rest } = hubSchema.parse(req.body);
  const hub = await prisma.pickupHub.create({
    data: {
      id: `hub-${Date.now()}`,
      ...rest,
      ...(servicePolygon !== undefined && {
        servicePolygon:
          servicePolygon === null
            ? Prisma.JsonNull
            : (servicePolygon as unknown as Prisma.InputJsonValue),
      }),
    },
  });
  res.status(201).json({ hub });
});

router.put("/:id", requireAuth, requireAdminOrPerm("master-hubs-edit"), async (req, res) => {
  const id = String(req.params.id);
  const { servicePolygon, ...rest } = hubSchema.partial().parse(req.body);
  const hub = await prisma.pickupHub.update({
    where: { id },
    data: {
      ...rest,
      ...(servicePolygon !== undefined && {
        servicePolygon:
          servicePolygon === null
            ? Prisma.JsonNull
            : (servicePolygon as unknown as Prisma.InputJsonValue),
      }),
    },
  });
  res.json({ hub });
});

router.delete(
  "/:id",
  requireAuth,
  requireAdminOrPerm("master-hubs-edit", "hubs-soft-delete", "hubs-hard-delete"),
  async (req, res) => {
    const id = String(req.params.id);
    const mode = resolveDeleteAction({
      user: req.user!,
      requestedMode: req.query.mode,
      softPermKeys: ["hubs-soft-delete", "master-hubs-edit"],
      hardPermKeys: ["hubs-hard-delete"],
    });
    if (mode === "hard") {
      await prisma.pickupHub.delete({ where: { id } });
      res.json({ success: true, mode: "hard" });
      return;
    }
    const hub = await prisma.pickupHub.update({
      where: { id },
      data: { deletedAt: new Date(), deletedBy: req.user!.email, isActive: false },
    });
    res.json({ success: true, mode: "soft", hub });
  }
);

router.post(
  "/:id/restore",
  requireAuth,
  requireAdminOrPerm("hubs-restore", "hubs-hard-delete"),
  async (req, res) => {
    const id = String(req.params.id);
    const hub = await prisma.pickupHub.update({
      where: { id },
      data: { deletedAt: null, deletedBy: null, isActive: true },
    });
    res.json({ hub });
  }
);

export default router;
