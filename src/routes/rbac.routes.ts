import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireRole } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { serializeUser } from "../utils/serializers";
import { sendRegistrationAndSetPasswordNotice } from "../services/onboarding.service";

const router = Router();

const DEFAULT_PERMISSIONS = [
  // Page / Navigation Permissions
  { key: "dashboard", label: "Dashboard Overview (View)", pageKey: "dashboard", apiPattern: "/api/rentals" },
  { key: "users-list", label: "Renters Directory (View)", pageKey: "users-list", apiPattern: "/api/users" },
  { key: "users-add", label: "Add New Renter", pageKey: "users-add", apiPattern: "/api/users" },
  { key: "users-ekyc-setup", label: "eKYC Setup (Customer)", pageKey: "users-ekyc-setup", apiPattern: "/api/config" },
  { key: "providers-list", label: "Lenders Directory (View)", pageKey: "providers-list", apiPattern: "/api/users" },
  { key: "providers-add", label: "Add New Lender", pageKey: "providers-add", apiPattern: "/api/users" },
  { key: "lenders-ekyc-setup", label: "eKYC Setup (Lender)", pageKey: "lenders-ekyc-setup", apiPattern: "/api/config" },
  { key: "official-listing", label: "Product Listing: Official Listing (View/Add)", pageKey: "official-listing", apiPattern: "/api/items" },
  { key: "products-bulk-import", label: "Product Listing: Bulk Excel/CSV Import", pageKey: "official-listing", apiPattern: "/api/items" },
  { key: "lender-listings", label: "Product Listing: Lender Listings (View)", pageKey: "lender-listings", apiPattern: "/api/items" },
  { key: "orders", label: "Orders, Agreements & Returns (View)", pageKey: "orders", apiPattern: "/api/rentals" },
  { key: "orders-view", label: "Orders: View All Bookings & Details", pageKey: "orders", apiPattern: "/api/rentals" },
  { key: "orders-verifications", label: "Orders: Customer Verifications & Rules", pageKey: "orders-verifications", apiPattern: "/api/rentals" },
  { key: "requests-ekyc", label: "Account eKYC Verification Queue (View)", pageKey: "requests-ekyc", apiPattern: "/api/ekyc" },
  { key: "users-ekyc", label: "Users: Account eKYC Verification Queue", pageKey: "requests-ekyc", apiPattern: "/api/ekyc" },
  { key: "requests-provider", label: "Lender eKYC Queue (View)", pageKey: "requests-provider", apiPattern: "/api/users" },
  { key: "requests-listing", label: "Product Listing: Listing Approvals (View)", pageKey: "requests-listing", apiPattern: "/api/items" },
  { key: "master-hubs", label: "RentZ Hubs (View)", pageKey: "master-hubs", apiPattern: "/api/hubs" },
  { key: "master-categories", label: "Product Categories (View)", pageKey: "master-categories", apiPattern: "/api/categories" },
  { key: "master-docs", label: "Identity Doc Types (View)", pageKey: "master-docs", apiPattern: "/api/config" },
  { key: "master-agreement", label: "Legal Agreement Template (View/Edit)", pageKey: "master-agreement", apiPattern: "/api/config" },
  { key: "master-fees", label: "Fees & Commission (View)", pageKey: "master-fees", apiPattern: "/api/config" },
  { key: "master-razorpay", label: "Razorpay Payment Setup (View)", pageKey: "master-razorpay", apiPattern: "/api/config" },
  { key: "master-cashfree", label: "Cashfree eKYC & Age Rules (View)", pageKey: "master-cashfree", apiPattern: "/api/config" },
  { key: "master-smtp", label: "Zoho Mail & SMTP Setup (View)", pageKey: "master-smtp", apiPattern: "/api/config" },
  { key: "master-sms", label: "SMS Gateway Setup (View/Edit)", pageKey: "master-sms", apiPattern: "/api/config" },
  { key: "master-maps", label: "Google Maps Setup (View/Edit)", pageKey: "master-maps", apiPattern: "/api/config" },
  { key: "master-google-auth", label: "Google Sign-In OAuth Setup (View/Edit)", pageKey: "master-google-auth", apiPattern: "/api/config" },
  { key: "templates-letterhead", label: "Templates: Official Letterhead Builder & Print", pageKey: "templates-letterhead", apiPattern: "/api/letterhead" },
  { key: "master-pages", label: "Website Pages Content (View)", pageKey: "master-pages", apiPattern: "/api/config" },
  { key: "master-faq", label: "Help & FAQs (View)", pageKey: "master-faq", apiPattern: "/api/config" },
  { key: "master-contact", label: "Contact Us & Enquiries (View)", pageKey: "master-contact", apiPattern: "/api/enquiries" },
  { key: "access-users", label: "Accesses: Employee Users", pageKey: "access-users", apiPattern: "/api/rbac" },
  { key: "access-roles", label: "Accesses: Roles", pageKey: "access-roles", apiPattern: "/api/rbac" },
  { key: "access-permissions", label: "Accesses: Permissions", pageKey: "access-permissions", apiPattern: "/api/rbac" },

  // Granular Action Permissions (Status Changes, Editing, Approvals, Deletion)
  { key: "users-status", label: "Action: Enable/Disable Renter & Request Re-KYC", pageKey: "users-list", apiPattern: "/api/users" },
  { key: "users-delete", label: "Action: Soft Delete User Account", pageKey: "users-list", apiPattern: "/api/users" },
  { key: "users-restore", label: "Action: Restore Soft-Deleted Users", pageKey: "users-list", apiPattern: "/api/users" },
  { key: "users-hard-delete", label: "Action: Hard Delete & View Soft-Deleted Users", pageKey: "users-list", apiPattern: "/api/users" },
  { key: "users-ekyc-action", label: "Action: Review Manual Account eKYC", pageKey: "requests-ekyc", apiPattern: "/api/ekyc" },
  { key: "users-ekyc-review", label: "Action: Review & Sync User Account eKYC Details", pageKey: "requests-ekyc", apiPattern: "/api/ekyc" },
  { key: "providers-status", label: "Action: Enable/Disable Lender Account", pageKey: "providers-list", apiPattern: "/api/users" },
  { key: "items-create", label: "Action: Add Official Fleet Item", pageKey: "official-listing", apiPattern: "/api/items" },
  { key: "items-edit", label: "Action: Edit / Change Status of Product Listing", pageKey: "official-listing", apiPattern: "/api/items" },
  { key: "items-delete", label: "Action: Soft Delete Product Listing", pageKey: "official-listing", apiPattern: "/api/items" },
  { key: "items-restore", label: "Action: Restore Soft-Deleted Product Listing", pageKey: "official-listing", apiPattern: "/api/items" },
  { key: "items-hard-delete", label: "Action: Hard Delete & View Deleted Product Listings", pageKey: "official-listing", apiPattern: "/api/items" },
  { key: "orders-edit", label: "Action: Edit Order Status, Delivery Fee & Request Info", pageKey: "orders", apiPattern: "/api/rentals" },
  { key: "orders-extend", label: "Action: Extend Rental Period", pageKey: "orders", apiPattern: "/api/rentals" },
  { key: "orders-settle", label: "Action: Settle Return / Reject Return", pageKey: "orders", apiPattern: "/api/rentals" },
  { key: "orders-delete", label: "Action: Soft Delete Rental Order", pageKey: "orders", apiPattern: "/api/rentals" },
  { key: "orders-restore", label: "Action: Restore Soft-Deleted Rental Order", pageKey: "orders", apiPattern: "/api/rentals" },
  { key: "orders-hard-delete", label: "Action: Hard Delete & View Deleted Rental Orders", pageKey: "orders", apiPattern: "/api/rentals" },
  { key: "requests-ekyc-action", label: "Action: Approve / Need Info / Reject Rental eKYC", pageKey: "requests-ekyc", apiPattern: "/api/rentals" },
  { key: "requests-provider-action", label: "Action: Approve / Reject Lender KYC", pageKey: "requests-provider", apiPattern: "/api/users" },
  { key: "requests-listing-action", label: "Action: Approve / Reject Listing Request", pageKey: "requests-listing", apiPattern: "/api/items" },
  { key: "master-hubs-edit", label: "Action: Add / Edit / Toggle Hubs", pageKey: "master-hubs", apiPattern: "/api/hubs" },
  { key: "hubs-soft-delete", label: "Action: Soft Delete RentZ Hub", pageKey: "master-hubs", apiPattern: "/api/hubs" },
  { key: "hubs-restore", label: "Action: Restore Soft-Deleted Hub", pageKey: "master-hubs", apiPattern: "/api/hubs" },
  { key: "hubs-hard-delete", label: "Action: Hard Delete & View Deleted Hubs", pageKey: "master-hubs", apiPattern: "/api/hubs" },
  { key: "master-categories-edit", label: "Action: Add / Edit Product Categories", pageKey: "master-categories", apiPattern: "/api/categories" },
  { key: "categories-soft-delete", label: "Action: Soft Delete Product Category", pageKey: "master-categories", apiPattern: "/api/categories" },
  { key: "categories-restore", label: "Action: Restore Soft-Deleted Category", pageKey: "master-categories", apiPattern: "/api/categories" },
  { key: "categories-hard-delete", label: "Action: Hard Delete & View Deleted Categories", pageKey: "master-categories", apiPattern: "/api/categories" },
  { key: "master-docs-edit", label: "Action: Add / Edit Identity Doc Types", pageKey: "master-docs", apiPattern: "/api/config" },
  { key: "docs-soft-delete", label: "Action: Soft Delete Identity Doc Type", pageKey: "master-docs", apiPattern: "/api/config" },
  { key: "docs-restore", label: "Action: Restore Soft-Deleted Identity Doc Type", pageKey: "master-docs", apiPattern: "/api/config" },
  { key: "docs-hard-delete", label: "Action: Hard Delete & View Deleted Doc Types", pageKey: "master-docs", apiPattern: "/api/config" },
  { key: "letterhead-soft-delete", label: "Action: Soft Delete Letterhead Print", pageKey: "templates-letterhead", apiPattern: "/api/letterhead" },
  { key: "letterhead-restore", label: "Action: Restore Soft-Deleted Letterhead Print", pageKey: "templates-letterhead", apiPattern: "/api/letterhead" },
  { key: "letterhead-hard-delete", label: "Action: Hard Delete & View Deleted Letterhead Prints", pageKey: "templates-letterhead", apiPattern: "/api/letterhead" },
  { key: "master-fees-edit", label: "Action: Update Fees & Commission", pageKey: "master-fees", apiPattern: "/api/config" },
  { key: "master-razorpay-edit", label: "Action: Update Razorpay Payment Setup", pageKey: "master-razorpay", apiPattern: "/api/config" },
  { key: "master-cashfree-edit", label: "Action: Update Cashfree eKYC & Verification Criteria", pageKey: "master-cashfree", apiPattern: "/api/config" },
  { key: "master-smtp-edit", label: "Action: Update & Test Zoho Mail / SMTP Setup", pageKey: "master-smtp", apiPattern: "/api/config" },
  { key: "master-pages-edit", label: "Action: Edit Website Pages Content", pageKey: "master-pages", apiPattern: "/api/config" },
  { key: "master-faq-edit", label: "Action: Add / Edit / Delete Help FAQs", pageKey: "master-faq", apiPattern: "/api/config" },
  { key: "master-contact-reply", label: "Action: Change Enquiry Status & Reply via Mail", pageKey: "master-contact", apiPattern: "/api/enquiries" },
  { key: "master-contact-delete", label: "Action: Soft Delete Contact Enquiry", pageKey: "master-contact", apiPattern: "/api/enquiries" },
  { key: "enquiries-restore", label: "Action: Restore Soft-Deleted Contact Enquiry", pageKey: "master-contact", apiPattern: "/api/enquiries" },
  { key: "enquiries-hard-delete", label: "Action: Hard Delete & View Deleted Enquiries", pageKey: "master-contact", apiPattern: "/api/enquiries" },
  { key: "trash-view", label: "Data Recovery (Trash): View Soft-Deleted Records", pageKey: "trash-recovery", apiPattern: "/api/trash" },
];

export async function ensureDefaultPermissions() {
  await prisma.rbacPermission.createMany({
    data: DEFAULT_PERMISSIONS,
    skipDuplicates: true,
  });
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

  sendRegistrationAndSetPasswordNotice({
    userId: created.id,
    email: created.email,
    phone: created.phone,
    firstName: created.firstName,
    originHeader: req.headers.origin,
  }).catch(() => {});

  res.status(201).json({ employee: serializeUser(created) });
});

router.put("/employees/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const id = String(req.params.id);
  const data = z
    .object({
      rbacRoleId: z.string().nullable().optional(),
      isActive: z.boolean().optional(),
      firstName: z.string().min(1).optional(),
      lastName: z.string().optional(),
      email: z.string().email().optional(),
      phone: z.string().min(4).optional(),
      password: z.string().min(4).optional().or(z.literal("")),
    })
    .parse(req.body);

  let normalizedEmail: string | undefined;
  if (data.email !== undefined) {
    normalizedEmail = data.email.toLowerCase().trim();
    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing && existing.id !== id) {
      throw new AppError("A user with this email already exists.", 409);
    }
  }

  const passwordHash =
    data.password && data.password.trim().length >= 4
      ? await bcrypt.hash(data.password.trim(), 10)
      : undefined;

  const updated = await prisma.user.update({
    where: { id },
    data: {
      ...(data.rbacRoleId !== undefined && { rbacRoleId: data.rbacRoleId }),
      ...(data.isActive !== undefined && { isActive: data.isActive }),
      ...(data.firstName !== undefined && { firstName: data.firstName.trim() }),
      ...(data.lastName !== undefined && { lastName: data.lastName.trim() }),
      ...(normalizedEmail !== undefined && { email: normalizedEmail }),
      ...(data.phone !== undefined && { phone: data.phone.trim() }),
      ...(passwordHash !== undefined && { passwordHash }),
    },
    include: { rbacRole: true },
  });

  res.json({ employee: serializeUser(updated) });
});

router.delete("/employees/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const id = String(req.params.id);
  if (id === req.user!.id) {
    throw new AppError("You cannot delete your own account.", 400);
  }
  const target = await prisma.user.findUnique({ where: { id } });
  if (!target || (target.role !== "employee" && target.role !== "admin")) {
    throw new AppError("Employee user not found", 404);
  }
  await prisma.user.delete({ where: { id } });
  res.json({ success: true });
});

router.post("/permissions/bulk", requireAuth, requireRole("admin"), async (req, res) => {
  const { rows } = z
    .object({
      rows: z
        .array(
          z.object({
            key: z.string().min(2),
            label: z.string().min(2),
            pageKey: z.string().optional().nullable(),
            apiPattern: z.string().optional().nullable(),
          })
        )
        .min(1)
        .max(500),
    })
    .parse(req.body);

  let upserted = 0;
  for (const r of rows) {
    await prisma.rbacPermission.upsert({
      where: { key: r.key.trim() },
      update: {
        label: r.label.trim(),
        pageKey: r.pageKey || null,
        apiPattern: r.apiPattern || null,
      },
      create: {
        key: r.key.trim(),
        label: r.label.trim(),
        pageKey: r.pageKey || null,
        apiPattern: r.apiPattern || null,
      },
    });
    upserted += 1;
  }
  const permissions = await prisma.rbacPermission.findMany({ orderBy: { createdAt: "asc" } });
  res.status(201).json({ count: upserted, permissions });
});

router.post("/roles/bulk", requireAuth, requireRole("admin"), async (req, res) => {
  const { rows } = z
    .object({
      rows: z
        .array(
          z.object({
            name: z.string().min(2),
            description: z.string().optional().nullable(),
            permissions: z.array(z.string()).default([]),
          })
        )
        .min(1)
        .max(200),
    })
    .parse(req.body);

  let upserted = 0;
  for (const r of rows) {
    await prisma.rbacRole.upsert({
      where: { name: r.name.trim() },
      update: {
        description: r.description || null,
        permissions: r.permissions,
      },
      create: {
        name: r.name.trim(),
        description: r.description || null,
        permissions: r.permissions,
      },
    });
    upserted += 1;
  }
  const roles = await prisma.rbacRole.findMany({
    include: { _count: { select: { users: true } } },
    orderBy: { createdAt: "asc" },
  });
  res.status(201).json({ count: upserted, roles });
});

export default router;
