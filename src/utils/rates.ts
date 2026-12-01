export type RateTier = "daily" | "weekly" | "monthly";

export interface ItemRates {
  daily: number;
  weekly: number;
  monthly: number;
  enabledTiers?: {
    daily: boolean;
    weekly: boolean;
    monthly: boolean;
  };
}

export function getEnabledTiers(rates: ItemRates): RateTier[] {
  if (!rates.enabledTiers) {
    return ["daily", "weekly", "monthly"];
  }
  const tiers: RateTier[] = [];
  if (rates.enabledTiers.daily) tiers.push("daily");
  if (rates.enabledTiers.weekly) tiers.push("weekly");
  if (rates.enabledTiers.monthly) tiers.push("monthly");
  return tiers.length > 0 ? tiers : ["daily"];
}

export function computeRentalCost(
  rates: ItemRates,
  totalDays: number
): { rateTier: RateTier; baseRental: number } {
  const enabled = getEnabledTiers(rates);
  const days = Math.max(1, totalDays);

  if (days >= 30 && enabled.includes("monthly")) {
    return {
      rateTier: "monthly",
      baseRental: Math.ceil(days / 30) * rates.monthly,
    };
  }
  if (days >= 7 && enabled.includes("weekly")) {
    return {
      rateTier: "weekly",
      baseRental: Math.ceil(days / 7) * rates.weekly,
    };
  }
  if (enabled.includes("daily")) {
    return {
      rateTier: "daily",
      baseRental: days * rates.daily,
    };
  }
  if (enabled.includes("weekly")) {
    return {
      rateTier: "weekly",
      baseRental: Math.max(1, Math.ceil(days / 7)) * rates.weekly,
    };
  }
  return {
    rateTier: "monthly",
    baseRental: Math.max(1, Math.ceil(days / 30)) * rates.monthly,
  };
}
