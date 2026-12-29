import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireRole } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";

const router = Router();

export interface PayoutMethodEntry {
  id: string;
  mode: "UPI" | "BANK";
  upiId?: string;
  linkedPhone?: string;
  beneficiaryName?: string;
  accountNumber?: string;
  ifsc?: string;
  branchName?: string;
  createdAt?: string;
}

export interface NormalizedPayoutConfig {
  methods: PayoutMethodEntry[];
  primaryId: string | null;
}

export function normalizePayoutConfig(raw: unknown): NormalizedPayoutConfig {
  if (!raw || typeof raw !== "object") {
    return { methods: [], primaryId: null };
  }
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.methods)) {
    const methods = obj.methods.filter(
      (m): m is PayoutMethodEntry =>
        Boolean(m && typeof m === "object" && (m as Record<string, unknown>).id)
    );
    const primaryId =
      typeof obj.primaryId === "string" && methods.some((m) => m.id === obj.primaryId)
        ? obj.primaryId
        : methods[0]?.id || null;
    return { methods, primaryId };
  }
  if (obj.mode === "UPI" || obj.mode === "BANK") {
    const single: PayoutMethodEntry = {
      id: "pm_default",
      mode: obj.mode,
      upiId: typeof obj.upiId === "string" ? obj.upiId : undefined,
      linkedPhone: typeof obj.linkedPhone === "string" ? obj.linkedPhone : undefined,
      beneficiaryName: typeof obj.beneficiaryName === "string" ? obj.beneficiaryName : undefined,
      accountNumber: typeof obj.accountNumber === "string" ? obj.accountNumber : undefined,
      ifsc: typeof obj.ifsc === "string" ? obj.ifsc : undefined,
      branchName: typeof obj.branchName === "string" ? obj.branchName : undefined,
    };
    return { methods: [single], primaryId: single.id };
  }
  return { methods: [], primaryId: null };
}

export async function getLenderCommissionPercent(): Promise<number> {
  const row = await prisma.platformConfig.findUnique({
    where: { key: "fee_config" },
  });
  const val = (row?.value as Record<string, unknown> | undefined) || {};
  const pct = Number(val.providerCommissionPercent ?? val.lenderCommissionPercent ?? 10);
  return Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : 10;
}

export type ReportGroupBy = "daily" | "weekly" | "monthly";

function parseReportQuery(query: Record<string, unknown>): {
  from?: string;
  to?: string;
  groupBy: ReportGroupBy;
} {
  const from = typeof query.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(query.from) ? query.from : undefined;
  const to = typeof query.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(query.to) ? query.to : undefined;
  const rawGroup = typeof query.groupBy === "string" ? query.groupBy : "monthly";
  const groupBy: ReportGroupBy =
    rawGroup === "daily" || rawGroup === "weekly" || rawGroup === "monthly" ? rawGroup : "monthly";
  return { from, to, groupBy };
}

function getPeriodKey(date: Date, groupBy: ReportGroupBy): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  if (groupBy === "daily") return `${y}-${m}-${d}`;
  if (groupBy === "weekly") {
    const tmp = new Date(Date.UTC(y, date.getUTCMonth(), date.getUTCDate()));
    const day = tmp.getUTCDay();
    const diff = day === 0 ? -6 : 1 - day;
    tmp.setUTCDate(tmp.getUTCDate() + diff);
    const wy = tmp.getUTCFullYear();
    const wm = String(tmp.getUTCMonth() + 1).padStart(2, "0");
    const wd = String(tmp.getUTCDate()).padStart(2, "0");
    return `${wy}-${wm}-${wd}`;
  }
  return `${y}-${m}`;
}

export async function computeFinancialReports(
  filterLenderId?: string,
  opts?: { from?: string; to?: string; groupBy?: ReportGroupBy }
) {
  const groupBy: ReportGroupBy = opts?.groupBy || "monthly";
  const fromDate = opts?.from ? new Date(`${opts.from}T00:00:00.000Z`) : undefined;
  const toDate = opts?.to ? new Date(`${opts.to}T23:59:59.999Z`) : undefined;
  const createdAtFilter =
    fromDate || toDate
      ? {
          createdAt: {
            ...(fromDate && !Number.isNaN(fromDate.getTime()) ? { gte: fromDate } : {}),
            ...(toDate && !Number.isNaN(toDate.getTime()) ? { lte: toDate } : {}),
          },
        }
      : {};

  const [commissionPct, hubs, rentals, payoutRequests] = await Promise.all([
    getLenderCommissionPercent(),
    prisma.pickupHub.findMany({ where: { deletedAt: null } }),
    prisma.rentalRequest.findMany({
      where: {
        deletedAt: null,
        ...(filterLenderId ? { item: { ownerId: filterLenderId } } : {}),
        ...createdAtFilter,
      },
      include: {
        item: {
          include: {
            owner: true,
            pickupHubs: { include: { hub: true } },
          },
        },
        renter: true,
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.payoutRequest.findMany({
      where: {
        ...(filterLenderId ? { lenderId: filterLenderId } : {}),
        ...createdAtFilter,
      },
      include: {
        lender: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            lenderType: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const hubsById = new Map(hubs.map((h) => [h.id, h]));

  let totalCompletedRent = 0;
  let totalPlatformRevenue = 0;
  let totalLenderEarned = 0;
  let totalYetToCredit = 0;
  let completedOrders = 0;
  let activeOrders = 0;
  let awaitingPaymentOrders = 0;
  let cancelledOrders = 0;

  const hubMap = new Map<
    string,
    {
      hubId: string;
      hubName: string;
      hubCity: string;
      totalOrders: number;
      completedOrders: number;
      activeOrders: number;
      grossRentEarned: number;
      platformRevenue: number;
      lenderShare: number;
      yetToCredit: number;
    }
  >();

  const lenderMap = new Map<
    string,
    {
      lenderId: string;
      lenderName: string;
      email: string;
      phone: string;
      lenderType: string;
      payoutConfig: PayoutMethodEntry | null;
      payoutMethods: PayoutMethodEntry[];
      primaryPayoutMethodId: string | null;
      payoutMethodsCount: number;
      completedOrders: number;
      activeOrders: number;
      yetToCredit: number;
      totalEarned: number;
      totalWithdrawn: number;
      pendingWithdrawal: number;
      availableBalance: number;
    }
  >();

  const ensureLender = (owner: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    lenderType: string;
    payoutConfig: unknown;
  }) => {
    let entry = lenderMap.get(owner.id);
    if (!entry) {
      const normPayout = normalizePayoutConfig(owner.payoutConfig);
      const primaryMethod =
        normPayout.methods.find((m) => m.id === normPayout.primaryId) ||
        normPayout.methods[0] ||
        null;
      entry = {
        lenderId: owner.id,
        lenderName: `${owner.firstName} ${owner.lastName}`.trim(),
        email: owner.email,
        phone: owner.phone,
        lenderType: owner.lenderType,
        payoutConfig: primaryMethod,
        payoutMethods: normPayout.methods,
        primaryPayoutMethodId: normPayout.primaryId,
        payoutMethodsCount: normPayout.methods.length,
        completedOrders: 0,
        activeOrders: 0,
        yetToCredit: 0,
        totalEarned: 0,
        totalWithdrawn: 0,
        pendingWithdrawal: 0,
        availableBalance: 0,
      };
      lenderMap.set(owner.id, entry);
    }
    return entry;
  };

  const orderReports: Array<{
    orderId: string;
    createdAt: string;
    status: string;
    customerName: string;
    customerEmail: string;
    customerPhone: string;
    itemTitle: string;
    lenderId: string;
    lenderName: string;
    hubId: string;
    hubName: string;
    startDate: string;
    endDate: string;
    totalDays: number;
    agreedRent: number;
    collectedRent: number;
    safetyDeposit: number;
    deliveryFee: number;
    returnPickupFee: number;
    platformFee: number;
    latePenalty: number;
    damageDeduction: number;
    platformCommission: number;
    platformRevenue: number;
    lenderShare: number;
    refundAmount: number;
    refundStatus: string;
    refundId: string;
    balanceDue: number;
    paymentMethod: string;
    paymentId: string;
  }> = [];

  const growthMap = new Map<
    string,
    {
      period: string;
      ordersCount: number;
      completedOrders: number;
      grossRent: number;
      platformRevenue: number;
      lenderEarnings: number;
    }
  >();

  for (const r of rentals) {
    const fin = (r.financials as Record<string, unknown>) || {};
    const ret = (r.returnDetails as Record<string, unknown> | null) || {};
    const pay = (r.payment as Record<string, unknown> | null) || {};
    const dur = (r.duration as Record<string, unknown> | null) || {};
    const agreedRent = Number(fin.baseRental || 0);
    const collectedRent = Number(fin.collectedRent ?? fin.baseRental ?? 0);
    const safetyDeposit = Number(fin.safetyDeposit || 0);
    const deliveryFee = Number(r.finalizedDeliveryFee ?? fin.deliveryFee ?? 0);
    const returnPickupFee = Number(ret.returnDeliveryFee || 0);
    const platformFee = Number(fin.platformFee || 0);
    const latePenalty = Number(fin.latePenalty || 0);
    const damageDeduction = Number(ret.damageDeduction || 0);
    const refundAmount = Number(fin.refundAmount || 0);
    const balanceDue = Number(fin.balanceDue || 0);

    const hub =
      r.item.pickupHubs[0]?.hub ||
      (r.item.owner.linkedHubId ? hubsById.get(r.item.owner.linkedHubId) : null) ||
      null;
    const hubId = hub?.id || "unassigned";
    const hubName = hub?.name || "Direct / Unassigned Hub";
    const hubCity = hub?.city || "-";

    let hubEntry = hubMap.get(hubId);
    if (!hubEntry) {
      hubEntry = {
        hubId,
        hubName,
        hubCity,
        totalOrders: 0,
        completedOrders: 0,
        activeOrders: 0,
        grossRentEarned: 0,
        platformRevenue: 0,
        lenderShare: 0,
        yetToCredit: 0,
      };
      hubMap.set(hubId, hubEntry);
    }
    hubEntry.totalOrders += 1;

    const lenderEntry = ensureLender(r.item.owner);
    let orderCommission = 0;
    let orderPlatformRev = 0;
    let orderLenderShare = 0;

    if (r.status === "COMPLETED") {
      completedOrders += 1;
      const commission = Math.round((collectedRent * commissionPct) / 100);
      const lenderShare = Math.max(0, collectedRent - commission + damageDeduction);
      const platformRev = commission + platformFee + latePenalty;
      orderCommission = commission;
      orderPlatformRev = platformRev;
      orderLenderShare = lenderShare;

      totalCompletedRent += collectedRent;
      totalPlatformRevenue += platformRev;
      totalLenderEarned += lenderShare;

      hubEntry.completedOrders += 1;
      hubEntry.grossRentEarned += collectedRent;
      hubEntry.platformRevenue += platformRev;
      hubEntry.lenderShare += lenderShare;

      lenderEntry.completedOrders += 1;
      lenderEntry.totalEarned += lenderShare;
    } else if (r.status === "ACTIVE" || r.status === "RETURN_REQUESTED") {
      activeOrders += 1;
      const projectedShare = Math.max(0, Math.round(agreedRent * (1 - commissionPct / 100)));
      orderLenderShare = projectedShare;
      orderPlatformRev = platformFee;
      totalYetToCredit += projectedShare;
      totalPlatformRevenue += platformFee;

      hubEntry.activeOrders += 1;
      hubEntry.platformRevenue += platformFee;
      hubEntry.yetToCredit += projectedShare;

      lenderEntry.activeOrders += 1;
      lenderEntry.yetToCredit += projectedShare;
    } else if (r.status === "APPROVED_AWAITING_PAYMENT") {
      awaitingPaymentOrders += 1;
    } else if (r.status === "REJECTED") {
      cancelledOrders += 1;
    }

      orderReports.push({
      orderId: r.id,
      createdAt: r.createdAt.toISOString(),
      status: r.status,
      customerName: `${r.renter.firstName} ${r.renter.lastName}`.trim(),
      customerEmail: r.renter.email,
      customerPhone: r.renter.phone,
      itemTitle: r.item.title,
      lenderId: r.item.ownerId,
      lenderName: `${r.item.owner.firstName} ${r.item.owner.lastName}`.trim(),
      hubId,
      hubName,
      startDate: String(dur.startDate || ""),
      endDate: String(dur.endDate || ""),
      totalDays: Number(dur.totalDays || 0),
      agreedRent,
      collectedRent,
      safetyDeposit,
      deliveryFee,
      returnPickupFee,
      platformFee,
      latePenalty,
      damageDeduction,
      platformCommission: orderCommission,
      platformRevenue: orderPlatformRev,
      lenderShare: orderLenderShare,
      refundAmount,
      refundStatus: String(fin.refundStatus || ""),
      refundId: String(fin.refundId || ""),
      balanceDue,
      paymentMethod: String(pay.method || ""),
      paymentId: String(pay.paymentId || ""),
    });

    const pKey = getPeriodKey(r.createdAt, groupBy);
    let gEntry = growthMap.get(pKey);
    if (!gEntry) {
      gEntry = {
        period: pKey,
        ordersCount: 0,
        completedOrders: 0,
        grossRent: 0,
        platformRevenue: 0,
        lenderEarnings: 0,
      };
      growthMap.set(pKey, gEntry);
    }
    gEntry.ordersCount += 1;
    if (r.status === "COMPLETED") {
      gEntry.completedOrders += 1;
      gEntry.grossRent += collectedRent;
      gEntry.platformRevenue += orderPlatformRev;
      gEntry.lenderEarnings += orderLenderShare;
    } else if (r.status === "ACTIVE" || r.status === "RETURN_REQUESTED") {
      gEntry.platformRevenue += platformFee;
    }
  }

  for (const p of payoutRequests) {
    const entry = lenderMap.get(p.lenderId);
    if (!entry) continue;
    if (p.status === "PAID" || p.status === "APPROVED") {
      entry.totalWithdrawn += p.amount;
    } else if (p.status === "REQUESTED") {
      entry.pendingWithdrawal += p.amount;
    }
  }

  for (const entry of lenderMap.values()) {
    entry.availableBalance = Math.max(
      0,
      Math.round((entry.totalEarned - entry.totalWithdrawn - entry.pendingWithdrawal) * 100) / 100
    );
  }

  const totalWithdrawnAll = Array.from(lenderMap.values()).reduce(
    (s, l) => s + l.totalWithdrawn,
    0
  );
  const totalPendingWithdrawals = Array.from(lenderMap.values()).reduce(
    (s, l) => s + l.pendingWithdrawal,
    0
  );
  const totalAvailableOwedToLenders = Array.from(lenderMap.values()).reduce(
    (s, l) => s + l.availableBalance,
    0
  );

  return {
    commissionPercent: commissionPct,
    groupBy,
    from: opts?.from || null,
    to: opts?.to || null,
    growthSeries: Array.from(growthMap.values()).sort((a, b) =>
      a.period.localeCompare(b.period)
    ),
    summary: {
      totalOrders: rentals.length,
      completedOrders,
      activeOrders,
      awaitingPaymentOrders,
      cancelledOrders,
      totalCompletedRent,
      totalPlatformRevenue,
      totalLenderEarned,
      totalYetToCredit,
      totalWithdrawn: totalWithdrawnAll,
      totalPendingWithdrawals,
      totalAvailableOwedToLenders,
    },
    hubPerformance: Array.from(hubMap.values()).sort(
      (a, b) => b.grossRentEarned - a.grossRentEarned
    ),
    lenderBalances: Array.from(lenderMap.values()).sort(
      (a, b) => b.availableBalance + b.yetToCredit - (a.availableBalance + a.yetToCredit)
    ),
    orderReports,
    payoutRequests,
  };
}

router.get("/earnings", requireAuth, async (req, res) => {
  const perms = Array.isArray(
    (req.user as typeof req.user & { rbacRole?: { permissions?: unknown } })?.rbacRole?.permissions
  )
    ? ((req.user as typeof req.user & { rbacRole?: { permissions?: string[] } }).rbacRole
        ?.permissions ?? [])
    : [];
  const allowed =
    req.user!.role === "admin" ||
    (req.user!.role === "employee" &&
      (perms.includes("*") ||
        perms.includes("orders-list") ||
        perms.includes("reports-view") ||
        perms.includes("reports-orders") ||
        perms.includes("reports-lenders") ||
        perms.includes("reports-earnings")));
  if (!allowed) {
    throw new AppError("Not authorized to view financial reports", 403);
  }

  const { from, to, groupBy } = parseReportQuery(req.query as Record<string, unknown>);
  const report = await computeFinancialReports(undefined, { from, to, groupBy });
  res.json(report);
});

router.get("/lenders/:id", requireAuth, async (req, res) => {
  const perms = Array.isArray(
    (req.user as typeof req.user & { rbacRole?: { permissions?: unknown } })?.rbacRole?.permissions
  )
    ? ((req.user as typeof req.user & { rbacRole?: { permissions?: string[] } }).rbacRole
        ?.permissions ?? [])
    : [];
  const allowed =
    req.user!.role === "admin" ||
    (req.user!.role === "employee" &&
      (perms.includes("*") ||
        perms.includes("orders-list") ||
        perms.includes("providers-list") ||
        perms.includes("reports-view") ||
        perms.includes("reports-lenders")));
  if (!allowed) {
    throw new AppError("Not authorized to inspect lender wallet", 403);
  }

  const lenderId = String(req.params.id);
  const lender = await prisma.user.findUnique({
    where: { id: lenderId },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      lenderType: true,
      ownerKycStatus: true,
      payoutConfig: true,
    },
  });
  if (!lender) {
    throw new AppError("Lender not found", 404);
  }

  const { from, to, groupBy } = parseReportQuery(req.query as Record<string, unknown>);
  const report = await computeFinancialReports(lenderId, { from, to, groupBy });
  const norm = normalizePayoutConfig(lender.payoutConfig);
  const balance = report.lenderBalances.find((l) => l.lenderId === lenderId) || {
    lenderId,
    lenderName: `${lender.firstName} ${lender.lastName}`.trim(),
    email: lender.email,
    phone: lender.phone,
    lenderType: lender.lenderType,
    payoutConfig: norm.methods.find((m) => m.id === norm.primaryId) || norm.methods[0] || null,
    payoutMethods: norm.methods,
    primaryPayoutMethodId: norm.primaryId,
    payoutMethodsCount: norm.methods.length,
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
    lender,
    wallet: balance,
    payoutMethods: norm.methods,
    primaryPayoutMethodId: norm.primaryId,
    payoutRequests: report.payoutRequests,
    orders: report.orderReports,
  });
});

router.patch(
  "/payouts/:id",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const id = String(req.params.id);
    const { status, referenceId, adminNote } = z
      .object({
        status: z.enum(["APPROVED", "PAID", "REJECTED"]),
        referenceId: z.string().optional(),
        adminNote: z.string().optional(),
      })
      .parse(req.body);

    const existing = await prisma.payoutRequest.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError("Payout request not found", 404);
    }

    const updated = await prisma.payoutRequest.update({
      where: { id },
      data: {
        status,
        referenceId: referenceId?.trim() || existing.referenceId,
        adminNote: adminNote?.trim() || existing.adminNote,
        processedAt: new Date(),
        processedBy: req.user!.id,
      },
    });

    res.json({ payoutRequest: updated });
  }
);

export default router;
