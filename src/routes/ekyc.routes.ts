import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireAdminOrPerm, requirePortalPerm } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import {
  applyMaskPattern,
  getEkycMaskRulesFromDb,
  maskCustomSubmissionsForUser,
  serializeUserWithOptions,
  serializeUserForClient,
  ViewerRoleType,
} from "../utils/serializers";
import {
  buildEmailCtaHtml,
  getEmailSiteOrigin,
  renderRentzEmailHtml,
  sendEmail,
  sendVerificationMeetingInviteEmail,
} from "../services/email.service";
import { SubmittedDocSummary, validateAgainstEkycSetup } from "../utils/ekycValidation";
import {
  calculateAgeFromDob,
  fetchCashfreeDigiLockerAadhaar,
  getCashfreeConfigFromDb,
  initCashfreeDigiLocker,
  verifyCashfreeBank,
  verifyCashfreePan,
} from "../services/cashfree.service";

const router = Router();

router.post("/manual/submit", requireAuth, requirePortalPerm("user-portal-ekyc"), async (req, res) => {
  const data = z
    .object({
      verifiedName: z.string().min(2),
      dob: z.string().optional().default(""),
      aadhaarNumber: z.string().optional().default(""),
      aadhaarDocUrl: z.string().optional().default(""),
      panNumber: z.string().optional().default(""),
      panDocUrl: z.string().optional().default(""),
      customSubmissions: z.record(z.string(), z.unknown()).optional(),
    })
    .parse(req.body);

  const submittedDocs = Array.isArray(
    (data.customSubmissions as { documents?: unknown } | undefined)?.documents
  )
    ? ((data.customSubmissions as { documents: SubmittedDocSummary[] }).documents)
    : [];
  await validateAgainstEkycSetup("ekyc_setup_customer", submittedDocs);

  const age = data.dob ? calculateAgeFromDob(data.dob) : 0;
  if (data.dob && age < 14) {
    throw new AppError("You must be at least 14 years old to complete eKYC.", 400);
  }
  const existing = (req.user!.ekycData as Record<string, unknown> | null) || {};
  const cleanPan = data.panNumber ? data.panNumber.toUpperCase().trim() : "";

  const ekycData = {
    ...existing,
    status: "PENDING_MANUAL_REVIEW",
    verificationMode: "manual",
    digilockerVerified: false,
    verifiedName: data.verifiedName.trim(),
    dob: data.dob || undefined,
    age: age || undefined,
    aadhaarNumber: data.aadhaarNumber ? data.aadhaarNumber.trim() : undefined,
    aadhaarLast4: data.aadhaarNumber ? data.aadhaarNumber.slice(-4) : undefined,
    aadhaarDocUrl: data.aadhaarDocUrl || undefined,
    documentUrl: data.aadhaarDocUrl || undefined,
    panNumber: cleanPan || undefined,
    panDocUrl: data.panDocUrl || undefined,
    customSubmissions: data.customSubmissions ?? existing.customSubmissions,
    panVerified: false,
    bankVerified: Boolean(existing.bankVerified),
    submittedAt: new Date().toISOString(),
    rejectionReason: undefined,
    forceReverify: false,
  };

  const now = new Date();
  const [, , updated] = await prisma.$transaction([
    prisma.ekycRecord.updateMany({
      where: { userId: req.user!.id, isActive: true },
      data: { isActive: false, archivedAt: now },
    }),
    prisma.ekycRecord.create({
      data: {
        userId: req.user!.id,
        isActive: true,
        status: "PENDING_MANUAL_REVIEW",
        verificationMode: "manual",
        verifiedName: data.verifiedName.trim(),
        dob: data.dob || null,
        age: age || null,
        aadhaarNumber: data.aadhaarNumber ? data.aadhaarNumber.trim() : null,
        aadhaarLast4: data.aadhaarNumber ? data.aadhaarNumber.slice(-4) : null,
        aadhaarDocUrl: data.aadhaarDocUrl || null,
        panNumber: cleanPan || null,
        panDocUrl: data.panDocUrl || null,
        customSubmissions: data.customSubmissions
          ? (data.customSubmissions as import("../../generated/prisma/client").Prisma.InputJsonValue)
          : undefined,
      },
    }),
    prisma.user.update({
      where: { id: req.user!.id },
      data: {
        ekycData: ekycData as import("../../generated/prisma/client").Prisma.InputJsonValue,
      },
      include: { rbacRole: true },
    }),
  ]);

  const maskRules = await getEkycMaskRulesFromDb();
  res.json({ user: serializeUserForClient(updated, maskRules) });
});

router.post("/manual/resubmit-info", requireAuth, requirePortalPerm("user-portal-ekyc"), async (req, res) => {
  const data = z
    .object({
      additionalInfoText: z.string().optional().default(""),
      additionalInfoFileUrl: z.string().optional().default(""),
      additionalInfoItems: z
        .array(
          z.object({
            id: z.string().min(1),
            title: z.string().optional().default(""),
            type: z.enum(["file", "text"]).optional().default("text"),
            textValue: z.string().optional().default(""),
            fileUrl: z.string().optional().default(""),
          })
        )
        .optional()
        .default([]),
    })
    .parse(req.body);

  const items = data.additionalInfoItems || [];
  const summaryText =
    data.additionalInfoText.trim() ||
    items
      .filter((it) => it.textValue?.trim() || it.fileUrl?.trim())
      .map((it) =>
        it.type === "file"
          ? `${it.title || "Document"}: [Uploaded File]`
          : `${it.title || "Info"}: ${it.textValue?.trim() || ""}`
      )
      .join("\n");
  const primaryFileUrl =
    data.additionalInfoFileUrl.trim() ||
    items.find((it) => Boolean(it.fileUrl?.trim()))?.fileUrl?.trim() ||
    "";

  const existing = (req.user!.ekycData as Record<string, unknown> | null) || {};
  const prevManualReview = (existing.manualReview as Record<string, unknown> | null) || {};
  const nextManualReview = {
    ...prevManualReview,
    additionalInfoItems: items,
  };
  const ekycData = {
    ...existing,
    status: "PENDING_MANUAL_REVIEW",
    additionalInfoText: summaryText,
    additionalInfoFileUrl: primaryFileUrl,
    additionalInfoItems: items,
    manualReview: nextManualReview,
    resubmittedAt: new Date().toISOString(),
  };

  const [, updated] = await prisma.$transaction([
    prisma.ekycRecord.updateMany({
      where: { userId: req.user!.id, isActive: true },
      data: {
        status: "PENDING_MANUAL_REVIEW",
        additionalInfoText: summaryText,
        additionalInfoFileUrl: primaryFileUrl,
        manualReview: nextManualReview as import("../../generated/prisma/client").Prisma.InputJsonValue,
      },
    }),
    prisma.user.update({
      where: { id: req.user!.id },
      data: {
        ekycData: ekycData as import("../../generated/prisma/client").Prisma.InputJsonValue,
      },
      include: { rbacRole: true },
    }),
  ]);

  const maskRules = await getEkycMaskRulesFromDb();
  res.json({ user: serializeUserForClient(updated, maskRules) });
});

router.patch("/manual/:userId/review", requireAuth, requireAdminOrPerm("users-ekyc-action", "requests-ekyc-action"), async (req, res) => {
  const userId = String(req.params.userId);
  const data = z
    .object({
      decision: z.enum(["VERIFIED", "NEED_INFO", "REJECTED"]),
      agentEnteredName: z.string().optional().default(""),
      agentEnteredDob: z.string().optional().default(""),
      nameMatchedWithAccount: z.boolean().default(false),
      faceMatchedOnCall: z.boolean().default(false),
      aadhaarDocVerified: z.boolean().default(false),
      aadhaarSnapshotUrl: z.string().optional().default(""),
      panDocVerified: z.boolean().default(false),
      panSnapshotUrl: z.string().optional().default(""),
      profilePhotoUrl: z.string().optional().default(""),
      notes: z.string().optional().default(""),
      videoCallLink: z.string().optional().default(""),
      needInfoType: z.enum(["file", "text"]).optional().default("file"),
      needInfoDocument: z.string().optional().default(""),
      needInfoInstructions: z.string().optional().default(""),
      needInfoPrompt: z.string().optional().default(""),
      needInfoItems: z
        .array(
          z.object({
            id: z.string().min(1),
            type: z.enum(["file", "text"]).default("file"),
            title: z.string().optional().default(""),
            instructions: z.string().optional().default(""),
          })
        )
        .optional()
        .default([]),
      rejectionReason: z.string().optional().default(""),
      criteriaResults: z
        .array(
          z.object({
            id: z.string(),
            title: z.string(),
            checked: z.boolean(),
            comment: z.string().optional().default(""),
          })
        )
        .optional()
        .default([]),
    })
    .parse(req.body);

  const target = await prisma.user.findUnique({ where: { id: userId } });
  if (!target) {
    throw new AppError("User not found", 404);
  }

  const cashfreeCfg = await getCashfreeConfigFromDb();
  const existing = (target.ekycData as Record<string, unknown> | null) || {};
  const now = new Date();
  const expiresAt = new Date(now.getTime() + cashfreeCfg.ekycExpiryDays * 86400000);

  const effectiveDob = data.agentEnteredDob || (existing.dob as string) || "";
  const effectiveAge = effectiveDob ? calculateAgeFromDob(effectiveDob) : Number(existing.age || 0);
  const effectiveName = data.agentEnteredName || (existing.verifiedName as string) || "";

  const cleanedItems = (data.needInfoItems || [])
    .map((it) => ({
      id: it.id,
      type: it.type,
      title: it.title.trim(),
      instructions: it.instructions.trim(),
    }))
    .filter((it) => Boolean(it.title || it.instructions));

  const fallbackDoc = data.needInfoDocument.trim();
  const fallbackInstr = data.needInfoInstructions.trim();
  const normalizedNeedInfoItems =
    cleanedItems.length > 0
      ? cleanedItems
      : fallbackDoc || fallbackInstr || data.needInfoPrompt.trim()
      ? [
          {
            id: "ni-1",
            type: data.needInfoType,
            title: fallbackDoc || "Requested Information",
            instructions: fallbackInstr || data.needInfoPrompt.trim(),
          },
        ]
      : [];

  const needInfoDoc = normalizedNeedInfoItems[0]?.title || fallbackDoc;
  const needInfoInstr = normalizedNeedInfoItems[0]?.instructions || fallbackInstr;
  const needInfoCombinedPrompt =
    data.needInfoPrompt.trim() ||
    normalizedNeedInfoItems
      .map((it, idx) =>
        `${normalizedNeedInfoItems.length > 1 ? `${idx + 1}. ` : ""}${it.title}${it.instructions ? ` — ${it.instructions}` : ""}`
      )
      .join("\n");

  if (data.decision === "NEED_INFO" && normalizedNeedInfoItems.length === 0) {
    throw new AppError(
      "Please specify at least one requested document or information item and instructions for the user.",
      400
    );
  }

  const reviewerUser = req.user as typeof req.user & { rbacRole?: { name?: string } | null };
  const reviewedByName =
    `${req.user!.firstName} ${req.user!.lastName}`.trim() || req.user!.email;
  const reviewedByRole =
    reviewerUser.rbacRole?.name
      ? `${req.user!.role} (${reviewerUser.rbacRole.name})`
      : req.user!.role;

  const prevReview = existing.manualReview as { reviewHistory?: Record<string, unknown>[] } | undefined;
  const prevHistory = Array.isArray(prevReview?.reviewHistory) ? prevReview.reviewHistory : [];
  const currentRoundEntry = {
    round: prevHistory.length + 1,
    decision: data.decision,
    reviewedById: req.user!.id,
    reviewedByName,
    reviewedByEmail: req.user!.email,
    reviewedByRole,
    reviewedAt: now.toISOString(),
    notes: data.notes,
    needInfoType: data.decision === "NEED_INFO" ? (normalizedNeedInfoItems[0]?.type || data.needInfoType) : undefined,
    needInfoDocument: data.decision === "NEED_INFO" ? (needInfoDoc || undefined) : undefined,
    needInfoInstructions:
      data.decision === "NEED_INFO" ? (needInfoInstr || needInfoCombinedPrompt || undefined) : undefined,
    needInfoPrompt: data.decision === "NEED_INFO" ? needInfoCombinedPrompt : undefined,
    needInfoItems: data.decision === "NEED_INFO" ? normalizedNeedInfoItems : undefined,
    rejectionReason: data.decision === "REJECTED" ? data.rejectionReason : undefined,
    criteriaResults: data.criteriaResults,
  };

  const manualReview = {
    decision: data.decision,
    agentEnteredName: effectiveName,
    agentEnteredDob: effectiveDob,
    nameMatchedWithAccount: data.nameMatchedWithAccount,
    faceMatchedOnCall: data.faceMatchedOnCall,
    aadhaarDocVerified: data.aadhaarDocVerified,
    aadhaarSnapshotUrl: data.aadhaarSnapshotUrl,
    panDocVerified: data.panDocVerified,
    panSnapshotUrl: data.panSnapshotUrl,
    notes: data.notes,
    videoCallLink: data.videoCallLink || undefined,
    needInfoItems: data.decision === "NEED_INFO" ? normalizedNeedInfoItems : undefined,
    criteriaResults: data.criteriaResults,
    reviewedBy: req.user!.email,
    reviewedById: req.user!.id,
    reviewedByName,
    reviewedByEmail: req.user!.email,
    reviewedByRole,
    reviewedAt: now.toISOString(),
    reviewHistory: [...prevHistory, currentRoundEntry] as import("../../generated/prisma/client").Prisma.InputJsonValue,
  };

  const ekycData = {
    ...existing,
    status: data.decision,
    digilockerVerified: data.decision === "VERIFIED",
    verifiedName: effectiveName,
    dob: effectiveDob,
    age: effectiveAge,
    panVerified:
      data.decision === "VERIFIED" && (data.panDocVerified || Boolean(existing.panNumber)),
    photoUrl: data.profilePhotoUrl || (existing.photoUrl as string | undefined),
    verifiedAt:
      data.decision === "VERIFIED"
        ? now.toISOString()
        : (existing.verifiedAt as string | undefined),
    ekycExpiresAt:
      data.decision === "VERIFIED"
        ? expiresAt.toISOString()
        : (existing.ekycExpiresAt as string | undefined),
    forceReverify: false,
    needInfoType: data.decision === "NEED_INFO" ? (normalizedNeedInfoItems[0]?.type || data.needInfoType) : undefined,
    needInfoDocument: data.decision === "NEED_INFO" ? (needInfoDoc || undefined) : undefined,
    needInfoInstructions:
      data.decision === "NEED_INFO" ? (needInfoInstr || needInfoCombinedPrompt || undefined) : undefined,
    needInfoPrompt: data.decision === "NEED_INFO" ? needInfoCombinedPrompt : undefined,
    needInfoItems: data.decision === "NEED_INFO" ? normalizedNeedInfoItems : undefined,
    rejectionReason: data.decision === "REJECTED" ? data.rejectionReason : undefined,
    manualReview,
  };

  const [, updated] = await prisma.$transaction([
    prisma.ekycRecord.updateMany({
      where: { userId, isActive: true },
      data: {
        status: data.decision,
        verifiedName: effectiveName,
        dob: effectiveDob,
        age: effectiveAge,
        panVerified:
          data.decision === "VERIFIED" && Boolean(existing.panNumber) && data.panDocVerified,
        manualReview,
        ...(data.profilePhotoUrl ? { photoUrl: data.profilePhotoUrl } : {}),
        needInfoType: data.decision === "NEED_INFO" ? (normalizedNeedInfoItems[0]?.type || data.needInfoType) : null,
        needInfoPrompt: data.decision === "NEED_INFO" ? needInfoCombinedPrompt : null,
        rejectionReason: data.decision === "REJECTED" ? data.rejectionReason : null,
        verifiedAt: data.decision === "VERIFIED" ? now : undefined,
        expiresAt: data.decision === "VERIFIED" ? expiresAt : undefined,
      },
    }),
    prisma.user.update({
      where: { id: userId },
      data: {
        ekycData,
        ...(data.profilePhotoUrl ? { profilePhotoUrl: data.profilePhotoUrl } : {}),
      },
      include: { rbacRole: true },
    }),
  ]);

  const ekycPageUrl = `${getEmailSiteOrigin()}/ekyc`;
  sendEmail({
    to: target.email,
    subject: `RentZ eKYC Update — ${data.decision}`,
    html: renderRentzEmailHtml({
      title: `eKYC Verification ${data.decision === "VERIFIED" ? "Approved" : data.decision === "NEED_INFO" ? "Needs More Info" : "Rejected"}`,
      bodyHtml: `
        <p style="margin:0 0 12px;">Hi ${target.firstName || "there"},</p>
        <p style="margin:0 0 12px;">Your manual eKYC verification status is now <strong>${data.decision}</strong>.</p>
        ${
          data.decision === "NEED_INFO" && normalizedNeedInfoItems.length > 0
            ? `<p><strong>Additional Items Requested:</strong></p><ul>${normalizedNeedInfoItems
                .map(
                  (it) =>
                    `<li><strong>${it.title || "Requested Info"}</strong>${it.instructions ? ` — ${it.instructions}` : ""}</li>`
                )
                .join("")}</ul>`
            : ""
        }
        ${data.decision === "REJECTED" && data.rejectionReason ? `<p><strong>Reason:</strong> ${data.rejectionReason}</p>` : ""}
        ${buildEmailCtaHtml(ekycPageUrl, "Open eKYC Verification Page")}
      `,
    }),
    text: `Hi ${target.firstName || "there"}, your manual eKYC verification status is now ${data.decision}. Open your eKYC page: ${ekycPageUrl}\n\nThis is an auto-generated email — please do not reply. For any queries, contact support@rentz.live.`,
  }).catch(() => {});

  const viewerRole: ViewerRoleType =
    req.user!.role === "admin" ? "admin" : req.user!.role === "employee" ? "employee" : "user";
  const maskRules = viewerRole === "admin" ? undefined : await getEkycMaskRulesFromDb();
  res.json({ user: serializeUserWithOptions(updated, { viewerRole, maskRules }) });
});

router.patch(
  "/manual/:userId/sync-details",
  requireAuth,
  requireAdminOrPerm("users-ekyc-action", "requests-ekyc-action", "requests-provider-action"),
  async (req, res) => {
    const userId = String(req.params.userId);
    const data = z
      .object({
        firstName: z.string().optional(),
        lastName: z.string().optional(),
        phone: z.string().optional(),
        address: z.string().optional(),
        dob: z.string().optional(),
        aadhaarNumber: z.string().optional(),
        panNumber: z.string().optional(),
        verifiedName: z.string().optional(),
      })
      .parse(req.body || {});

    const target = await prisma.user.findUnique({ where: { id: userId } });
    if (!target) {
      throw new AppError("User not found", 404);
    }

    const existing = (target.ekycData as Record<string, unknown> | null) || {};
    const now = new Date();
    const nextFirstName =
      data.firstName !== undefined ? data.firstName.trim() : target.firstName;
    const nextLastName =
      data.lastName !== undefined ? data.lastName.trim() : target.lastName;
    const nextPhone = data.phone !== undefined ? data.phone.trim() : target.phone;
    const nextAddress =
      data.address !== undefined ? data.address.trim() : target.address;
    const nextVerifiedName =
      (data.verifiedName !== undefined
        ? data.verifiedName.trim()
        : `${nextFirstName} ${nextLastName}`.trim()) || (existing.verifiedName as string | undefined);
    const nextDob =
      data.dob !== undefined ? data.dob.trim() : (existing.dob as string | undefined);
    const nextAge = nextDob ? calculateAgeFromDob(nextDob) : (existing.age as number | undefined);
    const nextAadhaar =
      data.aadhaarNumber !== undefined
        ? data.aadhaarNumber.trim()
        : (existing.aadhaarNumber as string | undefined);
    const nextAadhaarLast4 = nextAadhaar
      ? nextAadhaar.slice(-4)
      : (existing.aadhaarLast4 as string | undefined);
    const nextPan =
      data.panNumber !== undefined
        ? data.panNumber.toUpperCase().trim()
        : (existing.panNumber as string | undefined);

    const reviewerUser = req.user as typeof req.user & { rbacRole?: { name?: string } | null };
    const reviewedByName =
      `${req.user!.firstName} ${req.user!.lastName}`.trim() || req.user!.email;
    const reviewedByRole =
      reviewerUser.rbacRole?.name
        ? `${req.user!.role} (${reviewerUser.rbacRole.name})`
        : req.user!.role;

    const prevReview =
      (existing.manualReview as { reviewHistory?: Record<string, unknown>[] } | undefined) || {};
    const prevHistory = Array.isArray(prevReview.reviewHistory) ? prevReview.reviewHistory : [];
    const updatedFieldsList = [
      data.firstName !== undefined || data.lastName !== undefined ? "Name" : "",
      data.phone !== undefined ? "Phone" : "",
      data.address !== undefined ? "Address" : "",
      data.dob !== undefined ? "DOB" : "",
      data.aadhaarNumber !== undefined ? "Aadhaar" : "",
      data.panNumber !== undefined ? "PAN" : "",
    ].filter(Boolean);

    const nextManualReview = {
      ...prevReview,
      agentEnteredName: nextVerifiedName || "",
      agentEnteredDob: nextDob || "",
      nameMatchedWithAccount: true,
      reviewHistory: [
        ...prevHistory,
        {
          round: prevHistory.length + 1,
          decision: "DETAILS_UPDATED_AS_PER_KYC",
          reviewedById: req.user!.id,
          reviewedByName,
          reviewedByEmail: req.user!.email,
          reviewedByRole,
          reviewedAt: now.toISOString(),
          notes: `Updated account/KYC fields as per KYC: ${updatedFieldsList.join(", ") || "Details"}`,
        },
      ] as import("../../generated/prisma/client").Prisma.InputJsonValue,
    };

    const nextEkycData = {
      ...existing,
      ...(nextVerifiedName !== undefined ? { verifiedName: nextVerifiedName } : {}),
      ...(nextDob !== undefined ? { dob: nextDob } : {}),
      ...(nextAge !== undefined ? { age: nextAge } : {}),
      ...(nextAadhaar !== undefined ? { aadhaarNumber: nextAadhaar, aadhaarLast4: nextAadhaarLast4 } : {}),
      ...(nextPan !== undefined ? { panNumber: nextPan } : {}),
      manualReview: nextManualReview,
    };

    const [, updated] = await prisma.$transaction([
      prisma.ekycRecord.updateMany({
        where: { userId, isActive: true },
        data: {
          ...(nextVerifiedName !== undefined ? { verifiedName: nextVerifiedName } : {}),
          ...(nextDob !== undefined ? { dob: nextDob } : {}),
          ...(nextAge !== undefined ? { age: nextAge } : {}),
          ...(nextAadhaar !== undefined ? { aadhaarNumber: nextAadhaar, aadhaarLast4: nextAadhaarLast4 } : {}),
          ...(nextPan !== undefined ? { panNumber: nextPan } : {}),
          manualReview: nextManualReview,
        },
      }),
      prisma.user.update({
        where: { id: userId },
        data: {
          firstName: nextFirstName,
          lastName: nextLastName,
          phone: nextPhone,
          address: nextAddress,
          ekycData: nextEkycData as import("../../generated/prisma/client").Prisma.InputJsonValue,
        },
        include: { rbacRole: true },
      }),
    ]);

    const viewerRole: ViewerRoleType =
      req.user!.role === "admin" ? "admin" : req.user!.role === "employee" ? "employee" : "user";
    const maskRules = viewerRole === "admin" ? undefined : await getEkycMaskRulesFromDb();
    res.json({ user: serializeUserWithOptions(updated, { viewerRole, maskRules }) });
  }
);

router.get("/my-history", requireAuth, requirePortalPerm("user-portal-ekyc"), async (req, res) => {
  const maskRules = await getEkycMaskRulesFromDb();
  const combinedRules = [...maskRules.customer, ...maskRules.lender];
  const panRule = combinedRules.find(
    (r) =>
      r.maskForUser &&
      (r.id.toLowerCase().includes("pan") || r.label.toLowerCase().includes("pan"))
  );
  const records = await prisma.ekycRecord.findMany({
    where: { userId: req.user!.id },
    orderBy: { createdAt: "desc" },
  });
  const nowMs = Date.now();
  const history = records.map((r) => {
    const manualReview = (r.manualReview as {
      needInfoDocument?: string;
      needInfoInstructions?: string;
      reviewHistory?: Array<{
        round?: number;
        decision?: string;
        reviewedAt?: string;
        needInfoDocument?: string;
        needInfoInstructions?: string;
        needInfoPrompt?: string;
        rejectionReason?: string;
      }>;
    } | null) || null;
    const rawRounds = Array.isArray(manualReview?.reviewHistory)
      ? manualReview!.reviewHistory
      : [];
    const reviewRounds = rawRounds.map((rd, idx) => ({
      round: rd.round || idx + 1,
      decision: rd.decision || "",
      reviewedAt: rd.reviewedAt || "",
      needInfoDocument: rd.needInfoDocument,
      needInfoInstructions: rd.needInfoInstructions,
      needInfoPrompt: rd.needInfoPrompt,
      rejectionReason: rd.rejectionReason,
    }));

    const isExpired =
      r.status === "VERIFIED" && r.expiresAt ? r.expiresAt.getTime() <= nowMs : false;

    let displayStatus:
      | "SUBMITTED"
      | "UNDER_REVIEW"
      | "INFO_NEEDED"
      | "REJECTED"
      | "REVOKED"
      | "EXPIRED"
      | "ACCEPTED" = "SUBMITTED";

    if (r.status === "REVOKED") {
      displayStatus = "REVOKED";
    } else if (isExpired) {
      displayStatus = "EXPIRED";
    } else if (r.status === "VERIFIED") {
      displayStatus = "ACCEPTED";
    } else if (r.status === "REJECTED") {
      displayStatus = "REJECTED";
    } else if (r.status === "NEED_INFO") {
      displayStatus = "INFO_NEEDED";
    } else if (r.status === "PENDING_MANUAL_REVIEW") {
      displayStatus =
        reviewRounds.length > 0 || Boolean(r.additionalInfoText || r.additionalInfoFileUrl)
          ? "UNDER_REVIEW"
          : "SUBMITTED";
    }

    const accepted: "ACCEPTED" | "NOT_ACCEPTED" | "PENDING" =
      r.status === "VERIFIED" || (r.status === "REVOKED" && Boolean(r.verifiedAt))
        ? "ACCEPTED"
        : r.status === "REJECTED"
        ? "NOT_ACCEPTED"
        : "PENDING";

    return {
      id: r.id,
      isActive: r.isActive,
      status: r.status,
      displayStatus,
      accepted,
      verificationMode: r.verificationMode,
      verifiedName: r.verifiedName,
      dob: r.dob,
      age: r.age,
      aadhaarLast4: r.aadhaarLast4 || (r.aadhaarNumber ? r.aadhaarNumber.slice(-4) : null),
      aadhaarDocUrl: r.aadhaarDocUrl,
      panNumber:
        r.panNumber && panRule
          ? applyMaskPattern(r.panNumber, panRule.maskFirstChars, panRule.maskLastChars)
          : r.panNumber,
      panDocUrl: r.panDocUrl,
      panVerified: r.panVerified,
      customSubmissions: r.customSubmissions
        ? maskCustomSubmissionsForUser(r.customSubmissions, "user", combinedRules)
        : null,
      needInfoType: r.needInfoType,
      needInfoDocument: manualReview?.needInfoDocument || null,
      needInfoInstructions: manualReview?.needInfoInstructions || null,
      needInfoPrompt: r.needInfoPrompt,
      needInfoItems: Array.isArray((manualReview as { needInfoItems?: unknown[] } | null)?.needInfoItems)
        ? ((manualReview as { needInfoItems: unknown[] }).needInfoItems)
        : undefined,
      additionalInfoText: r.additionalInfoText,
      additionalInfoFileUrl: r.additionalInfoFileUrl,
      additionalInfoItems: Array.isArray(
        (manualReview as { additionalInfoItems?: unknown[] } | null)?.additionalInfoItems
      )
        ? ((manualReview as { additionalInfoItems: unknown[] }).additionalInfoItems)
        : undefined,
      rejectionReason: r.rejectionReason,
      verifiedAt: r.verifiedAt?.toISOString() ?? null,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      archivedAt: r.archivedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      reviewRounds,
    };
  });

  res.json({ history });
});

router.get("/history/:userId", requireAuth, requireAdminOrPerm("users-list", "requests-ekyc", "users-ekyc-action"), async (req, res) => {
  const records = await prisma.ekycRecord.findMany({
    where: { userId: String(req.params.userId) },
    orderBy: { createdAt: "desc" },
  });
  if (req.user!.role === "admin") {
    res.json({ records });
    return;
  }
  const maskRules = await getEkycMaskRulesFromDb();
  const combinedRules = [...maskRules.customer, ...maskRules.lender];
  const panEmpRule = combinedRules.find(
    (r) =>
      r.maskForEmployee &&
      (r.id.toLowerCase().includes("pan") || r.label.toLowerCase().includes("pan"))
  );
  const aadhaarEmpRule = combinedRules.find(
    (r) =>
      r.maskForEmployee &&
      (r.id.toLowerCase().includes("aadhaar") || r.label.toLowerCase().includes("aadhaar"))
  );
  res.json({
    records: records.map((r) => ({
      ...r,
      aadhaarNumber:
        r.aadhaarNumber && aadhaarEmpRule
          ? applyMaskPattern(r.aadhaarNumber, aadhaarEmpRule.maskFirstChars, aadhaarEmpRule.maskLastChars)
          : r.aadhaarNumber,
      panNumber:
        r.panNumber && panEmpRule
          ? applyMaskPattern(r.panNumber, panEmpRule.maskFirstChars, panEmpRule.maskLastChars)
          : r.panNumber,
      customSubmissions: r.customSubmissions
        ? maskCustomSubmissionsForUser(r.customSubmissions, "employee", combinedRules)
        : r.customSubmissions,
    })),
  });
});

router.post("/digilocker/init", requireAuth, requirePortalPerm("user-portal-ekyc", "lender-portal-kyc"), async (req, res) => {
  const { redirectUrl: rawRedirect } = z
    .object({
      redirectUrl: z.string().optional(),
    })
    .parse(req.body || {});
  const redirectUrl = rawRedirect || `${getEmailSiteOrigin()}/ekyc`;

  const verificationId = `RZ_DL_${req.user!.id}_${Date.now()}`;
  const result = await initCashfreeDigiLocker({ verificationId, redirectUrl });
  res.json(result);
});

router.post("/digilocker/complete", requireAuth, requirePortalPerm("user-portal-ekyc", "lender-portal-kyc"), async (req, res) => {
  const { verificationId, scope } = z
    .object({
      verificationId: z.string().min(1),
      scope: z.enum(["customer", "lender"]).optional().default("customer"),
    })
    .parse(req.body);

  const aadhaar = await fetchCashfreeDigiLockerAadhaar(verificationId);
  const cashfreeCfg = await getCashfreeConfigFromDb();
  const existing = (req.user!.ekycData as Record<string, unknown> | null) || {};
  const now = new Date();
  const expiresAt = new Date(now.getTime() + cashfreeCfg.ekycExpiryDays * 86400000);

  if (scope === "lender") {
    const updated = await prisma.user.update({
      where: { id: req.user!.id },
      data: {
        ekycData: {
          ...existing,
          lenderDigilockerVerified: true,
          lenderVerifiedName: aadhaar.verifiedName,
          lenderAadhaarLast4: aadhaar.aadhaarLast4,
          lenderVerificationId: verificationId,
        } as import("../../generated/prisma/client").Prisma.InputJsonValue,
      },
      include: { rbacRole: true },
    });
    const maskRules = await getEkycMaskRulesFromDb();
    res.json({ user: serializeUserForClient(updated, maskRules) });
    return;
  }

  const ekycData = {
    ...existing,
    status: "VERIFIED",
    digilockerVerified: true,
    verifiedName: aadhaar.verifiedName,
    dob: aadhaar.dob,
    age: aadhaar.age,
    aadhaarLast4: aadhaar.aadhaarLast4,
    photoUrl: aadhaar.photoUrl || (existing.photoUrl as string | undefined) || "",
    panVerified: Boolean(existing.panVerified),
    bankVerified: Boolean(existing.bankVerified),
    verificationId,
    verifiedAt: now.toISOString(),
    ekycExpiresAt: expiresAt.toISOString(),
    forceReverify: false,
  };

  const [, , updated] = await prisma.$transaction([
    prisma.ekycRecord.updateMany({
      where: { userId: req.user!.id, isActive: true },
      data: { isActive: false, archivedAt: now },
    }),
    prisma.ekycRecord.create({
      data: {
        userId: req.user!.id,
        isActive: true,
        status: "VERIFIED",
        verificationMode: "automatic",
        verifiedName: aadhaar.verifiedName,
        dob: aadhaar.dob,
        age: aadhaar.age,
        aadhaarLast4: aadhaar.aadhaarLast4,
        photoUrl: aadhaar.photoUrl || (existing.photoUrl as string | undefined) || null,
        panVerified: Boolean(existing.panVerified),
        verifiedAt: now,
        expiresAt,
      },
    }),
    prisma.user.update({
      where: { id: req.user!.id },
      data: {
        ekycData: ekycData as import("../../generated/prisma/client").Prisma.InputJsonValue,
      },
      include: { rbacRole: true },
    }),
  ]);

  const maskRules = await getEkycMaskRulesFromDb();
  res.json({ user: serializeUserForClient(updated, maskRules) });
});

router.post("/pan/verify", requireAuth, requirePortalPerm("user-portal-ekyc", "lender-portal-kyc"), async (req, res) => {
  const data = z
    .object({
      panNumber: z
        .string()
        .regex(/^[A-Za-z]{5}[0-9]{4}[A-Za-z]$/, "Invalid PAN format (e.g. ABCDE1234F)"),
      name: z.string().min(2),
      scope: z.enum(["customer", "lender"]).optional().default("customer"),
    })
    .parse(req.body);

  const existing = (req.user!.ekycData as Record<string, unknown> | null) || {};
  const isDlVerified =
    data.scope === "lender"
      ? Boolean(existing.lenderDigilockerVerified)
      : Boolean(existing.digilockerVerified);
  if (!isDlVerified) {
    throw new AppError("Complete DigiLocker Aadhaar eKYC first.", 400);
  }
  if (data.scope === "customer" && typeof existing.age === "number" && existing.age < 18) {
    throw new AppError("PAN verification is available for users aged 18+.", 400);
  }

  const cashfreeCfg = await getCashfreeConfigFromDb();
  const verified =
    (cashfreeCfg.ekycMode === "manual" && cashfreeCfg.lenderEkycMode === "manual") &&
    (!cashfreeCfg.clientId || !cashfreeCfg.clientSecret)
      ? {
          verified: true,
          registeredName: data.name.trim(),
          panNumber: data.panNumber.toUpperCase().trim(),
        }
      : await verifyCashfreePan(data);

  if (data.scope === "lender") {
    const updated = await prisma.user.update({
      where: { id: req.user!.id },
      data: {
        ekycData: {
          ...existing,
          lenderPanNumber: verified.panNumber,
          lenderPanVerified: true,
          lenderPanRegisteredName: verified.registeredName,
        } as import("../../generated/prisma/client").Prisma.InputJsonValue,
      },
      include: { rbacRole: true },
    });
    const maskRules = await getEkycMaskRulesFromDb();
    res.json({ user: serializeUserForClient(updated, maskRules) });
    return;
  }

  const ekycData = {
    ...existing,
    panNumber: verified.panNumber,
    panVerified: true,
    panRegisteredName: verified.registeredName,
  };

  const [, updated] = await prisma.$transaction([
    prisma.ekycRecord.updateMany({
      where: { userId: req.user!.id, isActive: true },
      data: {
        panNumber: verified.panNumber,
        panVerified: true,
      },
    }),
    prisma.user.update({
      where: { id: req.user!.id },
      data: {
        ekycData: ekycData as import("../../generated/prisma/client").Prisma.InputJsonValue,
      },
      include: { rbacRole: true },
    }),
  ]);

  const maskRules = await getEkycMaskRulesFromDb();
  res.json({ user: serializeUserForClient(updated, maskRules) });
});

router.post("/bank/verify", requireAuth, requirePortalPerm("user-portal-ekyc", "lender-portal-kyc"), async (req, res) => {
  const data = z
    .object({
      accountNumber: z.string().min(6).max(24),
      ifsc: z
        .string()
        .regex(/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/, "Invalid IFSC code (e.g. HDFC0001234)"),
      name: z.string().min(2),
    })
    .parse(req.body);

  const existing = (req.user!.ekycData as Record<string, unknown> | null) || {};
  const cashfreeCfg = await getCashfreeConfigFromDb();
  const verified =
    cashfreeCfg.ekycMode === "manual" && (!cashfreeCfg.clientId || !cashfreeCfg.clientSecret)
      ? {
          verified: true,
          nameAtBank: data.name.trim(),
          accountLast4: data.accountNumber.slice(-4),
          ifsc: data.ifsc.toUpperCase().trim(),
        }
      : await verifyCashfreeBank(data);

  const ekycData = {
    ...existing,
    bankVerified: true,
    bankAccountLast4: verified.accountLast4,
    bankIfsc: verified.ifsc,
    bankAccountName: verified.nameAtBank,
  };

  const updated = await prisma.user.update({
    where: { id: req.user!.id },
    data: { ekycData },
    include: { rbacRole: true },
  });

  const maskRules = await getEkycMaskRulesFromDb();
  res.json({ user: serializeUserForClient(updated, maskRules) });
});

router.post(
  "/send-meeting-invite",
  requireAuth,
  requireAdminOrPerm(
    "users-ekyc",
    "users-ekyc-review",
    "requests-provider",
    "requests-provider-action",
    "orders-verifications"
  ),
  async (req, res) => {
    const data = z
      .object({
        userId: z.string().min(1),
        targetType: z.enum(["customer", "lender", "order"]).default("customer"),
        requestId: z.string().optional(),
        meetingLink: z.string().url("Please enter a valid meeting URL (e.g. https://meet.google.com/...)"),
        timing: z.string().min(2, "Please specify the scheduled date and time."),
        documentsNeeded: z.string().min(2, "Please list the documents required for verification."),
        instructions: z.string().min(2, "Please provide instructions for the verification call."),
      })
      .parse(req.body);

    const user = await prisma.user.findUnique({ where: { id: data.userId } });
    if (!user) {
      throw new AppError("User not found.", 404);
    }

    const existingEkyc = (user.ekycData as Record<string, unknown> | null) || {};
    const nextEkycData = {
      ...existingEkyc,
      ...(data.targetType === "lender"
        ? {
            lenderVideoCallLink: data.meetingLink.trim(),
            lenderMeetingTiming: data.timing.trim(),
            lenderMeetingDocumentsNeeded: data.documentsNeeded.trim(),
            lenderMeetingInstructions: data.instructions.trim(),
            lenderMeetingInvitedAt: new Date().toISOString(),
          }
        : {
            videoCallLink: data.meetingLink.trim(),
            meetingTiming: data.timing.trim(),
            meetingDocumentsNeeded: data.documentsNeeded.trim(),
            meetingInstructions: data.instructions.trim(),
            meetingInvitedAt: new Date().toISOString(),
          }),
    };

    await prisma.user.update({
      where: { id: user.id },
      data: { ekycData: nextEkycData },
    });

    if (data.targetType === "order" && data.requestId) {
      const rental = await prisma.rentalRequest.findUnique({
        where: { id: data.requestId },
      });
      if (rental) {
        const rev = (rental.adminKycReview as Record<string, unknown> | null) || {};
        await prisma.rentalRequest.update({
          where: { id: rental.id },
          data: {
            adminKycReview: {
              ...rev,
              videoCallLink: data.meetingLink.trim(),
            },
          },
        });
      }
    }

    const kycTypeLabel =
      data.targetType === "lender"
        ? "Lender Partner eKYC"
        : data.targetType === "order"
        ? `Order Verification (${data.requestId || "Rental"})`
        : "Customer Account eKYC";

    const recipientName = `${user.firstName} ${user.lastName}`.trim() || "User";
    const portalPath =
      data.targetType === "lender"
        ? "/lender/kyc"
        : data.targetType === "order"
        ? data.requestId
          ? `/dashboard/my-rentals?tab=pending&requestId=${encodeURIComponent(data.requestId)}`
          : "/dashboard/my-rentals"
        : "/ekyc";

    const emailRes = await sendVerificationMeetingInviteEmail({
      to: user.email,
      recipientName,
      kycTypeLabel,
      meetingLink: data.meetingLink.trim(),
      timing: data.timing.trim(),
      documentsNeeded: data.documentsNeeded.trim(),
      instructions: data.instructions.trim(),
      portalPath,
    });

    if (!emailRes.sent) {
      throw new AppError(
        emailRes.reason || "Meeting link saved, but failed to send invitation email. Check Zoho SMTP settings.",
        500
      );
    }

    res.json({
      ok: true,
      message: `Meeting invitation sent to ${user.email}.`,
    });
  }
);

export default router;
