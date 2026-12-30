import crypto from "crypto";
import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { env } from "../config/env";
import {
  createDeviceSession,
  generateRefreshToken,
  hashRefreshToken,
  hydrateUserRolePermissions,
  requireAuth,
  signAccessToken,
} from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { getEkycMaskRulesFromDb, serializeUserForClient } from "../utils/serializers";
import {
  sendPasswordResetEmail,
  sendVerificationOtpEmail,
  sendWelcomeEmail,
} from "../services/email.service";
import { hashSetupToken } from "../services/onboarding.service";
import { sendSms } from "../services/sms.service";

interface OtpEntry {
  code: string;
  expiresAt: number;
  attempts: number;
}

const passwordResetCodes = new Map<string, OtpEntry>();
const registrationOtpCodes = new Map<string, OtpEntry>();
const mobileOtpCodes = new Map<string, OtpEntry>();

interface RotatedRefreshResult {
  payload: {
    user: ReturnType<typeof serializeUserForClient>;
    token: string;
    accessToken: string;
    refreshToken: string;
    sessionId: string;
    expiresAt: string;
  };
  validUntil: number;
}
const recentlyRotatedRefreshCache = new Map<string, RotatedRefreshResult>();

function verifyOtpConstantTime(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const router = Router();

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().optional(),
  deviceName: z.string().optional(),
});

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6).optional(),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  phone: z.string().min(5),
  address: z.string().optional().default(""),
  status: z.enum(["Student", "Employed", "Self-Employed", "Other"]).default("Employed"),
  gender: z.enum(["Male", "Female", "Other"]).default("Other"),
  role: z.enum(["renter", "owner"]).default("renter"),
  termsAccepted: z.boolean().optional(),
  deviceName: z.string().optional(),
});

router.post("/login", async (req, res) => {
  const { email, password, deviceName } = loginSchema.parse(req.body);
  const normalizedEmail = email.toLowerCase().trim();

  if (!password) {
    throw new AppError("Password is required", 400);
  }

  const user = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    include: { rbacRole: true },
  });
  if (!user) {
    throw new AppError(
      "No account found with this email address. Please check your email or register.",
      401
    );
  }
  if (!user.passwordHash) {
    throw new AppError(
      "This account uses Mobile OTP or Google Sign-In. Please sign in with OTP or Google, or use Forgot Password to set a password.",
      401
    );
  }

  if (!user.isActive || user.deletedAt) {
    throw new AppError("Account is deactivated. Contact support.", 403);
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    throw new AppError("Incorrect password. Please try again or use Forgot Password.", 401);
  }

  await hydrateUserRolePermissions(user);
  const tokens = await createDeviceSession(user, req, deviceName);
  res.json({
    user: serializeUserForClient(user),
    token: tokens.accessToken,
    ...tokens,
  });
});

router.post("/emp-login", async (req, res) => {
  const { email, password, deviceName } = loginSchema.parse(req.body);
  const normalizedEmail = email.toLowerCase().trim();

  if (!password) {
    throw new AppError("Password is required", 400);
  }

  const user = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    include: { rbacRole: true },
  });
  if (!user || !user.passwordHash) {
    throw new AppError("Invalid employee email or password", 401);
  }
  if (user.role !== "employee" && user.role !== "admin") {
    throw new AppError("Access denied: Employee or Admin account required.", 403);
  }
  if (!user.isActive || user.deletedAt) {
    throw new AppError("Account is deactivated. Contact administrator.", 403);
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    throw new AppError("Invalid employee email or password", 401);
  }

  await hydrateUserRolePermissions(user);
  const tokens = await createDeviceSession(user, req, deviceName);
  res.json({
    user: serializeUserForClient(user),
    token: tokens.accessToken,
    ...tokens,
  });
});

router.post("/google", async (req, res) => {
  const { code, idToken, accessToken, deviceName } = z
    .object({
      code: z.string().optional(),
      idToken: z.string().optional(),
      accessToken: z.string().optional(),
      deviceName: z.string().optional(),
    })
    .parse(req.body || {});

  const authRow = await prisma.platformConfig.findUnique({
    where: { key: "google_auth_config" },
  });
  const authCfg = authRow?.value as
    | { enabled?: boolean; clientId?: string; clientSecret?: string }
    | undefined;

  if (authCfg && authCfg.enabled === false) {
    throw new AppError("Google Sign-In is currently disabled.", 403);
  }
  const googleClientId = (authCfg?.clientId || "").trim();
  const googleClientSecret = (authCfg?.clientSecret || "").trim();

  if (!googleClientId) {
    throw new AppError(
      "Google Sign-In Client ID is not configured on the server. Set it in Admin Panel → Google Sign-In.",
      500
    );
  }
  if (code && !googleClientSecret) {
    throw new AppError(
      "Google Sign-In Client Secret is not configured on the server. Set it in Admin Panel → Google Sign-In.",
      500
    );
  }

  let resolvedAccessToken = accessToken || "";
  let resolvedIdToken = idToken || "";

  if (code) {
    const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: googleClientId,
        client_secret: googleClientSecret,
        redirect_uri: "postmessage",
        grant_type: "authorization_code",
      }),
    });
    const tokenData = (await tokenResp.json().catch(() => ({}))) as {
      access_token?: string;
      id_token?: string;
      error_description?: string;
    };
    if (!tokenResp.ok || (!tokenData.access_token && !tokenData.id_token)) {
      throw new AppError(
        tokenData.error_description || "Failed to exchange Google authorization code.",
        401
      );
    }
    resolvedAccessToken = tokenData.access_token || "";
    resolvedIdToken = tokenData.id_token || "";
  }

  let googleEmail = "";
  let firstName = "";
  let lastName = "";

  if (resolvedAccessToken) {
    const userInfoResp = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${resolvedAccessToken}` },
    });
    const info = (await userInfoResp.json().catch(() => ({}))) as {
      email?: string;
      email_verified?: boolean;
      given_name?: string;
      family_name?: string;
      name?: string;
    };
    if (!userInfoResp.ok || !info.email || info.email_verified === false) {
      throw new AppError("Could not verify your Google email address.", 401);
    }
    googleEmail = info.email.toLowerCase().trim();
    firstName = info.given_name || info.name?.split(" ")[0] || "RentZ";
    lastName = info.family_name || info.name?.split(" ").slice(1).join(" ") || "";
  } else if (resolvedIdToken) {
    const infoResp = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(resolvedIdToken)}`
    );
    const info = (await infoResp.json().catch(() => ({}))) as {
      aud?: string;
      email?: string;
      email_verified?: string | boolean;
      given_name?: string;
      family_name?: string;
      name?: string;
    };
    if (
      !infoResp.ok ||
      info.aud !== googleClientId ||
      !info.email ||
      info.email_verified === false ||
      info.email_verified === "false"
    ) {
      throw new AppError("Invalid or unverified Google ID token.", 401);
    }
    googleEmail = info.email.toLowerCase().trim();
    firstName = info.given_name || info.name?.split(" ")[0] || "RentZ";
    lastName = info.family_name || info.name?.split(" ").slice(1).join(" ") || "";
  } else {
    throw new AppError("Google authorization code or token is required.", 400);
  }

  let user = await prisma.user.findUnique({
    where: { email: googleEmail },
    include: { rbacRole: true },
  });

  if (!user) {
    user = await prisma.user.create({
      data: {
        id: `user-${Date.now()}`,
        email: googleEmail,
        firstName: firstName.trim() || "RentZ",
        lastName: lastName.trim(),
        phone: "",
        address: "",
        status: "Employed",
        gender: "Other",
        role: "renter",
        isEmailVerified: true,
        isActive: true,
        termsAccepted: true,
        termsAcceptedAt: new Date(),
        ownerKycStatus: "NOT_APPLIED",
        kycDocuments: [],
      },
      include: { rbacRole: true },
    });
    sendWelcomeEmail(user.email, `${user.firstName} ${user.lastName}`.trim()).catch(() => {});
  }

  if (!user.isActive || user.deletedAt) {
    throw new AppError("Your account is deactivated. Please contact support.", 403);
  }

  await hydrateUserRolePermissions(user);
  const tokens = await createDeviceSession(user, req, deviceName);
  res.json({
    user: serializeUserForClient(user),
    token: tokens.accessToken,
    ...tokens,
  });
});

router.post("/register", async (req, res) => {
  const data = registerSchema.parse(req.body);
  if (!data.termsAccepted) {
    throw new AppError("Please accept the Terms & Conditions to register.", 400);
  }
  const normalizedEmail = data.email.toLowerCase().trim();

  const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (existing) {
    throw new AppError(
      "An account with this email is already registered. Please try logging in instead.",
      409
    );
  }

  const cleanPhone = data.phone.trim();
  const phoneDigits = cleanPhone.replace(/\D/g, "");
  if (cleanPhone) {
    const existingPhoneUser = await prisma.user.findFirst({
      where: {
        deletedAt: null,
        OR: [
          { phone: cleanPhone },
          ...(phoneDigits.length >= 10
            ? [{ phone: { endsWith: phoneDigits.slice(-10) } }]
            : []),
        ],
      },
      select: { id: true },
    });
    if (existingPhoneUser) {
      throw new AppError(
        "This phone number is already registered. Please try logging in instead.",
        409
      );
    }
  }

  const passwordHash = data.password ? await bcrypt.hash(data.password, 10) : null;
  const user = await prisma.user.create({
    data: {
      id: `user-${Date.now()}`,
      email: normalizedEmail,
      passwordHash,
      firstName: data.firstName,
      lastName: data.lastName,
      phone: data.phone,
      address: data.address,
      status: data.status,
      gender: data.gender,
      role: data.role,
      isEmailVerified: true,
      isActive: true,
      termsAccepted: true,
      termsAcceptedAt: new Date(),
      ownerKycStatus: "NOT_APPLIED",
      kycDocuments: [],
    },
  });

  // Fire-and-forget welcome email via Zoho SMTP (if configured in DB)
  sendWelcomeEmail(user.email, `${user.firstName} ${user.lastName}`).catch(() => {});

  const userWithRole = await hydrateUserRolePermissions(user);
  const tokens = await createDeviceSession(userWithRole, req, data.deviceName);
  res.status(201).json({
    user: serializeUserForClient(userWithRole),
    token: tokens.accessToken,
    ...tokens,
  });
});

router.post("/refresh", async (req, res) => {
  const { refreshToken } = z.object({ refreshToken: z.string().min(1) }).parse(req.body);
  const tokenHash = hashRefreshToken(refreshToken);

  const nowMs = Date.now();
  for (const [k, v] of recentlyRotatedRefreshCache.entries()) {
    if (v.validUntil < nowMs) recentlyRotatedRefreshCache.delete(k);
  }
  const cachedRotation = recentlyRotatedRefreshCache.get(tokenHash);
  if (cachedRotation && cachedRotation.validUntil >= nowMs) {
    res.json(cachedRotation.payload);
    return;
  }

  const session = await prisma.session.findUnique({
    where: { refreshTokenHash: tokenHash },
    include: { user: { include: { rbacRole: true } } },
  });

  const now = new Date();
  const inactivityMs = env.INACTIVITY_TIMEOUT_DAYS * 24 * 60 * 60 * 1000;

  if (!session || session.revokedAt !== null || session.expiresAt < now) {
    throw new AppError("Invalid or expired refresh token", 401);
  }

  if (nowMs - session.lastUsedAt.getTime() > inactivityMs) {
    await prisma.session.update({
      where: { id: session.id },
      data: { revokedAt: now },
    });
    throw new AppError(
      "Session expired due to 7 days of inactivity. Please sign in again.",
      401
    );
  }

  if (!session.user.isActive || session.user.deletedAt) {
    throw new AppError("Account is deactivated", 403);
  }

  const newRefreshToken = generateRefreshToken();
  const newRefreshTokenHash = hashRefreshToken(newRefreshToken);
  const newExpiresAt = new Date(nowMs + inactivityMs);

  await prisma.session.update({
    where: { id: session.id },
    data: {
      refreshTokenHash: newRefreshTokenHash,
      expiresAt: newExpiresAt,
      lastUsedAt: now,
    },
  });

  await hydrateUserRolePermissions(session.user);
  const accessToken = signAccessToken(session.user, session.id);

  const responsePayload = {
    user: serializeUserForClient(session.user),
    token: accessToken,
    accessToken,
    refreshToken: newRefreshToken,
    sessionId: session.id,
    expiresAt: newExpiresAt.toISOString(),
  };

  recentlyRotatedRefreshCache.set(tokenHash, {
    payload: responsePayload,
    validUntil: nowMs + 45 * 1000,
  });

  res.json(responsePayload);
});

router.post("/logout", requireAuth, async (req, res) => {
  if (req.sessionId) {
    await prisma.session.updateMany({
      where: { id: req.sessionId, userId: req.user!.id },
      data: { revokedAt: new Date() },
    });
  }
  res.json({ success: true });
});

router.post("/logout-all", requireAuth, async (req, res) => {
  await prisma.session.updateMany({
    where: { userId: req.user!.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  res.json({ success: true });
});

router.get("/sessions", requireAuth, async (req, res) => {
  const sessions = await prisma.session.findMany({
    where: {
      userId: req.user!.id,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { lastUsedAt: "desc" },
    select: {
      id: true,
      deviceName: true,
      ipAddress: true,
      lastUsedAt: true,
      createdAt: true,
      expiresAt: true,
    },
  });

  res.json({
    sessions: sessions.map((s) => ({
      ...s,
      isCurrent: s.id === req.sessionId,
      lastUsedAt: s.lastUsedAt.toISOString(),
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
    })),
  });
});

router.delete("/sessions/:sessionId", requireAuth, async (req, res) => {
  const sessionId = String(req.params.sessionId);
  await prisma.session.updateMany({
    where: { id: sessionId, userId: req.user!.id },
    data: { revokedAt: new Date() },
  });
  res.json({ success: true });
});

function parsePhoneWithCountryCode(rawPhone: string) {
  const trimmed = rawPhone.trim();
  const match = trimmed.match(/^(\+\d{1,4})\s*(.+)$/);
  const dialCode = match ? match[1] : "+91";
  const nationalPart = match ? match[2] : trimmed;
  const nationalDigits = nationalPart.replace(/\D/g, "");
  if (nationalDigits.length < 6 || nationalDigits.length > 15) {
    throw new AppError("Please enter a valid mobile number.", 400);
  }
  return {
    dialCode,
    nationalDigits,
    normalizedPhone: `${dialCode} ${nationalDigits}`,
    otpKey: `${dialCode.replace(/\D/g, "")}:${nationalDigits}`,
  };
}

router.post("/send-mobile-otp", async (req, res) => {
  const { phone } = z.object({ phone: z.string().min(6) }).parse(req.body);
  const { dialCode, nationalDigits, normalizedPhone, otpKey } = parsePhoneWithCountryCode(phone);
  const code = Math.floor(100000 + Math.random() * 900000).toString();
  mobileOtpCodes.set(otpKey, {
    code,
    expiresAt: Date.now() + 10 * 60 * 1000,
    attempts: 0,
  });
  sendSms(
    normalizedPhone,
    `RentZ Verification Code: ${code}. Valid for 10 minutes.`,
    { eventKey: "OTP_LOGIN", variables: { otp: code } }
  ).catch(() => {});

  const existingUser = await prisma.user.findFirst({
    where: {
      OR: [
        { phone: normalizedPhone },
        { phone: nationalDigits },
        { phone: `${dialCode}${nationalDigits}` },
      ],
    },
  });

  let sentToEmail = false;
  let maskedEmail = "";
  if (existingUser && existingUser.email && !existingUser.email.endsWith("@phone.rentz.local")) {
    await sendVerificationOtpEmail(existingUser.email, code).catch(() => {});
    sentToEmail = true;
    const [local, domain] = existingUser.email.split("@");
    const maskedLocal =
      local.length <= 2
        ? `${local[0] || "*"}***`
        : `${local.slice(0, 2)}***${local.slice(-1)}`;
    maskedEmail = domain ? `${maskedLocal}@${domain}` : maskedLocal;
  }

  res.json({
    ok: true,
    sentToEmail,
    message: sentToEmail
      ? `OTP sent to ${normalizedPhone} and your registered email (${maskedEmail}).`
      : `OTP sent to ${normalizedPhone}.`,
  });
});

router.post("/login-mobile", async (req, res) => {
  const { phone, code, deviceName } = z
    .object({
      phone: z.string().min(6),
      code: z.string().min(4),
      deviceName: z.string().optional(),
    })
    .parse(req.body);

  const { dialCode, nationalDigits, normalizedPhone, otpKey } = parsePhoneWithCountryCode(phone);
  const entry = mobileOtpCodes.get(otpKey);
  if (!entry || entry.expiresAt < Date.now()) {
    mobileOtpCodes.delete(otpKey);
    throw new AppError("Invalid or expired mobile OTP.", 400);
  }
  if (!verifyOtpConstantTime(entry.code, code.trim())) {
    entry.attempts += 1;
    if (entry.attempts >= 5) {
      mobileOtpCodes.delete(otpKey);
      throw new AppError("Too many incorrect OTP attempts. Please request a new OTP.", 429);
    }
    throw new AppError("Invalid mobile OTP.", 400);
  }
  mobileOtpCodes.delete(otpKey);

  let user = await prisma.user.findFirst({
    where: {
      deletedAt: null,
      OR: [
        { phone: normalizedPhone },
        { phone: nationalDigits },
        { phone: `${dialCode}${nationalDigits}` },
      ],
    },
    include: { rbacRole: true },
  });

  if (!user) {
    user = await prisma.user.create({
      data: {
        email: `${nationalDigits}@phone.rentz.local`,
        firstName: "",
        lastName: "",
        phone: normalizedPhone,
        address: "",
        status: "Employed",
        gender: "Other",
        role: "renter",
        isEmailVerified: false,
      },
      include: { rbacRole: true },
    });
  }

  if (!user.isActive || user.deletedAt) {
    throw new AppError("Your account is deactivated. Please contact support.", 403);
  }

  await hydrateUserRolePermissions(user);
  const tokens = await createDeviceSession(user, req, deviceName);
  res.json({
    user: serializeUserForClient(user),
    token: tokens.accessToken,
    needsEmailOnboarding: !user.firstName || user.email.endsWith("@phone.rentz.local"),
    ...tokens,
  });
});

router.post("/send-otp", async (req, res) => {
  const { email } = z.object({ email: z.string().email() }).parse(req.body);
  const normalizedEmail = email.toLowerCase().trim();

  const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (existing) {
    throw new AppError(
      "An account with this email is already registered. Please try logging in instead.",
      409
    );
  }

  const code = Math.floor(100000 + Math.random() * 900000).toString();
  registrationOtpCodes.set(normalizedEmail, {
    code,
    expiresAt: Date.now() + 10 * 60 * 1000,
    attempts: 0,
  });

  const emailRes = await sendVerificationOtpEmail(normalizedEmail, code);

  if (!emailRes.sent) {
    throw new AppError(emailRes.reason || "Failed to send verification email", 500);
  }

  res.json({ ok: true, message: "Verification code sent to your email." });
});

router.post("/verify-otp", async (req, res) => {
  const { email, code } = z
    .object({
      email: z.string().email(),
      code: z.string().min(4),
    })
    .parse(req.body);

  const normalizedEmail = email.toLowerCase().trim();
  const entry = registrationOtpCodes.get(normalizedEmail);
  if (!entry || entry.expiresAt < Date.now()) {
    registrationOtpCodes.delete(normalizedEmail);
    throw new AppError("Invalid or expired verification code", 400);
  }
  if (!verifyOtpConstantTime(entry.code, code.trim())) {
    entry.attempts += 1;
    if (entry.attempts >= 5) {
      registrationOtpCodes.delete(normalizedEmail);
      throw new AppError("Too many incorrect verification attempts. Request a new code.", 429);
    }
    throw new AppError("Invalid verification code", 400);
  }

  registrationOtpCodes.delete(normalizedEmail);
  res.json({ ok: true });
});

router.post("/forgot-password", async (req, res) => {
  const { email } = z.object({ email: z.string().email() }).parse(req.body);
  const normalizedEmail = email.toLowerCase().trim();
  const user = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    include: { rbacRole: true },
  });

  if (user && user.isActive && !user.deletedAt) {
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    passwordResetCodes.set(normalizedEmail, {
      code,
      expiresAt: Date.now() + 15 * 60 * 1000,
      attempts: 0,
    });
    await sendPasswordResetEmail(normalizedEmail, code);
  }

  res.json({
    ok: true,
    message: "If an account exists for this email, a 6-digit reset code has been sent.",
  });
});

router.post("/reset-password", async (req, res) => {
  const { email, code, newPassword } = z
    .object({
      email: z.string().email(),
      code: z.string().min(4),
      newPassword: z.string().min(6),
    })
    .parse(req.body);

  const normalizedEmail = email.toLowerCase().trim();
  const entry = passwordResetCodes.get(normalizedEmail);
  if (!entry || entry.expiresAt < Date.now()) {
    passwordResetCodes.delete(normalizedEmail);
    throw new AppError("Invalid or expired reset code", 400);
  }
  if (!verifyOtpConstantTime(entry.code, code.trim())) {
    entry.attempts += 1;
    if (entry.attempts >= 5) {
      passwordResetCodes.delete(normalizedEmail);
      throw new AppError("Too many incorrect reset code attempts. Request a new code.", 429);
    }
    throw new AppError("Invalid reset code", 400);
  }

  const user = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    include: { rbacRole: true },
  });
  if (!user) {
    throw new AppError("Account not found", 404);
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash },
  });
  await prisma.session.updateMany({
    where: { userId: user.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  passwordResetCodes.delete(normalizedEmail);

  res.json({ ok: true, message: "Password updated successfully. Please sign in." });
});

router.post("/set-password", async (req, res) => {
  const { email, token, newPassword } = z
    .object({
      email: z.string().email(),
      token: z.string().min(10),
      newPassword: z.string().min(6),
    })
    .parse(req.body);

  const normalizedEmail = email.toLowerCase().trim();
  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (!user) {
    throw new AppError("Account not found.", 404);
  }

  const ekyc = (user.ekycData as Record<string, unknown> | null) || {};
  const savedHash = typeof ekyc.passwordSetupTokenHash === "string" ? ekyc.passwordSetupTokenHash : "";
  const expiresAt = typeof ekyc.passwordSetupExpiresAt === "string" ? Date.parse(ekyc.passwordSetupExpiresAt) : 0;

  if (!savedHash || savedHash !== hashSetupToken(token.trim()) || !expiresAt || expiresAt < Date.now()) {
    throw new AppError("This password setup link is invalid or has expired.", 400);
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  const { passwordSetupTokenHash: _h, passwordSetupExpiresAt: _e, ...restEkyc } = ekyc;
  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash,
      ekycData: restEkyc as import("../../generated/prisma/client").Prisma.InputJsonValue,
    },
  });

  res.json({
    ok: true,
    message: "Your password has been set! You can now sign in.",
  });
});

router.get("/me", requireAuth, async (req, res) => {
  const maskRules = await getEkycMaskRulesFromDb();
  res.json({ user: serializeUserForClient(req.user!, maskRules), sessionId: req.sessionId });
});

export default router;
