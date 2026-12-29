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
import {
  computeFinancialReports,
  normalizePayoutConfig,
  PayoutMethodEntry,
} from "./reports.routes";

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

// GET /api/lender/wallet — Lender earnings, yet-to-credit, available wallet balance, payout methods, ledger & growth series
router.get("/wallet", requireAuth, requirePortalPerm("lender-portal-dashboard"), async (req, res) => {
  const from = typeof req.query.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : undefined;
  const to = typeof req.query.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : undefined;
  const rawGroup = typeof req.query.groupBy === "string" ? req.query.groupBy : "monthly";
  const groupBy = rawGroup === "daily" || rawGroup === "weekly" || rawGroup === "monthly" ? rawGroup : "monthly";

  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { id: true, payoutConfig: true },
  });
  const norm = normalizePayoutConfig(user?.payoutConfig);
  const primaryMethod =
    norm.methods.find((m) => m.id === norm.primaryId) || norm.methods[0] || null;
  const report = await computeFinancialReports(req.user!.id, { from, to, groupBy });
  const myBalance = report.lenderBalances.find((l) => l.lenderId === req.user!.id) || {
    lenderId: req.user!.id,
    completedOrders: 0,
    activeOrders: 0,
    yetToCredit: 0,
    totalEarned: 0,
    totalWithdrawn: 0,
    pendingWithdrawal: 0,
    availableBalance: 0,
  };

  res.json({
    commissionPercent: report.commissionPercent,
    groupBy: report.groupBy,
    from: report.from,
    to: report.to,
    growthSeries: report.growthSeries,
    yetToCredit: myBalance.yetToCredit,
    availableBalance: myBalance.availableBalance,
    totalEarned: myBalance.totalEarned,
    totalWithdrawn: myBalance.totalWithdrawn,
    pendingWithdrawal: myBalance.pendingWithdrawal,
    completedOrders: myBalance.completedOrders,
    activeOrders: myBalance.activeOrders,
    payoutMethod: primaryMethod,
    payoutMethods: norm.methods,
    primaryPayoutMethodId: norm.primaryId,
    payoutRequests: report.payoutRequests,
    orders: report.orderReports,
  });
});

const upiMethodSchema = z.object({
  mode: z.literal("UPI"),
  upiId: z.string().trim().min(4).refine((v) => v.includes("@"), "Enter a valid UPI ID (e.g. name@okaxis)"),
  linkedPhone: z.string().trim().min(10, "Enter linked mobile number (at least 10 digits)"),
  setPrimary: z.boolean().optional(),
});

const bankMethodSchema = z
  .object({
    mode: z.literal("BANK"),
    beneficiaryName: z.string().trim().min(2, "Beneficiary name is required"),
    accountNumber: z.string().trim().min(6, "Account number is too short"),
    confirmAccountNumber: z.string().trim().min(6),
    ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Enter a valid 11-character IFSC code"),
    branchName: z.string().trim().min(2, "Branch name is required"),
    setPrimary: z.boolean().optional(),
  })
  .refine((d) => d.accountNumber === d.confirmAccountNumber, {
    message: "Account number and Confirm Account number do not match",
    path: ["confirmAccountNumber"],
  });

// POST /api/lender/payout-methods — Add a new UPI or Bank Account payout method (set primary if first or requested)
router.post("/payout-methods", requireAuth, requirePortalPerm("lender-portal-dashboard"), async (req, res) => {
  const parsed = z.union([upiMethodSchema, bankMethodSchema]).parse(req.body);
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { id: true, payoutConfig: true },
  });
  const norm = normalizePayoutConfig(user?.payoutConfig);
  const newId = `pm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const newEntry: PayoutMethodEntry =
    parsed.mode === "UPI"
      ? {
          id: newId,
          mode: "UPI",
          upiId: parsed.upiId,
          linkedPhone: parsed.linkedPhone,
          createdAt: new Date().toISOString(),
        }
      : {
          id: newId,
          mode: "BANK",
          beneficiaryName: parsed.beneficiaryName,
          accountNumber: parsed.accountNumber,
          ifsc: parsed.ifsc,
          branchName: parsed.branchName,
          createdAt: new Date().toISOString(),
        };

  const nextMethods = [...norm.methods, newEntry];
  const nextPrimaryId =
    parsed.setPrimary || !norm.primaryId || norm.methods.length === 0
      ? newId
      : norm.primaryId;

  const updatedConfig = { methods: nextMethods, primaryId: nextPrimaryId };
  await prisma.user.update({
    where: { id: req.user!.id },
    data: { payoutConfig: updatedConfig as object },
  });

  res.status(201).json({
    payoutMethods: nextMethods,
    primaryPayoutMethodId: nextPrimaryId,
    payoutMethod: nextMethods.find((m) => m.id === nextPrimaryId) || newEntry,
  });
});

// PATCH /api/lender/payout-methods/:id/primary — Set one saved payout method as primary
router.patch("/payout-methods/:id/primary", requireAuth, requirePortalPerm("lender-portal-dashboard"), async (req, res) => {
  const methodId = String(req.params.id);
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { id: true, payoutConfig: true },
  });
  const norm = normalizePayoutConfig(user?.payoutConfig);
  if (!norm.methods.some((m) => m.id === methodId)) {
    throw new AppError("Payout method not found", 404);
  }
  const updatedConfig = { methods: norm.methods, primaryId: methodId };
  await prisma.user.update({
    where: { id: req.user!.id },
    data: { payoutConfig: updatedConfig as object },
  });
  res.json({
    payoutMethods: norm.methods,
    primaryPayoutMethodId: methodId,
  });
});

// DELETE /api/lender/payout-methods/:id — Remove a saved payout method
router.delete("/payout-methods/:id", requireAuth, requirePortalPerm("lender-portal-dashboard"), async (req, res) => {
  const methodId = String(req.params.id);
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { id: true, payoutConfig: true },
  });
  const norm = normalizePayoutConfig(user?.payoutConfig);
  const nextMethods = norm.methods.filter((m) => m.id !== methodId);
  if (nextMethods.length === norm.methods.length) {
    throw new AppError("Payout method not found", 404);
  }
  const nextPrimaryId =
    norm.primaryId === methodId ? nextMethods[0]?.id || null : norm.primaryId;
  const updatedConfig = { methods: nextMethods, primaryId: nextPrimaryId };
  await prisma.user.update({
    where: { id: req.user!.id },
    data: { payoutConfig: updatedConfig as object },
  });
  res.json({
    payoutMethods: nextMethods,
    primaryPayoutMethodId: nextPrimaryId,
  });
});

// PUT /api/lender/payout-method — Backward-compatible add/update primary method
router.put("/payout-method", requireAuth, requirePortalPerm("lender-portal-dashboard"), async (req, res) => {
  const parsed = z.union([upiMethodSchema, bankMethodSchema]).parse(req.body);
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { id: true, payoutConfig: true },
  });
  const norm = normalizePayoutConfig(user?.payoutConfig);
  const newId = `pm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const entry: PayoutMethodEntry =
    parsed.mode === "UPI"
      ? {
          id: newId,
          mode: "UPI",
          upiId: parsed.upiId,
          linkedPhone: parsed.linkedPhone,
          createdAt: new Date().toISOString(),
        }
      : {
          id: newId,
          mode: "BANK",
          beneficiaryName: parsed.beneficiaryName,
          accountNumber: parsed.accountNumber,
          ifsc: parsed.ifsc,
          branchName: parsed.branchName,
          createdAt: new Date().toISOString(),
        };

  const nextMethods = [...norm.methods, entry];
  const updatedConfig = { methods: nextMethods, primaryId: newId };

  await prisma.user.update({
    where: { id: req.user!.id },
    data: { payoutConfig: updatedConfig as object },
  });

  res.json({ payoutMethod: entry, payoutMethods: nextMethods, primaryPayoutMethodId: newId });
});

// POST /api/lender/payout-requests — Request withdrawal using Primary (or specified) payout method
router.post("/payout-requests", requireAuth, requirePortalPerm("lender-portal-dashboard"), async (req, res) => {
  const { amount, methodId } = z
    .object({
      amount: z.number().positive("Withdrawal amount must be greater than ₹0"),
      methodId: z.string().optional(),
    })
    .parse(req.body);

  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { id: true, payoutConfig: true },
  });
  const norm = normalizePayoutConfig(user?.payoutConfig);
  const targetMethod =
    (methodId ? norm.methods.find((m) => m.id === methodId) : null) ||
    norm.methods.find((m) => m.id === norm.primaryId) ||
    norm.methods[0];

  if (!targetMethod) {
    throw new AppError("Please add and select a Primary UPI or Bank Account payout method before requesting withdrawal.", 400);
  }

  const report = await computeFinancialReports(req.user!.id);
  const myBalance = report.lenderBalances.find((l) => l.lenderId === req.user!.id);
  const available = myBalance?.availableBalance ?? 0;

  if (amount > available) {
    throw new AppError(
      `Requested amount ₹${amount} exceeds available wallet balance ₹${available}.`,
      400
    );
  }

  const created = await prisma.payoutRequest.create({
    data: {
      lenderId: req.user!.id,
      amount,
      method: targetMethod.mode,
      payoutDetails: targetMethod as unknown as object,
      status: "REQUESTED",
    },
  });

  res.status(201).json({ payoutRequest: created });
});

export default router;
