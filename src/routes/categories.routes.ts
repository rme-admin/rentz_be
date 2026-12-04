import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireAdminOrPerm } from "../middleware/auth";
import { slugify } from "../utils/slugify";

const router = Router();

const categorySchema = z.object({
  name: z.string().min(1),
  parentId: z.string().nullable().optional().default(null),
  slug: z.string().optional(),
  isActive: z.boolean().optional().default(true),
});

router.get("/", async (_req, res) => {
  const categories = await prisma.productCategory.findMany({
    orderBy: { name: "asc" },
  });
  res.json({ categories });
});

router.post("/", requireAuth, requireAdminOrPerm("master-categories-edit", "master-categories"), async (req, res) => {
  const data = categorySchema.parse(req.body);
  const slug = data.slug || slugify(data.name) || `cat-${Date.now()}`;
  const category = await prisma.productCategory.create({
    data: {
      id: `cat-${Date.now()}`,
      name: data.name,
      parentId: data.parentId ?? null,
      slug,
      isActive: data.isActive,
    },
  });
  res.status(201).json({ category });
});

router.put("/:id", requireAuth, requireAdminOrPerm("master-categories-edit", "master-categories"), async (req, res) => {
  const id = String(req.params.id);
  const data = categorySchema.partial().parse(req.body);
  const category = await prisma.productCategory.update({
    where: { id },
    data,
  });
  res.json({ category });
});

router.delete("/:id", requireAuth, requireAdminOrPerm("master-categories-edit", "master-categories"), async (req, res) => {
  const id = String(req.params.id);
  await prisma.productCategory.delete({ where: { id } });
  res.json({ success: true });
});

export default router;
