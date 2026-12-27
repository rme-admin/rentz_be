import { Router } from "express";
import { prisma } from "../config/prisma";
import { requireAuth } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { hasAnyPerm } from "../utils/deletePolicy";
import { serializeItem, serializeRentalRequest, serializeUser } from "../utils/serializers";

const router = Router();

/**
 * GET /api/trash
 * Returns all soft-deleted records across every entity type, scoped strictly to
 * what the authenticated Admin or Employee role is allowed to restore or hard-delete.
 */
router.get("/", requireAuth, async (req, res) => {
  const user = req.user!;
  if (user.role !== "admin" && user.role !== "employee") {
    throw new AppError("Admin or authorized employee access required.", 403);
  }

  const canUsers = hasAnyPerm(user, ["users-restore", "users-hard-delete", "trash-view"]);
  const canItems = hasAnyPerm(user, ["items-restore", "items-hard-delete", "trash-view"]);
  const canHubs = hasAnyPerm(user, ["hubs-restore", "hubs-hard-delete", "trash-view"]);
  const canCategories = hasAnyPerm(user, ["categories-restore", "categories-hard-delete", "trash-view"]);
  const canOrders = hasAnyPerm(user, ["orders-restore", "orders-hard-delete", "trash-view"]);
  const canEnquiries = hasAnyPerm(user, ["enquiries-restore", "enquiries-hard-delete", "trash-view"]);
  const canDocs = hasAnyPerm(user, ["docs-restore", "docs-hard-delete", "trash-view"]);
  const canLetterheads = hasAnyPerm(user, ["letterhead-restore", "letterhead-hard-delete", "trash-view"]);
  const canPermissions = hasAnyPerm(user, [
    "access-permissions-restore",
    "access-permissions-hard-delete",
    "trash-view",
  ]);

  const [
    usersRows,
    itemsRows,
    hubsRows,
    categoriesRows,
    ordersRows,
    enquiriesRows,
    docsRows,
    letterheadRows,
    permissionsRows,
  ] = await Promise.all([
    canUsers
      ? prisma.user.findMany({
          where: { deletedAt: { not: null } },
          include: { rbacRole: true },
          orderBy: { deletedAt: "desc" },
        })
      : [],
    canItems
      ? prisma.item.findMany({
          where: { deletedAt: { not: null } },
          include: { owner: true, pickupHubs: { include: { hub: true } } },
          orderBy: { deletedAt: "desc" },
        })
      : [],
    canHubs
      ? prisma.pickupHub.findMany({
          where: { deletedAt: { not: null } },
          orderBy: { deletedAt: "desc" },
        })
      : [],
    canCategories
      ? prisma.productCategory.findMany({
          where: { deletedAt: { not: null } },
          orderBy: { deletedAt: "desc" },
        })
      : [],
    canOrders
      ? prisma.rentalRequest.findMany({
          where: { deletedAt: { not: null } },
          include: { renter: true },
          orderBy: { deletedAt: "desc" },
        })
      : [],
    canEnquiries
      ? prisma.contactEnquiry.findMany({
          where: { deletedAt: { not: null } },
          orderBy: { deletedAt: "desc" },
        })
      : [],
    canDocs
      ? prisma.identityDocType.findMany({
          where: { deletedAt: { not: null } },
        })
      : [],
    canLetterheads
      ? prisma.letterheadPrint.findMany({
          where: { deletedAt: { not: null } },
          orderBy: { deletedAt: "desc" },
        })
      : [],
    canPermissions
      ? prisma.rbacPermission.findMany({
          where: { deletedAt: { not: null } },
          orderBy: { deletedAt: "desc" },
        })
      : [],
  ]);

  res.json({
    users: usersRows.map((u) => serializeUser(u)),
    items: itemsRows.map((it) => ({
      ...serializeItem(it),
      deletedAt: it.deletedAt?.toISOString() ?? null,
      deletedBy: it.deletedBy ?? null,
    })),
    hubs: hubsRows,
    categories: categoriesRows,
    orders: ordersRows.map((o) => ({
      ...serializeRentalRequest(o),
      deletedAt: o.deletedAt?.toISOString() ?? null,
      deletedBy: o.deletedBy ?? null,
    })),
    enquiries: enquiriesRows.map((e) => ({
      ...e,
      createdAt: e.createdAt.toISOString(),
      deletedAt: e.deletedAt?.toISOString() ?? null,
    })),
    identityDocs: docsRows,
    letterheadPrints: letterheadRows,
    permissions: permissionsRows.map((p) => ({
      ...p,
      createdAt: p.createdAt.toISOString(),
      deletedAt: p.deletedAt?.toISOString() ?? null,
    })),
  });
});

export default router;
