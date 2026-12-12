import crypto from "crypto";
import { prisma } from "../config/prisma";
import { env } from "../config/env";
import { renderRentzEmailHtml, sendEmail } from "./email.service";
import { sendSms } from "./sms.service";

export function hashSetupToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function resolveFrontendBaseUrl(originHeader?: string): string {
  if (originHeader && (originHeader.startsWith("http://") || originHeader.startsWith("https://"))) {
    return originHeader.replace(/\/$/, "");
  }
  const firstOrigin = env.CORS_ORIGIN.split(",")[0]?.trim();
  return (firstOrigin || "https://rentz.live").replace(/\/$/, "");
}

export async function sendRegistrationAndSetPasswordNotice(params: {
  userId: string;
  email: string;
  phone: string;
  firstName: string;
  originHeader?: string;
}) {
  const rawToken = crypto.randomBytes(24).toString("hex");
  const tokenHash = hashSetupToken(rawToken);
  const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

  const existing = await prisma.user.findUnique({ where: { id: params.userId } });
  const existingEkyc = (existing?.ekycData as Record<string, unknown> | null) || {};

  await prisma.user.update({
    where: { id: params.userId },
    data: {
      ekycData: {
        ...existingEkyc,
        passwordSetupTokenHash: tokenHash,
        passwordSetupExpiresAt: expiresAt,
      } as import("../../generated/prisma/client").Prisma.InputJsonValue,
    },
  });

  const baseUrl = resolveFrontendBaseUrl(params.originHeader);
  const setupUrl = `${baseUrl}/set-password?token=${encodeURIComponent(rawToken)}&email=${encodeURIComponent(
    params.email
  )}`;

  const greetingName = params.firstName || "there";
  const html = renderRentzEmailHtml({
    title: "Your RentZ Registration is Complete",
    bodyHtml: `<p style="margin:0 0 12px;">Hi ${greetingName},</p>
     <p style="margin:0 0 12px;">Your registration on <strong>RentZ</strong> is complete! Please set your account password by clicking the button below:</p>
     <p style="margin:18px 0;">
       <a href="${setupUrl}" style="display:inline-block;padding:12px 24px;background:#059669;color:#ffffff;text-decoration:none;border-radius:999px;font-weight:700;">Set Your Password</a>
     </p>
     <p style="margin:0 0 8px;font-size:12px;color:#64748b;">Or copy and paste this link into your browser:</p>
     <p style="margin:0 0 12px;font-size:12px;word-break:break-all;color:#059669;">${setupUrl}</p>
     <p style="margin:0;font-size:12px;color:#64748b;">This link expires in 48 hours.</p>`,
  });

  await Promise.allSettled([
    sendEmail({
      to: params.email,
      subject: "Your RentZ Registration is Complete — Set Your Password",
      html,
      text: `Hi ${greetingName}, your RentZ registration is complete. Please set your password by visiting: ${setupUrl}`,
    }),
    sendSms(
      params.phone,
      `RentZ: Your registration is complete! Please set your password here: ${setupUrl}`
    ),
  ]);
}
