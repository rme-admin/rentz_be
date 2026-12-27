export type RateTier = "hourly" | "daily" | "weekly" | "monthly";

export interface ItemRates {
  hourly?: number;
  daily: number;
  weekly: number;
  monthly: number;
  enabledTiers?: {
    hourly?: boolean;
    daily: boolean;
    weekly: boolean;
    monthly: boolean;
  };
}

const MS_PER_DAY = 1000 * 60 * 60 * 24;

function parseYmdUtc(ymd: string): Date {
  const m = (ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) {
    const fallback = new Date(ymd);
    return Number.isNaN(fallback.getTime()) ? new Date() : fallback;
  }
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function formatYmdUtc(d: Date): string {
  return d.toISOString().split("T")[0];
}

function daysInUtcMonth(year: number, monthIndex0: number): number {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

/**
 * Computes the return due date for a plan using calendar-exact rules:
 * - Weekly: 7th inclusive day (e.g. Mon -> Sun, start + 7*count - 1 days)
 * - Monthly: 1 day before the same date N months later (e.g. Dec 27 -> Jan 26)
 * - Daily: start + count days
 * - Hourly: same day (+ floor((hours-1)/24) days for >=25h)
 */
export function computeEndDateForPlan(
  startDate: string,
  planType: RateTier,
  planCount: number
): string {
  const base = parseYmdUtc(startDate);
  const safeCount = Math.max(1, Math.floor(planCount || 1));

  if (planType === "hourly") {
    const extraDays = Math.floor((safeCount - 1) / 24);
    base.setUTCDate(base.getUTCDate() + extraDays);
    return formatYmdUtc(base);
  }

  if (planType === "weekly") {
    base.setUTCDate(base.getUTCDate() + safeCount * 7 - 1);
    return formatYmdUtc(base);
  }

  if (planType === "monthly") {
    const startYear = base.getUTCFullYear();
    const startMonth = base.getUTCMonth();
    const startDay = base.getUTCDate();
    const totalMonths = startMonth + safeCount;
    const targetYear = startYear + Math.floor(totalMonths / 12);
    const targetMonth = totalMonths % 12;
    const maxDay = daysInUtcMonth(targetYear, targetMonth);
    const clampedDay = Math.min(startDay, maxDay);
    const target = new Date(Date.UTC(targetYear, targetMonth, clampedDay));
    target.setUTCDate(target.getUTCDate() - 1);
    return formatYmdUtc(target);
  }

  // Daily
  base.setUTCDate(base.getUTCDate() + safeCount);
  return formatYmdUtc(base);
}

/**
 * Counts how many calendar months are spanned by [startDate, endDate] inclusive
 * where 1 month = startDate -> (same date next month - 1 day).
 */
export function computeCalendarMonths(startDate: string, endDate: string): number {
  const endYmd = formatYmdUtc(parseYmdUtc(endDate));
  for (let m = 1; m <= 120; m++) {
    const boundary = computeEndDateForPlan(startDate, "monthly", m);
    if (boundary >= endYmd) {
      return m;
    }
  }
  const diffDays = Math.max(
    1,
    Math.round((parseYmdUtc(endDate).getTime() - parseYmdUtc(startDate).getTime()) / MS_PER_DAY) + 1
  );
  return Math.max(1, Math.ceil(diffDays / 30));
}

export function computeInclusiveDays(startDate: string, endDate: string): number {
  const s = parseYmdUtc(startDate).getTime();
  const e = parseYmdUtc(endDate).getTime();
  const diff = Math.max(0, Math.round((e - s) / MS_PER_DAY));
  return diff + 1;
}

export function getEnabledTiers(rates: ItemRates): RateTier[] {
  if (!rates.enabledTiers) {
    const legacy: RateTier[] = [];
    if (rates.hourly && rates.hourly > 0) legacy.push("hourly");
    if (rates.daily > 0) legacy.push("daily");
    if (rates.weekly > 0) legacy.push("weekly");
    if (rates.monthly > 0) legacy.push("monthly");
    return legacy.length > 0 ? legacy : ["daily"];
  }
  const tiers: RateTier[] = [];
  if (rates.enabledTiers.hourly) tiers.push("hourly");
  if (rates.enabledTiers.daily) tiers.push("daily");
  if (rates.enabledTiers.weekly) tiers.push("weekly");
  if (rates.enabledTiers.monthly) tiers.push("monthly");
  return tiers.length > 0 ? tiers : ["daily"];
}

export function computeRentalCost(
  rates: ItemRates,
  totalDaysOrUnits: number,
  preferredTier?: RateTier,
  dateContext?: { startDate?: string; endDate?: string; planCount?: number }
): { rateTier: RateTier; baseRental: number; billingUnits: number } {
  const enabled = getEnabledTiers(rates);
  const units = Math.max(1, totalDaysOrUnits);

  if (preferredTier && enabled.includes(preferredTier)) {
    if (preferredTier === "hourly") {
      const h = Math.max(1, dateContext?.planCount || units);
      return { rateTier: "hourly", baseRental: h * (rates.hourly || rates.daily), billingUnits: h };
    }
    if (preferredTier === "monthly") {
      const months =
        dateContext?.startDate && dateContext?.endDate
          ? computeCalendarMonths(dateContext.startDate, dateContext.endDate)
          : dateContext?.planCount
          ? Math.max(1, dateContext.planCount)
          : Math.max(1, Math.ceil(units / 31));
      return { rateTier: "monthly", baseRental: months * rates.monthly, billingUnits: months };
    }
    if (preferredTier === "weekly") {
      const inclusive =
        dateContext?.startDate && dateContext?.endDate
          ? computeInclusiveDays(dateContext.startDate, dateContext.endDate)
          : units;
      const weeks = Math.max(1, Math.ceil(inclusive / 7));
      return { rateTier: "weekly", baseRental: weeks * rates.weekly, billingUnits: weeks };
    }
    return { rateTier: "daily", baseRental: units * rates.daily, billingUnits: units };
  }

  if (units >= 30 && enabled.includes("monthly")) {
    const months =
      dateContext?.startDate && dateContext?.endDate
        ? computeCalendarMonths(dateContext.startDate, dateContext.endDate)
        : Math.ceil(units / 31);
    return {
      rateTier: "monthly",
      baseRental: months * rates.monthly,
      billingUnits: months,
    };
  }
  if (units >= 7 && enabled.includes("weekly")) {
    const weeks = Math.ceil(units / 7);
    return {
      rateTier: "weekly",
      baseRental: weeks * rates.weekly,
      billingUnits: weeks,
    };
  }
  if (enabled.includes("daily")) {
    return { rateTier: "daily", baseRental: units * rates.daily, billingUnits: units };
  }
  if (enabled.includes("hourly")) {
    return {
      rateTier: "hourly",
      baseRental: units * (rates.hourly || rates.daily),
      billingUnits: units,
    };
  }
  if (enabled.includes("weekly")) {
    const weeks = Math.max(1, Math.ceil(units / 7));
    return {
      rateTier: "weekly",
      baseRental: weeks * rates.weekly,
      billingUnits: weeks,
    };
  }
  const months = Math.max(1, Math.ceil(units / 31));
  return {
    rateTier: "monthly",
    baseRental: months * rates.monthly,
    billingUnits: months,
  };
}
