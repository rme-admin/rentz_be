import type {
  User,
  Item,
  PickupHub,
  ItemPickupHub,
  RentalRequest,
} from "../../generated/prisma/client";

export type UserWithRbac = User & {
  rbacRole?: {
    id: string;
    name: string;
    permissions: unknown;
  } | null;
};

export function serializeUser(user: UserWithRbac) {
  const rbacPermissions = Array.isArray(user.rbacRole?.permissions)
    ? (user.rbacRole!.permissions as string[])
    : [];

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
    kycDocuments: Array.isArray(user.kycDocuments) ? user.kycDocuments : [],
    ekycData: (user.ekycData as Record<string, unknown> | null) ?? undefined,
    profilePhotoUrl: user.profilePhotoUrl ?? undefined,
    serviceLocation: user.serviceLocation ?? undefined,
    serviceLat: user.serviceLat ?? undefined,
    serviceLng: user.serviceLng ?? undefined,
    serviceRadiusKm: user.serviceRadiusKm ?? 10,
    linkedHubId: user.linkedHubId ?? undefined,
    deletedAt: user.deletedAt ? user.deletedAt.toISOString() : null,
    deletedBy: user.deletedBy ?? null,
    createdAt: user.createdAt.toISOString(),
  };
}

export type ItemWithRelations = Item & {
  owner?: User | null;
  pickupHubs?: (ItemPickupHub & { hub: PickupHub })[];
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
    createdAt: item.createdAt.toISOString(),
  };
}

export type RentalRequestWithRelations = RentalRequest & {
  renter?: User | null;
};

export function serializeRentalRequest(req: RentalRequestWithRelations) {
  return {
    id: req.id,
    itemId: req.itemId,
    itemSnapshot: req.itemSnapshot,
    renter: req.renter ? serializeUser(req.renter) : undefined,
    submittedIdProofs: Array.isArray(req.submittedIdProofs) ? req.submittedIdProofs : [],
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
    createdAt: req.createdAt.toISOString(),
  };
}
