import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireRole, requireAdminOrPerm, hydrateUserRolePermissions, hasUserPortalPerm } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import {
  getEkycMaskRulesFromDb,
  serializeUser,
  serializeUserWithOptions,
  ViewerRoleType,
} from "../utils/serializers";
import { SubmittedDocSummary, validateAgainstEkycSetup } from "../utils/ekycValidation";
import { sendRegistrationAndSetPasswordNotice } from "../services/onboarding.service";

const router = Router();

const createUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(4).optional(),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  phone: z.string().min(5),
  address: z.string().optional().default(""),
  status: z.enum(["Student", "Employed", "Self-Employed", "Other"]).default("Employed"),
  gender: z.enum(["Male", "Female", "Other"]).default("Other"),
  role: z.enum(["renter", "owner", "admin"]).default("renter"),
  lenderType: z.enum(["official_hub", "external"]).optional(),
  isVerified: z.boolean().optional(),
});

function canViewOrHardDelete(reqUser: { role: string; rbacRole?: { permissions?: unknown } | null }): boolean {
  if (reqUser.role === "admin") return true;
  const perms = Array.isArray(reqUser.rbacRole?.permissions)
    ? (reqUser.rbacRole!.permissions as string[])
    : [];
  return perms.includes("*") || perms.includes("users-hard-delete") || perms.includes("users-restore");
}

router.get(
  "/",
  requireAuth,
  requireAdminOrPerm("users-list", "providers-list", "requests-ekyc", "requests-provider", "users-hard-delete", "users-restore"),
  async (req, res) => {
    const canSeeDeleted = canViewOrHardDelete(req.user!);
    const users = await prisma.user.findMany({
      where: canSeeDeleted ? undefined : { deletedAt: null },
      include: { rbacRole: true },
      orderBy: { createdAt: "desc" },
    });
    const viewerRole: ViewerRoleType = req.user!.role === "admin" ? "admin" : "employee";
    if (viewerRole === "admin") {
      res.json({ users: users.map(serializeUser) });
      return;
    }
    const maskRules = await getEkycMaskRulesFromDb();
    res.json({
      users: users.map((u) =>
        serializeUserWithOptions(u, { viewerRole, maskRules })
      ),
    });
  }
);

router.get("/:id", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  if (req.user!.id !== id && req.user!.role !== "admin" && req.user!.role !== "employee") {
    throw new AppError("Not authorized", 403);
  }
  const user = await prisma.user.findUnique({ where: { id }, include: { rbacRole: true } });
  if (!user || (user.deletedAt && !canViewOrHardDelete(req.user!))) {
    throw new AppError("User not found", 404);
  }
  const viewerRole: ViewerRoleType =
    req.user!.role === "admin" ? "admin" : req.user!.role === "employee" ? "employee" : "user";
  const maskRules = viewerRole === "admin" ? undefined : await getEkycMaskRulesFromDb();
  res.json({ user: serializeUserWithOptions(user, { viewerRole, maskRules }) });
});

router.post("/", requireAuth, requireAdminOrPerm("users-add", "providers-add"), async (req, res) => {
  const data = createUserSchema.parse(req.body);
  if (data.role === "admin" && req.user!.role !== "admin") {
    throw new AppError("Only administrators can create administrator accounts.", 403);
  }
  const passwordHash = await bcrypt.hash(data.password || "password123", 10);

  const isProvider = data.role === "owner" || data.isVerified !== undefined;
  const targetRoleName = data.role === "owner" ? "Lender" : data.role === "renter" ? "User" : null;
  const defaultRoleRow = targetRoleName
    ? await prisma.rbacRole.findFirst({ where: { name: targetRoleName }, select: { id: true } })
    : null;

  const user = await prisma.user.create({
    data: {
      id: isProvider ? `user-provider-${Date.now()}` : `user-${Date.now()}`,
      email: data.email.toLowerCase().trim(),
      passwordHash,
      firstName: data.firstName,
      lastName: data.lastName,
      phone: data.phone,
      address: data.address,
      status: data.status,
      gender: data.gender,
      role: data.role,
      rbacRoleId: defaultRoleRow?.id ?? null,
      lenderType: data.lenderType || "external",
      isEmailVerified: true,
      isActive: true,
      ownerKycStatus: isProvider
        ? data.isVerified
          ? "APPROVED"
          : "PENDING"
        : "NOT_APPLIED",
      kycDocuments: [],
    },
    include: { rbacRole: true },
  });

  sendRegistrationAndSetPasswordNotice({
    userId: user.id,
    email: user.email,
    phone: user.phone,
    firstName: user.firstName,
    originHeader: req.headers.origin,
  }).catch(() => {});

  res.status(201).json({ user: serializeUser(user) });
});

router.put("/:id", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  if (req.user!.id !== id && req.user!.role !== "admin") {
    throw new AppError("Not authorized", 403);
  }

  const data = createUserSchema
    .partial()
    .extend({
      serviceLocation: z.string().nullable().optional(),
      serviceLat: z.number().nullable().optional(),
      serviceLng: z.number().nullable().optional(),
      serviceRadiusKm: z.number().min(1).max(500).nullable().optional(),
      linkedHubId: z.string().nullable().optional(),
    })
    .parse(req.body);
  const canUpdateEmail =
    req.user!.role === "admin" || req.user!.email.endsWith("@phone.rentz.local");
  const updated = await prisma.user.update({
    where: { id },
    data: {
      ...(canUpdateEmail && data.email !== undefined && {
        email: data.email.toLowerCase().trim(),
        isEmailVerified: true,
      }),
      ...(data.firstName !== undefined && { firstName: data.firstName }),
      ...(data.lastName !== undefined && { lastName: data.lastName }),
      ...(data.phone !== undefined && { phone: data.phone }),
      ...(data.address !== undefined && { address: data.address }),
      ...(data.status !== undefined && { status: data.status }),
      ...(data.gender !== undefined && { gender: data.gender }),
      ...(data.serviceLocation !== undefined && { serviceLocation: data.serviceLocation }),
      ...(data.serviceLat !== undefined && { serviceLat: data.serviceLat }),
      ...(data.serviceLng !== undefined && { serviceLng: data.serviceLng }),
      ...(data.serviceRadiusKm !== undefined && { serviceRadiusKm: data.serviceRadiusKm }),
      ...(data.linkedHubId !== undefined && { linkedHubId: data.linkedHubId }),
      ...(req.user!.role === "admin" && data.lenderType !== undefined && { lenderType: data.lenderType }),
      ...(req.user!.role === "admin" && data.role !== undefined && { role: data.role }),
    },
    include: { rbacRole: true },
  });

  const viewerRole: ViewerRoleType =
    req.user!.role === "admin" ? "admin" : req.user!.role === "employee" ? "employee" : "user";
  const maskRules = viewerRole === "admin" ? undefined : await getEkycMaskRulesFromDb();
  res.json({ user: serializeUserWithOptions(updated, { viewerRole, maskRules }) });
});

router.delete("/:id", requireAuth, requireAdminOrPerm("users-delete", "users-hard-delete"), async (req, res) => {
  const id = String(req.params.id);
  if (id === req.user!.id) {
    throw new AppError("You cannot delete your own account.", 400);
  }
  const isHard = req.query.hard === "true";
  const target = await prisma.user.findUnique({ where: { id } });
  if (!target) {
    throw new AppError("User not found", 404);
  }

  if (isHard) {
    const perms = Array.isArray((req.user as { rbacRole?: { permissions?: unknown } | null }).rbacRole?.permissions)
      ? ((req.user as { rbacRole?: { permissions?: unknown } | null }).rbacRole!.permissions as string[])
      : [];
    const allowedHard =
      req.user!.role === "admin" || perms.includes("*") || perms.includes("users-hard-delete");
    if (!allowedHard) {
      throw new AppError("Only Admin or authorized staff can perform permanent hard deletion.", 403);
    }
    await prisma.user.delete({ where: { id } });
    res.json({ success: true, mode: "hard" });
    return;
  }

  const [, updated] = await prisma.$transaction([
    prisma.session.updateMany({
      where: { userId: id, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
    prisma.user.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        deletedBy: req.user!.id,
        isActive: false,
      },
      include: { rbacRole: true },
    }),
  ]);
  res.json({ success: true, mode: "soft", user: serializeUser(updated) });
});

router.post("/:id/restore", requireAuth, requireAdminOrPerm("users-restore", "users-hard-delete"), async (req, res) => {
  const id = String(req.params.id);
  const updated = await prisma.user.update({
    where: { id },
    data: {
      deletedAt: null,
      deletedBy: null,
      isActive: true,
    },
    include: { rbacRole: true },
  });
  res.json({ user: serializeUser(updated) });
});

router.patch("/:id/toggle-active", requireAuth, requireAdminOrPerm("users-status", "providers-status"), async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.user.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError("User not found", 404);
  }
  const updated = await prisma.user.update({
    where: { id },
    data: { isActive: !existing.isActive },
  });
  if (!updated.isActive) {
    await prisma.session.updateMany({
      where: { userId: id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  res.json({ user: serializeUser(updated) });
});

router.patch("/:id/password", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  if (req.user!.id !== id && req.user!.role !== "admin") {
    throw new AppError("Not authorized", 403);
  }
  const { newPassword } = z.object({ newPassword: z.string().min(6) }).parse(req.body);
  const passwordHash = await bcrypt.hash(newPassword, 10);
  await prisma.user.update({ where: { id }, data: { passwordHash } });
  await prisma.session.updateMany({
    where: {
      userId: id,
      revokedAt: null,
      ...(req.sessionId && req.user!.id === id ? { id: { not: req.sessionId } } : {}),
    },
    data: { revokedAt: new Date() },
  });
  res.json({ success: true });
});

router.post("/:id/request-rekyc", requireAuth, requireAdminOrPerm("users-status"), async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.user.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError("User not found", 404);
  }
  const now = new Date();
  const [, updated] = await prisma.$transaction([
    prisma.ekycRecord.updateMany({
      where: { userId: id, isActive: true },
      data: {
        status: "REVOKED",
        isActive: false,
        archivedAt: now,
      },
    }),
    prisma.user.update({
      where: { id },
      data: {
        ekycData: {
          status: "NOT_STARTED",
          digilockerVerified: false,
          panVerified: false,
          forceReverify: true,
          reverifyRequestedAt: now.toISOString(),
        },
      },
      include: { rbacRole: true },
    }),
  ]);
  res.json({ user: serializeUser(updated) });
});

router.post("/:id/request-deletion", requireAuth, async (req, res) => {
  const id = String(req.params.id);
  if (req.user!.id !== id && req.user!.role !== "admin") {
    throw new AppError("Not authorized", 403);
  }
  const blockingRental = await prisma.rentalRequest.findFirst({
    where: {
      renterId: id,
      status: {
        in: [
          "PENDING_ADMIN_KYC",
          "ADMIN_KYC_NEED_INFO",
          "PENDING_APPROVAL",
          "APPROVED_AWAITING_PAYMENT",
          "ACTIVE",
          "OVERDUE",
          "RETURN_REQUESTED",
        ],
      },
    },
  });
  if (blockingRental) {
    throw new AppError(
      `Cannot delete account while rental ${blockingRental.id} is ${blockingRental.status}. Please complete or settle all rentals first.`,
      400
    );
  }

  await prisma.$transaction([
    prisma.session.updateMany({
      where: { userId: id, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
    prisma.user.update({
      where: { id },
      data: { isActive: false },
    }),
  ]);

  res.json({
    ok: true,
    message: "Your account deletion request has been processed and your sessions have been signed out.",
  });
});

router.post("/kyc/submit", requireAuth, async (req, res) => {
  if (req.user!.role !== "admin") {
    const lenderRole = await prisma.rbacRole.findFirst({
      where: { name: "Lender" },
      select: { permissions: true },
    });
    const lenderPerms = Array.isArray(lenderRole?.permissions)
      ? (lenderRole!.permissions as string[])
      : [];
    const allowedByUserRole = hasUserPortalPerm(req.user!, "lender-portal-kyc");
    const allowedByLenderRole =
      lenderPerms.includes("*") || lenderPerms.includes("lender-portal-kyc");
    if (!allowedByUserRole && !(req.user!.role === "renter" && allowedByLenderRole)) {
      throw new AppError(
        "Lender KYC verification is currently restricted for your role by the administrator.",
        403
      );
    }
  }
  const { documents, customSubmissions } = z
    .object({
      documents: z.array(
        z.object({
          idType: z.string(),
          idNumber: z.string(),
          documentUrl: z.string(),
          submittedAt: z.string().optional(),
          fields: z.record(z.string(), z.string()).optional(),
        })
      ),
      customSubmissions: z.record(z.string(), z.unknown()).optional(),
    })
    .parse(req.body);

  const isAutomaticMode =
    (customSubmissions as { mode?: string } | undefined)?.mode === "automatic";
  if (!isAutomaticMode) {
    const submittedDocs: SubmittedDocSummary[] = Array.isArray(
      (customSubmissions as { documents?: unknown } | undefined)?.documents
    )
      ? ((customSubmissions as { documents: SubmittedDocSummary[] }).documents)
      : documents.map((d) => ({
          name: d.idType,
          docUrl: d.documentUrl,
          fields: d.fields,
        }));
    await validateAgainstEkycSetup("ekyc_setup_lender", submittedDocs);
  }

  const stampedDocs = documents.map((d) => ({
    ...d,
    submittedAt: d.submittedAt || new Date().toISOString(),
  }));

  const existingUser = await prisma.user.findUnique({ where: { id: req.user!.id } });
  const existingEkyc = (existingUser?.ekycData as Record<string, unknown> | null) || {};

  const [, updated] = await prisma.$transaction([
    prisma.item.updateMany({
      where: {
        ownerId: req.user!.id,
        status: { in: ["active", "pending_approval"] },
      },
      data: { status: "inactive" },
    }),
    prisma.user.update({
      where: { id: req.user!.id },
      data: {
        ownerKycStatus: "PENDING",
        kycDocuments: stampedDocs,
        ekycData: {
          ...existingEkyc,
          ...(customSubmissions ? { lenderKycSubmissions: customSubmissions } : {}),
          lenderKycSubmittedAt: new Date().toISOString(),
        } as import("../../generated/prisma/client").Prisma.InputJsonValue,
      },
      include: { rbacRole: true },
    }),
  ]);

  res.json({ user: serializeUser(updated) });
});

router.patch("/:id/kyc/review", requireAuth, requireAdminOrPerm("requests-provider-action"), async (req, res) => {
  const id = String(req.params.id);
  const { status, reason, videoCallLink, criteriaChecks } = z
    .object({
      status: z.enum(["APPROVED", "REJECTED"]),
      reason: z.string().optional(),
      videoCallLink: z.string().optional(),
      criteriaChecks: z.array(z.record(z.string(), z.unknown())).optional(),
    })
    .parse(req.body);

  const existing = await prisma.user.findUnique({ where: { id } });
  if (!existing) {
    throw new AppError("User not found", 404);
  }

  const reviewerUser = req.user as typeof req.user & { rbacRole?: { name?: string } | null };
  const reviewedByName =
    `${req.user!.firstName} ${req.user!.lastName}`.trim() || req.user!.email;
  const reviewedByRole = reviewerUser.rbacRole?.name
    ? `${req.user!.role} (${reviewerUser.rbacRole.name})`
    : req.user!.role;

  const existingEkyc = (existing.ekycData as Record<string, unknown> | null) || {};
  const prevOwnerHistory = Array.isArray(existingEkyc.ownerKycReviewHistory)
    ? (existingEkyc.ownerKycReviewHistory as Record<string, unknown>[])
    : [];
  const nextOwnerHistory = [
    ...prevOwnerHistory,
    {
      round: prevOwnerHistory.length + 1,
      status,
      reason: reason || undefined,
      videoCallLink: videoCallLink || undefined,
      criteriaChecks: criteriaChecks || undefined,
      reviewedById: req.user!.id,
      reviewedByName,
      reviewedByEmail: req.user!.email,
      reviewedByRole,
      reviewedAt: new Date().toISOString(),
    },
  ];

  const updated = await prisma.$transaction(async (tx) => {
    if (status === "REJECTED") {
      await tx.item.updateMany({
        where: {
          ownerId: id,
          status: { in: ["active", "pending_approval"] },
        },
        data: { status: "inactive" },
      });
    }
    return tx.user.update({
      where: { id },
      data: {
        ownerKycStatus: status,
        role: status === "APPROVED" ? "owner" : existing.role,
        ekycData: {
          ...existingEkyc,
          ownerKycReviewHistory: nextOwnerHistory,
          ...(videoCallLink ? { lenderVideoCallLink: videoCallLink } : {}),
        } as import("../../generated/prisma/client").Prisma.InputJsonValue,
      },
      include: { rbacRole: true },
    });
  });

  res.json({ user: serializeUser(updated) });
});

router.get("/me/addresses", requireAuth, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { savedAddresses: true },
  });
  res.json({
    savedAddresses: Array.isArray(user?.savedAddresses) ? user!.savedAddresses : [],
  });
});

router.put("/me/addresses", requireAuth, async (req, res) => {
  const { savedAddresses } = z
    .object({
      savedAddresses: z.array(
        z.object({
          id: z.string().min(1),
          label: z.string().min(1),
          address: z.string().min(1),
          landmark: z.string().optional().default(""),
          lat: z.number(),
          lng: z.number(),
        })
      ),
    })
    .parse(req.body);

  const updated = await prisma.user.update({
    where: { id: req.user!.id },
    data: { savedAddresses },
    include: { rbacRole: true },
  });
  const viewerRole: ViewerRoleType =
    req.user!.role === "admin" ? "admin" : req.user!.role === "employee" ? "employee" : "user";
  const maskRules = viewerRole === "admin" ? undefined : await getEkycMaskRulesFromDb();
  res.json({ user: serializeUserWithOptions(updated, { viewerRole, maskRules }), savedAddresses });
});

export default router;
