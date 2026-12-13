import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireAdminOrPerm } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { serializeUser } from "../utils/serializers";
import {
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

router.post("/manual/submit", requireAuth, async (req, res) => {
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

  res.json({ user: serializeUser(updated) });
});

router.post("/manual/resubmit-info", requireAuth, async (req, res) => {
  const data = z
    .object({
      additionalInfoText: z.string().optional().default(""),
      additionalInfoFileUrl: z.string().optional().default(""),
    })
    .parse(req.body);

  const existing = (req.user!.ekycData as Record<string, unknown> | null) || {};
  const ekycData = {
    ...existing,
    status: "PENDING_MANUAL_REVIEW",
    additionalInfoText: data.additionalInfoText,
    additionalInfoFileUrl: data.additionalInfoFileUrl,
    resubmittedAt: new Date().toISOString(),
  };

  const [, updated] = await prisma.$transaction([
    prisma.ekycRecord.updateMany({
      where: { userId: req.user!.id, isActive: true },
      data: {
        status: "PENDING_MANUAL_REVIEW",
        additionalInfoText: data.additionalInfoText,
        additionalInfoFileUrl: data.additionalInfoFileUrl,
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

  res.json({ user: serializeUser(updated) });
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
      needInfoType: z.enum(["file", "text"]).optional().default("text"),
      needInfoPrompt: z.string().optional().default(""),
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
    needInfoType: data.decision === "NEED_INFO" ? data.needInfoType : undefined,
    needInfoPrompt: data.decision === "NEED_INFO" ? data.needInfoPrompt : undefined,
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
      data.decision === "VERIFIED" && Boolean(existing.panNumber) && data.panDocVerified,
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
    needInfoType: data.decision === "NEED_INFO" ? data.needInfoType : undefined,
    needInfoPrompt: data.decision === "NEED_INFO" ? data.needInfoPrompt : undefined,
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
        needInfoType: data.decision === "NEED_INFO" ? data.needInfoType : null,
        needInfoPrompt: data.decision === "NEED_INFO" ? data.needInfoPrompt : null,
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

  sendEmail({
    to: target.email,
    subject: `RentZ eKYC Update — ${data.decision}`,
    html: renderRentzEmailHtml({
      title: `eKYC Verification ${data.decision === "VERIFIED" ? "Approved" : data.decision === "NEED_INFO" ? "Needs More Info" : "Rejected"}`,
      bodyHtml: `
        <p style="margin:0 0 12px;">Hi ${target.firstName || "there"},</p>
        <p style="margin:0 0 12px;">Your manual eKYC verification status is now <strong>${data.decision}</strong>.</p>
        ${data.decision === "NEED_INFO" && data.needInfoPrompt ? `<p><strong>Requested Info:</strong> ${data.needInfoPrompt}</p>` : ""}
        ${data.decision === "REJECTED" && data.rejectionReason ? `<p><strong>Reason:</strong> ${data.rejectionReason}</p>` : ""}
      `,
    }),
  }).catch(() => {});

  res.json({ user: serializeUser(updated) });
});

router.get("/history/:userId", requireAuth, requireAdminOrPerm("users-list", "requests-ekyc", "users-ekyc-action"), async (req, res) => {
  const records = await prisma.ekycRecord.findMany({
    where: { userId: String(req.params.userId) },
    orderBy: { createdAt: "desc" },
  });
  res.json({ records });
});

router.post("/digilocker/init", requireAuth, async (req, res) => {
  const { redirectUrl } = z
    .object({
      redirectUrl: z.string().optional().default("http://localhost:3000/ekyc"),
    })
    .parse(req.body || {});

  const verificationId = `RZ_DL_${req.user!.id}_${Date.now()}`;
  const result = await initCashfreeDigiLocker({ verificationId, redirectUrl });
  res.json(result);
});

router.post("/digilocker/complete", requireAuth, async (req, res) => {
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
    res.json({ user: serializeUser(updated) });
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

  res.json({ user: serializeUser(updated) });
});

router.post("/pan/verify", requireAuth, async (req, res) => {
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
    res.json({ user: serializeUser(updated) });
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

  res.json({ user: serializeUser(updated) });
});

router.post("/bank/verify", requireAuth, async (req, res) => {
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

  res.json({ user: serializeUser(updated) });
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
            lenderMeetingInvitedAt: new Date().toISOString(),
          }
        : {
            videoCallLink: data.meetingLink.trim(),
            meetingTiming: data.timing.trim(),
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
    const emailRes = await sendVerificationMeetingInviteEmail({
      to: user.email,
      recipientName,
      kycTypeLabel,
      meetingLink: data.meetingLink.trim(),
      timing: data.timing.trim(),
      documentsNeeded: data.documentsNeeded.trim(),
      instructions: data.instructions.trim(),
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
