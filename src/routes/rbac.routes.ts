import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireRole } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { serializeUser } from "../utils/serializers";

const router = Router();

const DEFAULT_PERMISSIONS = [
  { key: "dashboard", label: "Dashboard Overview", pageKey: "dashboard", apiPattern: "/api/rentals" },
  { key: "users-list", label: "Renters Directory", pageKey: "users-list", apiPattern: "/api/users" },
  { key: "users-add", label: "Add New Renter", pageKey: "users-add", apiPattern: "/api/users" },
  { key: "providers-list", label: "Lenders Directory", pageKey: "providers-list", apiPattern: "/api/users" },
  { key: "providers-add", label: "Add New Lender", pageKey: "providers-add", apiPattern: "/api/users" },
  { key: "official-listing", label: "RentZ Official Fleet", pageKey: "official-listing", apiPattern: "/api/items" },
  { key: "orders", label: "Orders, Agreements & Returns", pageKey: "orders", apiPattern: "/api/rentals" },
  { key: "requests-ekyc", label: "Rental 2nd-Level eKYC Verification", pageKey: "requests-ekyc", apiPattern: "/api/rentals" },
  { key: "requests-provider", label: "Lender Registration KYC", pageKey: "requests-provider", apiPattern: "/api/users" },
  { key: "requests-listing", label: "Add to Listing Approvals", pageKey: "requests-listing", apiPattern: "/api/items" },
  { key: "master-hubs", label: "RentZ Hubs & Map Setup", pageKey: "master-hubs", apiPattern: "/api/hubs" },
  { key: "master-categories", label: "Product Categories", pageKey: "master-categories", apiPattern: "/api/categories" },
  { key: "master-docs", label: "Identity Doc Types", pageKey: "master-docs", apiPattern: "/api/config" },
  { key: "master-fees", label: "Fees & Commission", pageKey: "master-fees", apiPattern: "/api/config" },
  { key: "master-razorpay", label: "Razorpay Payment Setup", pageKey: "master-razorpay", apiPattern: "/api/config" },
  { key: "master-cashfree", label: "Cashfree eKYC & Age Rules", pageKey: "master-cashfree", apiPattern: "/api/config" },
  { key: "master-smtp", label: "Zoho Mail & SMTP Setup", pageKey: "master-smtp", apiPattern: "/api/config" },
  { key: "master-pages", label: "Website Pages Content", pageKey: "master-pages", apiPattern: "/api/config" },
  { key: "master-contact", label: "Contact Us & Enquiries", pageKey: "master-contact", apiPattern: "/api/enquiries" },
];

async function ensureDefaultPermissions() {
  const count = await prisma.rbacPermission.count();
  if (count === 0) {
    await prisma.rbacPermission.createMany({
      data: DEFAULT_PERMISSIONS,
      skipDuplicates: true,
    });
  }
}

router.get("/permissions", requireAuth, requireRole("admin"), async (_req, res) => {
  await ensureDefaultPermissions();
  const permissions = await prisma.rbacPermission.findMany({
    orderBy: { createdAt: "asc" },
  });
  res.json({ permissions });
});

router.post("/permissions", requireAuth, requireRole("admin"), async (req, res) => {
  const data = z
    .object({
      key: z.string().min(2),
      label: z.string().min(2),
      pageKey: z.string().optional(),
      apiPattern: z.string().optional(),
    })
    .parse(req.body);

  const permission = await prisma.rbacPermission.create({
    data: {
      key: data.key.trim(),
      label: data.label.trim(),
      pageKey: data.pageKey?.trim() || null,
      apiPattern: data.apiPattern?.trim() || null,
    },
  });
  res.status(201).json({ permission });
});

router.delete("/permissions/:id", requireAuth, requireRole("admin"), async (req, res) => {
  await prisma.rbacPermission.delete({ where: { id: String(req.params.id) } });
  res.json({ success: true });
});

router.get("/roles", requireAuth, requireRole("admin"), async (_req, res) => {
  const roles = await prisma.rbacRole.findMany({
    orderBy: { createdAt: "asc" },
    include: { _count: { select: { users: true } } },
  });
  res.json({ roles });
});

router.post("/roles", requireAuth, requireRole("admin"), async (req, res) => {
  const data = z
    .object({
      name: z.string().min(2),
      description: z.string().optional(),
      permissions: z.array(z.string()).default([]),
    })
    .parse(req.body);

  const role = await prisma.rbacRole.create({
    data: {
      name: data.name.trim(),
      description: data.description?.trim() || "",
      permissions: data.permissions,
    },
  });
  res.status(201).json({ role });
});

router.put("/roles/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const data = z
    .object({
      name: z.string().min(2).optional(),
      description: z.string().optional(),
      permissions: z.array(z.string()).optional(),
    })
    .parse(req.body);

  const role = await prisma.rbacRole.update({
    where: { id: String(req.params.id) },
    data: {
      ...(data.name !== undefined && { name: data.name.trim() }),
      ...(data.description !== undefined && { description: data.description.trim() }),
      ...(data.permissions !== undefined && { permissions: data.permissions }),
    },
  });
  res.json({ role });
});

router.delete("/roles/:id", requireAuth, requireRole("admin"), async (req, res) => {
  await prisma.rbacRole.delete({ where: { id: String(req.params.id) } });
  res.json({ success: true });
});

router.get("/employees", requireAuth, requireRole("admin"), async (_req, res) => {
  const employees = await prisma.user.findMany({
    where: { role: { in: ["employee", "admin"] } },
    include: { rbacRole: true },
    orderBy: { createdAt: "desc" },
  });
  res.json({ employees: employees.map(serializeUser) });
});

router.post("/employees", requireAuth, requireRole("admin"), async (req, res) => {
  const data = z
    .object({
      email: z.string().email(),
      password: z.string().min(4),
      firstName: z.string().min(1),
      lastName: z.string().optional().default(""),
      phone: z.string().min(4),
      rbacRoleId: z.string().min(1),
    })
    .parse(req.body);

  const normalizedEmail = data.email.toLowerCase().trim();
  const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (existing) {
    throw new AppError("A user with this email already exists.", 409);
  }

  const passwordHash = await bcrypt.hash(data.password, 10);
  const created = await prisma.user.create({
    data: {
      email: normalizedEmail,
      passwordHash,
      firstName: data.firstName.trim(),
      lastName: data.lastName.trim(),
      phone: data.phone.trim(),
      address: "RentZ Operations",
      status: "Employed",
      gender: "Other",
      role: "employee",
      rbacRoleId: data.rbacRoleId,
      isEmailVerified: true,
    },
    include: { rbacRole: true },
  });

  res.status(201).json({ employee: serializeUser(created) });
});

router.put("/employees/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const data = z
    .object({
      rbacRoleId: z.string().nullable().optional(),
      isActive: z.boolean().optional(),
      firstName: z.string().optional(),
      lastName: z.string().optional(),
      phone: z.string().optional(),
    })
    .parse(req.body);

  const updated = await prisma.user.update({
    where: { id: String(req.params.id) },
    data: {
      ...(data.rbacRoleId !== undefined && { rbacRoleId: data.rbacRoleId }),
      ...(data.isActive !== undefined && { isActive: data.isActive }),
      ...(data.firstName !== undefined && { firstName: data.firstName }),
      ...(data.lastName !== undefined && { lastName: data.lastName }),
      ...(data.phone !== undefined && { phone: data.phone }),
    },
    include: { rbacRole: true },
  });

  res.json({ employee: serializeUser(updated) });
});

export default router;
