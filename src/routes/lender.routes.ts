import { Router } from "express";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { prisma } from "../config/prisma";
import {
  requireAuth,
  requireAdminOrPerm,
  requirePortalPerm,
  hydrateUserRolePermissions,
  createDeviceSession,
} from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import {
  getEkycMaskRulesFromDb,
  serializeItem,
  serializeRentalRequest,
  serializeUser,
  serializeUserForClient,
} from "../utils/serializers";

const router = Router();

// POST /api/lender/auth/register — Independent lender registration
router.post("/auth/register", async (req, res) => {
  const data = z
    .object({
      firstName: z.string().min(1),
      lastName: z.string().optional().default(""),
      email: z.string().email(),
      phone: z.string().min(6),
      password: z.string().min(6),
      address: z.string().optional().default(""),
      termsAccepted: z.boolean().refine((v) => v === true, {
        message: "Please accept the Terms & Conditions to register.",
      }),
    })
    .parse(req.body);

  const email = data.email.toLowerCase().trim();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new AppError(
      "An account with this email is already registered. Please sign in to the Partner Portal to complete onboarding.",
      409
    );
  }

  const passwordHash = await bcrypt.hash(data.password, 10);
  const user = await prisma.user.create({
    data: {
      id: `lender-${Date.now()}`,
      email,
      passwordHash,
      firstName: data.firstName.trim(),
      lastName: data.lastName.trim(),
      phone: data.phone.trim(),
      address: data.address.trim(),
      role: "renter", // Promoted to "owner" only after Lender eKYC approval
      ownerKycStatus: "NOT_APPLIED",
      lenderType: "external",
      isEmailVerified: true,
      isActive: true,
      termsAccepted: true,
      termsAcceptedAt: new Date(),
      kycDocuments: [],
    },
    include: { rbacRole: true },
  });

  await hydrateUserRolePermissions(user);
  const tokens = await createDeviceSession(user, req, "Lender Partner Portal");
  res.status(201).json({
    lender: serializeUserForClient(user),
    token: tokens.accessToken,
    ...tokens,
  });
});

// POST /api/lender/auth/login — Independent lender portal login
router.post("/auth/login", async (req, res) => {
  const { email, password } = z
    .object({
      email: z.string().email(),
      password: z.string().min(1),
    })
    .parse(req.body);

  const user = await prisma.user.findUnique({
    where: { email: email.toLowerCase().trim() },
    include: { rbacRole: true },
  });
  if (!user) {
    throw new AppError("No partner account found with this email address.", 401);
  }
  if (!user.passwordHash) {
    throw new AppError("This account uses OTP or Google Sign-In. Please set a password first.", 401);
  }
  if (!user.isActive || user.deletedAt) {
    throw new AppError("Your account is deactivated. Please contact support.", 403);
  }
  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) {
    throw new AppError("Incorrect password. Please try again.", 401);
  }

  await hydrateUserRolePermissions(user);
  const tokens = await createDeviceSession(user, req, "Lender Partner Portal");
  res.json({
    lender: serializeUserForClient(user),
    token: tokens.accessToken,
    ...tokens,
  });
});

// GET /api/lender/auth/me
router.get("/auth/me", requireAuth, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    include: { rbacRole: true },
  });
  if (!user) throw new AppError("Account not found.", 404);
  await hydrateUserRolePermissions(user);
  const maskRules = await getEkycMaskRulesFromDb();
  res.json({ lender: serializeUserForClient(user, maskRules) });
});

// GET /api/lender/items — Strictly scoped to the authenticated lender ONLY
router.get("/items", requireAuth, requirePortalPerm("lender-portal-dashboard"), async (req, res) => {
  const items = await prisma.item.findMany({
    where: { ownerId: req.user!.id },
    include: {
      owner: true,
      pickupHubs: { include: { hub: true } },
    },
    orderBy: { createdAt: "desc" },
  });
  res.json({ items: items.map(serializeItem) });
});

// GET /api/lender/rentals — Strictly scoped to rentals for this lender's items ONLY
router.get("/rentals", requireAuth, requirePortalPerm("lender-portal-dashboard"), async (req, res) => {
  const requests = await prisma.rentalRequest.findMany({
    where: { item: { ownerId: req.user!.id } },
    include: { renter: true },
    orderBy: { createdAt: "desc" },
  });
  const maskRules = await getEkycMaskRulesFromDb();
  res.json({
    requests: requests.map((r) =>
      serializeRentalRequest(r, { maskSensitive: true, viewerRole: "user", maskRules })
    ),
  });
});

// PUT /api/lender/:id/zones — Admin assigns allowed hubs/zones to a lender
router.put(
  "/:id/zones",
  requireAuth,
  requireAdminOrPerm("providers-list", "requests-provider"),
  async (req, res) => {
    const id = String(req.params.id);
    const { assignedHubIds } = z
      .object({
        assignedHubIds: z.array(z.string()),
      })
      .parse(req.body);

    const updated = await prisma.user.update({
      where: { id },
      data: { assignedHubIds },
      include: { rbacRole: true },
    });
    res.json({ user: serializeUser(updated) });
  }
);

// GET /api/lender/policy — Whether new lender items require admin approval
router.get("/policy", async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({ where: { key: "lender_policy_config" } });
  const val = (row?.value as { requireLenderListingApproval?: boolean } | undefined) || {};
  res.json({
    requireLenderListingApproval: val.requireLenderListingApproval !== false,
  });
});

// PUT /api/lender/policy — Admin toggles approval requirement for lender listings
router.put(
  "/policy",
  requireAuth,
  requireAdminOrPerm("requests-listing", "requests-listing-action"),
  async (req, res) => {
    const { requireLenderListingApproval } = z
      .object({
        requireLenderListingApproval: z.boolean(),
      })
      .parse(req.body);

    await prisma.platformConfig.upsert({
      where: { key: "lender_policy_config" },
      update: { value: { requireLenderListingApproval } },
      create: { key: "lender_policy_config", value: { requireLenderListingApproval } },
    });
    res.json({ requireLenderListingApproval });
  }
);

export default router;
