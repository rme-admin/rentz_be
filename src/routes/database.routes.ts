import fs from "node:fs";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireRole } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { ensureDefaultPermissions } from "./rbac.routes";
import {
  generateSqlBackup,
  resetAutoIncrementCounters,
} from "../services/sqlBackup.service";

const router = Router();

const KEPT_CONFIG_KEYS = new Set([
  "razorpay_config",
  "smtp_config",
  "cashfree_config",
  "google_maps_config",
  "google_auth_config",
  "sms_config",
  "fee_config",
]);

const KEPT_ROLE_NAMES = new Set(["user", "admin", "lender"]);

const EMPTY_WEBSITE_PAGES = [
  { slug: "about", title: "About Us", content: "" },
  { slug: "privacy", title: "Privacy Policy", content: "" },
  { slug: "terms", title: "Terms and Conditions", content: "" },
];

export type ResetModuleKey =
  | "users"
  | "sessions"
  | "items"
  | "hubs"
  | "categories"
  | "orders"
  | "wishlists_drafts"
  | "ekyc"
  | "identity_docs"
  | "enquiries"
  | "letterheads"
  | "website_pages"
  | "custom_configs"
  | "custom_roles";

const ALL_MODULE_KEYS: [ResetModuleKey, ...ResetModuleKey[]] = [
  "users",
  "sessions",
  "items",
  "hubs",
  "categories",
  "orders",
  "wishlists_drafts",
  "ekyc",
  "identity_docs",
  "enquiries",
  "letterheads",
  "website_pages",
  "custom_configs",
  "custom_roles",
];

function serializeBackupLog(log: {
  id: string;
  actionType: string;
  filename: string;
  sizeBytes: number;
  tablesIncluded: unknown;
  tablesCleared: unknown;
  summary: unknown;
  createdByEmail: string | null;
  createdByName: string | null;
  createdAt: Date;
}) {
  return {
    id: log.id,
    actionType: log.actionType,
    filename: log.filename,
    sizeBytes: log.sizeBytes,
    tablesIncluded: Array.isArray(log.tablesIncluded) ? log.tablesIncluded : [],
    tablesCleared: Array.isArray(log.tablesCleared) ? log.tablesCleared : [],
    summary: log.summary || null,
    createdByEmail: log.createdByEmail,
    createdByName: log.createdByName,
    createdAt: log.createdAt.toISOString(),
  };
}

// GET /api/database/overview - Table counts, preserved settings & backup/reset history
router.get("/overview", requireAuth, requireRole("admin"), async (req, res) => {
  const currentAdminId = req.user!.id;

  const [
    nonAdminUsersCount,
    sessionsCount,
    itemsCount,
    hubsCount,
    categoriesCount,
    ordersCount,
    wishlistsCount,
    draftsCount,
    ekycCount,
    identityDocsCount,
    enquiriesCount,
    letterheadsCount,
    websitePagesCount,
    allConfigs,
    allRoles,
    history,
  ] = await Promise.all([
    prisma.user.count({
      where: {
        id: { not: currentAdminId },
        role: { not: "admin" },
      },
    }),
    prisma.session.count(),
    prisma.item.count(),
    prisma.pickupHub.count(),
    prisma.productCategory.count(),
    prisma.rentalRequest.count(),
    prisma.wishlistItem.count(),
    prisma.draftOrder.count(),
    prisma.ekycRecord.count(),
    prisma.identityDocType.count(),
    prisma.contactEnquiry.count(),
    prisma.letterheadPrint.count(),
    prisma.websitePage.count(),
    prisma.platformConfig.findMany({ select: { key: true } }),
    prisma.rbacRole.findMany({ select: { id: true, name: true } }),
    prisma.databaseBackupLog.findMany({
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        actionType: true,
        filename: true,
        sizeBytes: true,
        tablesIncluded: true,
        tablesCleared: true,
        summary: true,
        createdByEmail: true,
        createdByName: true,
        createdAt: true,
      },
    }),
  ]);

  const customConfigs = allConfigs.filter((c) => !KEPT_CONFIG_KEYS.has(c.key));
  const keptConfigs = allConfigs.filter((c) => KEPT_CONFIG_KEYS.has(c.key));
  const customRoles = allRoles.filter(
    (r) => !KEPT_ROLE_NAMES.has(r.name.trim().toLowerCase())
  );

  res.json({
    modules: [
      {
        key: "users",
        label: "Users, Lenders & Employees",
        description:
          "Removes all user, lender, and employee accounts while preserving administrator accounts.",
        tables: ["users"],
        count: nonAdminUsersCount,
        defaultSelected: true,
      },
      {
        key: "sessions",
        label: "Login Sessions",
        description: "Clears active device login/refresh sessions across all accounts.",
        tables: ["sessions"],
        count: sessionsCount,
        defaultSelected: true,
      },
      {
        key: "items",
        label: "Products & Hub Links",
        description: "Deletes all official & lender catalog listings and item-hub mappings.",
        tables: ["items", "item_pickup_hubs"],
        count: itemsCount,
        defaultSelected: true,
      },
      {
        key: "hubs",
        label: "RentZ Hubs & Locations",
        description: "Deletes all added pickup hubs and service area polygons/radii.",
        tables: ["pickup_hubs"],
        count: hubsCount,
        defaultSelected: true,
      },
      {
        key: "orders",
        label: "Rental Orders & Agreements",
        description: "Deletes all bookings, signed agreements, payments, and return records.",
        tables: ["rental_requests"],
        count: ordersCount,
        defaultSelected: true,
      },
      {
        key: "wishlists_drafts",
        label: "Wishlists & Draft Orders",
        description: "Clears saved wishlists and abandoned/pending draft bookings.",
        tables: ["wishlist_items", "draft_orders"],
        count: wishlistsCount + draftsCount,
        defaultSelected: true,
      },
      {
        key: "ekyc",
        label: "eKYC Submissions & History",
        description: "Deletes all submitted user & lender verification records and files metadata.",
        tables: ["ekyc_records"],
        count: ekycCount,
        defaultSelected: true,
      },
      {
        key: "identity_docs",
        label: "Identity Document Types",
        description: "Clears configured identity document rules (Aadhaar, PAN, etc.).",
        tables: ["identity_doc_types"],
        count: identityDocsCount,
        defaultSelected: true,
      },
      {
        key: "enquiries",
        label: "Contact Us Enquiries",
        description: "Deletes all submitted Contact Us support enquiries.",
        tables: ["contact_enquiries"],
        count: enquiriesCount,
        defaultSelected: true,
      },
      {
        key: "letterheads",
        label: "Printed Letterhead Archive",
        description: "Deletes archived official letterhead print records.",
        tables: ["letterhead_prints"],
        count: letterheadsCount,
        defaultSelected: true,
      },
      {
        key: "website_pages",
        label: "Website Pages (Reset to Empty Shells)",
        description:
          "Clears About Us, Privacy Policy & Terms content while keeping editable page cards active.",
        tables: ["website_pages"],
        count: websitePagesCount,
        defaultSelected: true,
      },
      {
        key: "custom_configs",
        label: "Templates, FAQs & eKYC Form Setup",
        description:
          "Deletes legal agreement template, FAQs, Contact Us page settings, verification criteria & custom eKYC forms. Preserves API keys, SMTP, SMS, Maps, Google OAuth, Razorpay & Fees.",
        tables: ["platform_configs"],
        count: customConfigs.length,
        defaultSelected: true,
      },
      {
        key: "custom_roles",
        label: "Custom RBAC Roles (+ Re-sync Permissions)",
        description:
          "Deletes custom staff/employee roles (keeps Admin, User, Lender) and syncs all default permissions.",
        tables: ["rbac_roles", "rbac_permissions"],
        count: customRoles.length,
        defaultSelected: true,
      },
      {
        key: "categories",
        label: "Product Categories",
        description:
          "Deletes catalog categories & subcategories (kept by default during clean testing resets).",
        tables: ["product_categories"],
        count: categoriesCount,
        defaultSelected: false,
      },
    ],
    preservedConfigs: keptConfigs.map((c) => c.key),
    history: history.map(serializeBackupLog),
  });
});

// POST /api/database/backup - Create a full .sql backup without deleting data
router.post("/backup", requireAuth, requireRole("admin"), async (req, res) => {
  const backup = await generateSqlBackup({ prefix: "rentz_backup_only" });

  const log = await prisma.databaseBackupLog.create({
    data: {
      actionType: "BACKUP_ONLY",
      filename: backup.filename,
      filePath: backup.filePath,
      sizeBytes: backup.sizeBytes,
      tablesIncluded: backup.tablesIncluded,
      tablesCleared: [],
      sqlContent: backup.sqlContent,
      summary: { rowCounts: backup.rowCounts },
      createdById: req.user!.id,
      createdByEmail: req.user!.email,
      createdByName: `${req.user!.firstName} ${req.user!.lastName}`.trim() || req.user!.email,
    },
  });

  res.status(201).json({ backup: serializeBackupLog(log) });
});

// POST /api/database/reset - Create .sql backup first, then reset selected tables & IDs
router.post("/reset", requireAuth, requireRole("admin"), async (req, res) => {
  const data = z
    .object({
      modules: z.array(z.enum(ALL_MODULE_KEYS)).min(1),
      confirmText: z.string(),
    })
    .parse(req.body);

  if (data.confirmText.trim().toUpperCase() !== "RESET") {
    throw new AppError('Please type "RESET" to confirm database reset.', 400);
  }

  const selected = new Set<ResetModuleKey>(data.modules);

  // Always create a complete .sql backup BEFORE modifying anything
  const backup = await generateSqlBackup({ prefix: "rentz_pre_reset" });

  const clearedTables = new Set<string>();
  const adminUser = await prisma.user.findUnique({ where: { id: req.user!.id } });
  const keepUserFilter = {
    id: { not: req.user!.id },
    role: { not: "admin" as const },
  };

  await prisma.$transaction(async (tx) => {
    if (selected.has("wishlists_drafts") || selected.has("users") || selected.has("items")) {
      if (selected.has("wishlists_drafts")) {
        await tx.draftOrder.deleteMany();
        await tx.wishlistItem.deleteMany();
        clearedTables.add("draft_orders");
        clearedTables.add("wishlist_items");
      } else {
        // Clean orphaned records linked to deleted users or items
        if (selected.has("items")) {
          await tx.draftOrder.deleteMany();
          await tx.wishlistItem.deleteMany();
          clearedTables.add("draft_orders");
          clearedTables.add("wishlist_items");
        } else if (selected.has("users")) {
          await tx.draftOrder.deleteMany({
            where: { user: keepUserFilter },
          });
          await tx.wishlistItem.deleteMany({
            where: { user: keepUserFilter },
          });
        }
      }
    }

    if (selected.has("orders") || selected.has("items")) {
      await tx.itemReview.deleteMany();
      await tx.payoutRequest.deleteMany();
      await tx.rentalRequest.deleteMany();
      clearedTables.add("item_reviews");
      clearedTables.add("payout_requests");
      clearedTables.add("rental_requests");
    } else if (selected.has("users")) {
      await tx.payoutRequest.deleteMany({
        where: { lender: keepUserFilter },
      });
      await tx.itemReview.deleteMany({
        where: {
          OR: [{ user: keepUserFilter }, { item: { owner: keepUserFilter } }],
        },
      });
      await tx.rentalRequest.deleteMany({
        where: {
          OR: [{ renter: keepUserFilter }, { item: { owner: keepUserFilter } }],
        },
      });
    }

    if (selected.has("items")) {
      await tx.itemPickupHub.deleteMany();
      await tx.item.deleteMany();
      clearedTables.add("item_pickup_hubs");
      clearedTables.add("items");
    } else if (selected.has("hubs")) {
      await tx.itemPickupHub.deleteMany();
      clearedTables.add("item_pickup_hubs");
    } else if (selected.has("users")) {
      await tx.itemPickupHub.deleteMany({
        where: { item: { owner: keepUserFilter } },
      });
      await tx.item.deleteMany({
        where: { owner: keepUserFilter },
      });
    }

    if (selected.has("hubs")) {
      await tx.pickupHub.deleteMany();
      clearedTables.add("pickup_hubs");
    }

    if (selected.has("categories")) {
      await tx.productCategory.deleteMany();
      clearedTables.add("product_categories");
    }

    if (selected.has("ekyc")) {
      await tx.ekycRecord.deleteMany();
      clearedTables.add("ekyc_records");
    } else if (selected.has("users")) {
      await tx.ekycRecord.deleteMany({ where: { user: keepUserFilter } });
    }

    if (selected.has("sessions")) {
      await tx.session.deleteMany();
      clearedTables.add("sessions");
    } else if (selected.has("users")) {
      await tx.session.deleteMany({ where: { user: keepUserFilter } });
    }

    if (selected.has("identity_docs")) {
      await tx.identityDocType.deleteMany();
      clearedTables.add("identity_doc_types");
    }

    if (selected.has("enquiries")) {
      await tx.contactEnquiry.deleteMany();
      clearedTables.add("contact_enquiries");
    }

    if (selected.has("letterheads")) {
      await tx.letterheadPrint.deleteMany();
      clearedTables.add("letterhead_prints");
    }

    if (selected.has("website_pages")) {
      const today = new Date().toISOString().split("T")[0];
      await tx.websitePage.deleteMany();
      for (const page of EMPTY_WEBSITE_PAGES) {
        await tx.websitePage.create({
          data: {
            ...page,
            lastUpdated: today,
          },
        });
      }
      clearedTables.add("website_pages");
    }

    if (selected.has("custom_configs")) {
      await tx.platformConfig.deleteMany({
        where: { key: { notIn: Array.from(KEPT_CONFIG_KEYS) } },
      });
      clearedTables.add("platform_configs (templates & custom configs)");
    }

    if (selected.has("users")) {
      await tx.user.deleteMany({ where: keepUserFilter });
      clearedTables.add("users (non-admin)");
    }

    if (selected.has("custom_roles")) {
      const allRoles = await tx.rbacRole.findMany();
      const customIds = allRoles
        .filter((r) => !KEPT_ROLE_NAMES.has(r.name.trim().toLowerCase()))
        .map((r) => r.id);

      if (customIds.length > 0) {
        await tx.user.updateMany({
          where: { rbacRoleId: { in: customIds } },
          data: { rbacRoleId: null },
        });
        await tx.rbacRole.deleteMany({ where: { id: { in: customIds } } });
      }
      clearedTables.add("rbac_roles (custom roles)");
    }

    if (adminUser) {
      await tx.user.update({
        where: { id: adminUser.id },
        data: { role: "admin", isActive: true, deletedAt: null, deletedBy: null },
      });
    }

    await resetAutoIncrementCounters(
      tx,
      Array.from(clearedTables).map((t) => t.split(" ")[0])
    );
  });

  if (selected.has("custom_roles")) {
    await ensureDefaultPermissions();
  }

  const log = await prisma.databaseBackupLog.create({
    data: {
      actionType: "RESET_AND_BACKUP",
      filename: backup.filename,
      filePath: backup.filePath,
      sizeBytes: backup.sizeBytes,
      tablesIncluded: backup.tablesIncluded,
      tablesCleared: Array.from(clearedTables),
      sqlContent: backup.sqlContent,
      summary: {
        modulesReset: Array.from(selected),
        preResetRowCounts: backup.rowCounts,
      },
      createdById: req.user!.id,
      createdByEmail: req.user!.email,
      createdByName: `${req.user!.firstName} ${req.user!.lastName}`.trim() || req.user!.email,
    },
  });

  res.json({
    success: true,
    backup: serializeBackupLog(log),
    clearedTables: Array.from(clearedTables),
  });
});

// GET /api/database/backups/:id/download - Download .sql backup file
router.get("/backups/:id/download", requireAuth, requireRole("admin"), async (req, res) => {
  const id = String(req.params.id);
  const record = await prisma.databaseBackupLog.findUnique({ where: { id } });
  if (!record) {
    throw new AppError("Backup record not found", 404);
  }

  const safeName = record.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  res.setHeader("Content-Type", "application/sql; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);

  if (record.filePath && fs.existsSync(record.filePath)) {
    fs.createReadStream(record.filePath).pipe(res);
    return;
  }

  res.send(record.sqlContent);
});

// DELETE /api/database/backups/:id - Delete a saved backup file & history row
router.delete("/backups/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const id = String(req.params.id);
  const record = await prisma.databaseBackupLog.findUnique({ where: { id } });
  if (!record) {
    throw new AppError("Backup record not found", 404);
  }

  if (record.filePath && fs.existsSync(record.filePath)) {
    try {
      fs.unlinkSync(record.filePath);
    } catch {
      // ignore disk cleanup errors
    }
  }

  await prisma.databaseBackupLog.delete({ where: { id } });
  res.json({ success: true });
});

export default router;
