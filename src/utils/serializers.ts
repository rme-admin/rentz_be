import type {
  User,
  Item,
  PickupHub,
  ItemPickupHub,
  RentalRequest,
  ItemReview,
} from "../../generated/prisma/client";
import { prisma } from "../config/prisma";

export type UserWithRbac = User & {
  rbacRole?: {
    id: string;
    name: string;
    permissions: unknown;
  } | null;
};

export type ViewerRoleType = "admin" | "employee" | "user";

export interface EkycFieldMaskRule {
  id: string;
  label: string;
  docName: string;
  maskForUser: boolean;
  maskForEmployee: boolean;
  maskFirstChars: number;
  maskLastChars: number;
}

export interface EkycMaskRuleSet {
  customer: EkycFieldMaskRule[];
  lender: EkycFieldMaskRule[];
}

export function applyMaskPattern(
  value?: string | null,
  maskFirst = 0,
  maskLast = 0
): string {
  if (!value) return "";
  const str = String(value);
  const first = Math.max(0, Math.floor(maskFirst || 0));
  const last = Math.max(0, Math.floor(maskLast || 0));
  if (first === 0 && last === 0) return "*".repeat(str.length);
  if (first + last >= str.length) return "*".repeat(str.length);
  return `${"*".repeat(first)}${str.slice(first, str.length - last)}${"*".repeat(last)}`;
}

/**
 * Masks PAN card number leaving only the first 5 characters visible (e.g. ABCDE*****).
 * Full PAN remains stored in the database for admin verification and future PIN/lock checks.
 */
export function maskPanNumber(pan?: string | null): string {
  if (!pan) return "";
  const clean = pan.trim().toUpperCase();
  if (clean.length <= 5) return clean;
  return `${clean.slice(0, 5)}${"*".repeat(clean.length - 5)}`;
}

function extractMaskRulesFromSetup(setupVal: unknown): EkycFieldMaskRule[] {
  if (!setupVal || typeof setupVal !== "object") return [];
  const docs = (setupVal as { documents?: unknown }).documents;
  if (!Array.isArray(docs)) return [];
  const out: EkycFieldMaskRule[] = [];
  for (const doc of docs) {
    if (!doc || typeof doc !== "object") continue;
    const d = doc as { name?: string; fields?: unknown[] };
    const docName = String(d.name || "");
    if (!Array.isArray(d.fields)) continue;
    for (const fld of d.fields) {
      if (!fld || typeof fld !== "object") continue;
      const f = fld as {
        id?: string;
        label?: string;
        maskForUser?: boolean;
        maskForEmployee?: boolean;
        maskFirstChars?: number;
        maskLastChars?: number;
      };
      out.push({
        id: String(f.id || ""),
        label: String(f.label || ""),
        docName,
        maskForUser: Boolean(f.maskForUser),
        maskForEmployee: Boolean(f.maskForEmployee),
        maskFirstChars: Number(f.maskFirstChars || 0),
        maskLastChars: Number(f.maskLastChars || 0),
      });
    }
  }
  return out;
}

const FALLBACK_USER_MASK_RULES: EkycFieldMaskRule[] = [
  {
    id: "aadhaarNumber",
    label: "12-Digit Aadhaar Number",
    docName: "Aadhaar Card",
    maskForUser: true,
    maskForEmployee: false,
    maskFirstChars: 8,
    maskLastChars: 0,
  },
  {
    id: "panNumber",
    label: "PAN Number",
    docName: "PAN Card",
    maskForUser: true,
    maskForEmployee: false,
    maskFirstChars: 0,
    maskLastChars: 5,
  },
];

export async function getEkycMaskRulesFromDb(): Promise<EkycMaskRuleSet> {
  try {
    const rows = await prisma.platformConfig.findMany({
      where: { key: { in: ["ekyc_setup_customer", "ekyc_setup_lender"] } },
    });
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const customer = map.has("ekyc_setup_customer")
      ? extractMaskRulesFromSetup(map.get("ekyc_setup_customer"))
      : FALLBACK_USER_MASK_RULES;
    const lender = map.has("ekyc_setup_lender")
      ? extractMaskRulesFromSetup(map.get("ekyc_setup_lender"))
      : FALLBACK_USER_MASK_RULES;
    return { customer, lender };
  } catch {
    return { customer: FALLBACK_USER_MASK_RULES, lender: FALLBACK_USER_MASK_RULES };
  }
}

function findActiveMaskRule(
  rules: EkycFieldMaskRule[],
  viewerRole: ViewerRoleType,
  fieldKey: string,
  docName?: string
): EkycFieldMaskRule | null {
  if (viewerRole === "admin") return null;
  const keyLower = fieldKey.toLowerCase().trim();
  const docLower = (docName || "").toLowerCase().trim();

  const matchesKey = (r: EkycFieldMaskRule) => {
    const rId = r.id.toLowerCase().trim();
    const rLabel = r.label.toLowerCase().trim();
    return (
      (rId && (keyLower === rId || keyLower.includes(rId) || rId.includes(keyLower))) ||
      (rLabel && (keyLower === rLabel || keyLower.includes(rLabel) || rLabel.includes(keyLower)))
    );
  };

  let matched: EkycFieldMaskRule | undefined;
  if (docLower) {
    matched = rules.find((r) => r.docName.toLowerCase().trim() === docLower && matchesKey(r));
  }
  if (!matched) {
    matched = rules.find(matchesKey);
  }
  if (!matched) return null;

  const active =
    viewerRole === "employee" ? matched.maskForEmployee : matched.maskForUser;
  return active ? matched : null;
}

export function maskCustomSubmissionsForUser(
  customSubmissions: unknown,
  viewerRole: ViewerRoleType = "user",
  rules: EkycFieldMaskRule[] = FALLBACK_USER_MASK_RULES
): Record<string, unknown> | undefined {
  if (!customSubmissions || typeof customSubmissions !== "object") return undefined;
  if (viewerRole === "admin") return customSubmissions as Record<string, unknown>;
  const src = customSubmissions as {
    documents?: Array<{
      id?: string;
      name?: string;
      docUrl?: string;
      fields?: Record<string, string>;
    }>;
  };
  if (!Array.isArray(src.documents)) return customSubmissions as Record<string, unknown>;
  return {
    ...src,
    documents: src.documents.map((doc) => {
      if (!doc.fields || typeof doc.fields !== "object") return doc;
      const maskedFields: Record<string, string> = {};
      for (const [key, val] of Object.entries(doc.fields)) {
        const strVal = String(val || "");
        const rule = findActiveMaskRule(rules, viewerRole, key, doc.name);
        if (rule) {
          maskedFields[key] = applyMaskPattern(strVal, rule.maskFirstChars, rule.maskLastChars);
        } else {
          maskedFields[key] = strVal;
        }
      }
      return { ...doc, fields: maskedFields };
    }),
  };
}

export function maskEkycDataForUser(
  ekycData: Record<string, unknown> | null | undefined,
  viewerRole: ViewerRoleType = "user",
  maskRules?: EkycMaskRuleSet
): Record<string, unknown> | undefined {
  if (!ekycData) return undefined;
  if (viewerRole === "admin") return ekycData;

  const customerRules = maskRules ? maskRules.customer : FALLBACK_USER_MASK_RULES;
  const lenderRules = maskRules ? maskRules.lender : FALLBACK_USER_MASK_RULES;
  const combinedRules = [...customerRules, ...lenderRules];

  const out: Record<string, unknown> = { ...ekycData };

  const panRule = findActiveMaskRule(customerRules, viewerRole, "panNumber", "PAN Card");
  if (typeof out.panNumber === "string" && out.panNumber && panRule) {
    out.panNumber = applyMaskPattern(out.panNumber, panRule.maskFirstChars, panRule.maskLastChars);
  }

  const lenderPanRule = findActiveMaskRule(lenderRules, viewerRole, "panNumber", "PAN Card");
  if (typeof out.lenderPanNumber === "string" && out.lenderPanNumber && lenderPanRule) {
    out.lenderPanNumber = applyMaskPattern(
      out.lenderPanNumber,
      lenderPanRule.maskFirstChars,
      lenderPanRule.maskLastChars
    );
  }

  const aadhaarRule = findActiveMaskRule(customerRules, viewerRole, "aadhaarNumber", "Aadhaar Card");
  if (typeof out.aadhaarNumber === "string" && out.aadhaarNumber && aadhaarRule) {
    out.aadhaarNumber = applyMaskPattern(
      out.aadhaarNumber,
      aadhaarRule.maskFirstChars,
      aadhaarRule.maskLastChars
    );
  }

  if (out.customSubmissions) {
    out.customSubmissions = maskCustomSubmissionsForUser(
      out.customSubmissions,
      viewerRole,
      combinedRules
    );
  }
  return out;
}

export function serializeUserWithOptions(
  user: UserWithRbac,
  options?: {
    maskSensitive?: boolean;
    viewerRole?: ViewerRoleType;
    maskRules?: EkycMaskRuleSet;
  }
) {
  const rbacPermissions = Array.isArray(user.rbacRole?.permissions)
    ? (user.rbacRole!.permissions as string[])
    : [];
  const hasOpts = typeof options === "object" && options !== null;
  const viewerRole: ViewerRoleType = hasOpts && options.viewerRole
    ? options.viewerRole
    : hasOpts && options.maskSensitive
    ? "user"
    : "admin";
  const maskRules = hasOpts ? options.maskRules : undefined;

  const rawEkyc = (user.ekycData as Record<string, unknown> | null) ?? undefined;
  const ekycData =
    viewerRole === "admin"
      ? rawEkyc
      : maskEkycDataForUser(rawEkyc, viewerRole, maskRules);

  const rawKycDocs = Array.isArray(user.kycDocuments) ? user.kycDocuments : [];
  const lenderRules = maskRules ? maskRules.lender : FALLBACK_USER_MASK_RULES;
  const kycDocuments =
    viewerRole === "admin"
      ? rawKycDocs
      : rawKycDocs.map((d) => {
          const doc = d as { idType?: string; idNumber?: string; [k: string]: unknown };
          const rule = findActiveMaskRule(
            lenderRules,
            viewerRole,
            doc.idType || "",
            doc.idType
          );
          if (rule && doc.idNumber) {
            return {
              ...doc,
              idNumber: applyMaskPattern(doc.idNumber, rule.maskFirstChars, rule.maskLastChars),
            };
          }
          return doc;
        });

  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    phone: user.phone,
    address: user.address,
    status: user.status,
    gender: user.gender,
    role: user.role,
    rbacRoleId: user.rbacRoleId ?? undefined,
    rbacRoleName: user.rbacRole?.name ?? undefined,
    rbacPermissions,
    isEmailVerified: user.isEmailVerified,
    isActive: user.isActive,
    ownerKycStatus: user.ownerKycStatus,
    lenderType: (user.lenderType as "official_hub" | "external") || "external",
    kycDocuments,
    ekycData,
    profilePhotoUrl: user.profilePhotoUrl ?? undefined,
    serviceLocation: user.serviceLocation ?? undefined,
    serviceLat: user.serviceLat ?? undefined,
    serviceLng: user.serviceLng ?? undefined,
    serviceRadiusKm: user.serviceRadiusKm ?? 10,
    linkedHubId: user.linkedHubId ?? undefined,
    assignedHubIds: Array.isArray(user.assignedHubIds) ? user.assignedHubIds : [],
    savedAddresses: Array.isArray(user.savedAddresses) ? user.savedAddresses : [],
    deletedAt: user.deletedAt ? user.deletedAt.toISOString() : null,
    deletedBy: user.deletedBy ?? null,
    createdAt: user.createdAt.toISOString(),
  };
}

export function serializeUser(user: UserWithRbac) {
  return serializeUserWithOptions(user, { viewerRole: "admin" });
}

export function serializeUserForClient(user: UserWithRbac, maskRules?: EkycMaskRuleSet) {
  return serializeUserWithOptions(user, { viewerRole: "user", maskRules });
}

export type ItemReviewWithUser = ItemReview & {
  user?: Pick<User, "firstName" | "lastName"> | null;
};

export type ItemWithRelations = Item & {
  owner?: User | null;
  pickupHubs?: (ItemPickupHub & { hub: PickupHub })[];
  reviews?: ItemReviewWithUser[];
};

export function serializeItem(item: ItemWithRelations) {
  const ownerName = item.owner
    ? item.owner.role === "admin"
      ? "RentZ Certified Fleet"
      : `${item.owner.firstName} ${item.owner.lastName}`.trim()
    : "RentZ Owner";

  return {
    id: item.id,
    slug: item.slug,
    title: item.title,
    category: item.category,
    keywords: Array.isArray(item.keywords) ? item.keywords : [],
    description: item.description,
    images: Array.isArray(item.images) ? item.images : [],
    rates: item.rates,
    safetyDeposit: item.safetyDeposit,
    lateFeeDailyPercent: item.lateFeeDailyPercent,
    lateFeePerDay: item.lateFeePerDay,
    stock: item.stock,
    rating: item.rating,
    reviewCount: item.reviewCount,
    condition: item.condition,
    fulfillment: item.fulfillment,
    hasHomeDelivery: item.hasHomeDelivery,
    isOfficialFleet: item.isOfficialFleet,
    status: item.status,
    deliveryFeeRange: item.deliveryFeeRange,
    pickupHubs: item.pickupHubs
      ? item.pickupHubs.map((ph) => ({
          id: ph.hub.id,
          name: ph.hub.name,
          address: ph.hub.address,
          timings: ph.hub.timings,
          phone: ph.hub.phone ?? undefined,
          city: ph.hub.city ?? undefined,
          lat: ph.hub.lat ?? undefined,
          lng: ph.hub.lng ?? undefined,
          radiusKm: ph.hub.radiusKm,
          servicePolygon: Array.isArray(ph.hub.servicePolygon)
            ? ph.hub.servicePolygon
            : undefined,
          isActive: ph.hub.isActive,
        }))
      : [],
    specifications: Array.isArray(item.specifications) ? item.specifications : [],
    idRequirements: item.idRequirements,
    owner: {
      id: item.ownerId,
      name: ownerName,
      rating: item.owner?.rating ?? 4.9,
      isVerifiedOwner: item.owner ? item.owner.ownerKycStatus === "APPROVED" : true,
      lenderType: (item.owner?.lenderType as "official_hub" | "external") || "external",
      location: item.ownerLocation,
      phone: item.ownerPhone ?? item.owner?.phone ?? undefined,
      serviceLocation: item.owner?.serviceLocation ?? undefined,
      serviceLat: item.owner?.serviceLat ?? undefined,
      serviceLng: item.owner?.serviceLng ?? undefined,
      serviceRadiusKm: item.owner?.serviceRadiusKm ?? 10,
      linkedHubId: item.owner?.linkedHubId ?? undefined,
    },
    featured: item.featured,
    reviews: Array.isArray(item.reviews)
      ? item.reviews.map((rev) => ({
          id: rev.id,
          rating: rev.rating,
          comment: rev.comment ?? null,
          reviewerName: rev.user
            ? `${rev.user.firstName} ${rev.user.lastName}`.trim() || "Verified Renter"
            : "Verified Renter",
          createdAt: rev.createdAt.toISOString(),
        }))
      : undefined,
    createdAt: item.createdAt.toISOString(),
  };
}

export type RentalRequestWithRelations = RentalRequest & {
  renter?: User | null;
  review?: ItemReview | null;
};

export function serializeRentalRequest(
  req: RentalRequestWithRelations,
  options?: {
    maskSensitive?: boolean;
    viewerRole?: ViewerRoleType;
    maskRules?: EkycMaskRuleSet;
  }
) {
  const hasOpts = typeof options === "object" && options !== null;
  const viewerRole: ViewerRoleType = hasOpts && options.viewerRole
    ? options.viewerRole
    : hasOpts && options.maskSensitive
    ? "user"
    : "admin";
  const maskRules = hasOpts ? options.maskRules : undefined;
  const customerAndLenderRules = maskRules
    ? [...maskRules.customer, ...maskRules.lender]
    : FALLBACK_USER_MASK_RULES;

  const rawProofs = Array.isArray(req.submittedIdProofs) ? req.submittedIdProofs : [];
  const submittedIdProofs =
    viewerRole === "admin"
      ? rawProofs
      : rawProofs.map((p) => {
          const entry = p as { idType?: string; idNumber?: string; [k: string]: unknown };
          const rule = findActiveMaskRule(
            customerAndLenderRules,
            viewerRole,
            entry.idType || "",
            entry.idType
          );
          if (rule && entry.idNumber) {
            return {
              ...entry,
              idNumber: applyMaskPattern(entry.idNumber, rule.maskFirstChars, rule.maskLastChars),
            };
          }
          return entry;
        });

  return {
    id: req.id,
    itemId: req.itemId,
    itemSnapshot: req.itemSnapshot,
    renter: req.renter
      ? serializeUserWithOptions(req.renter, { viewerRole, maskRules })
      : undefined,
    submittedIdProofs,
    liveSelfieUrl: req.liveSelfieUrl ?? undefined,
    fulfillmentChosen: req.fulfillmentChosen,
    deliveryAddress: req.deliveryAddress ?? undefined,
    selectedPickupHub: req.selectedPickupHub ?? undefined,
    deliveryFeeRange: req.deliveryFeeRange,
    finalizedDeliveryFee: req.finalizedDeliveryFee,
    duration: req.duration,
    financials: req.financials,
    status: req.status,
    rejectionReason: req.rejectionReason ?? undefined,
    adminKycReview: (req.adminKycReview as Record<string, unknown> | null) ?? undefined,
    agreement: req.agreement,
    payment: req.payment,
    invoice: req.invoice ?? undefined,
    returnDetails: req.returnDetails ?? undefined,
    simulatedExtraDays: req.simulatedExtraDays,
    quantity: req.quantity,
    customerReview: req.review
      ? {
          id: req.review.id,
          rating: req.review.rating,
          comment: req.review.comment ?? null,
          createdAt: req.review.createdAt.toISOString(),
        }
      : null,
    createdAt: req.createdAt.toISOString(),
  };
}
