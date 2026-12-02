import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { serializeUser } from "../utils/serializers";
import {
  fetchCashfreeDigiLockerAadhaar,
  getCashfreeConfigFromDb,
  initCashfreeDigiLocker,
  verifyCashfreeBank,
  verifyCashfreePan,
} from "../services/cashfree.service";

const router = Router();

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
  const { verificationId } = z
    .object({
      verificationId: z.string().min(1),
    })
    .parse(req.body);

  const aadhaar = await fetchCashfreeDigiLockerAadhaar(verificationId);
  const cashfreeCfg = await getCashfreeConfigFromDb();
  const existing = (req.user!.ekycData as Record<string, unknown> | null) || {};
  const now = new Date();
  const expiresAt = new Date(now.getTime() + cashfreeCfg.ekycExpiryDays * 86400000);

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

  const updated = await prisma.user.update({
    where: { id: req.user!.id },
    data: { ekycData },
  });

  res.json({ user: serializeUser(updated) });
});

router.post("/pan/verify", requireAuth, async (req, res) => {
  const data = z
    .object({
      panNumber: z
        .string()
        .regex(/^[A-Za-z]{5}[0-9]{4}[A-Za-z]$/, "Invalid PAN format (e.g. ABCDE1234F)"),
      name: z.string().min(2),
    })
    .parse(req.body);

  const existing = (req.user!.ekycData as Record<string, unknown> | null) || {};
  if (!existing.digilockerVerified) {
    throw new AppError("Complete DigiLocker Aadhaar eKYC first.", 400);
  }
  if (typeof existing.age === "number" && existing.age < 18) {
    throw new AppError("PAN verification is available for users aged 18+.", 400);
  }

  const verified = await verifyCashfreePan(data);

  const ekycData = {
    ...existing,
    panNumber: verified.panNumber,
    panVerified: true,
    panRegisteredName: verified.registeredName,
  };

  const updated = await prisma.user.update({
    where: { id: req.user!.id },
    data: { ekycData },
  });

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
  const verified = await verifyCashfreeBank(data);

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
  });

  res.json({ user: serializeUser(updated) });
});

export default router;
