import fs from "node:fs";
import path from "node:path";
import nodemailer from "nodemailer";
import { prisma } from "../config/prisma";
import { env } from "../config/env";
import { getActiveRequestOrigin, getLastKnownSiteOrigin } from "../utils/requestContext";

const EMAIL_LOGO_CID = "rentz-logo@rentz.live";

function resolveEmailLogoPath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), "public", "rentz_logo.png"),
    path.resolve(__dirname, "..", "..", "public", "rentz_logo.png"),
    path.resolve(__dirname, "..", "..", "..", "public", "rentz_logo.png"),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

export interface SmtpConfig {
  provider: "zoho" | string;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  fromName: string;
  fromEmail: string;
  isActive: boolean;
}

export async function getSmtpConfigFromDb(): Promise<SmtpConfig | null> {
  const row = await prisma.platformConfig.findUnique({
    where: { key: "smtp_config" },
  });
  if (!row) return null;
  return row.value as unknown as SmtpConfig;
}

export async function sendEmail(params: {
  to: string;
  subject: string;
  html: string;
  text?: string;
}): Promise<{ sent: boolean; messageId?: string; reason?: string }> {
  const cfg = await getSmtpConfigFromDb();

  if (!cfg || !cfg.isActive || !cfg.user || !cfg.pass) {
    return {
      sent: false,
      reason: "Zoho SMTP is not configured or inactive in database (smtp_config).",
    };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: cfg.host || "smtp.zoho.in",
      port: Number(cfg.port) || 465,
      secure: cfg.secure ?? true,
      auth: {
        user: cfg.user,
        pass: cfg.pass,
      },
    });

    const logoPath = resolveEmailLogoPath();
    const attachments =
      params.html.includes(`cid:${EMAIL_LOGO_CID}`) && logoPath
        ? [
            {
              filename: "rentz_logo.png",
              path: logoPath,
              cid: EMAIL_LOGO_CID,
              contentDisposition: "inline" as const,
            },
          ]
        : undefined;

    const fromAddress = cfg.fromEmail || cfg.user;
    const info = await transporter.sendMail({
      from: `"${cfg.fromName || "RentZ Marketplace"}" <${fromAddress}>`,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
      attachments,
    });

    return { sent: true, messageId: info.messageId };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown SMTP error";
    console.error("Zoho SMTP send failed:", message);
    return { sent: false, reason: message };
  }
}

function isLocalhostOrigin(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0";
  } catch {
    return url.includes("localhost") || url.includes("127.0.0.1");
  }
}

export function getEmailSiteOrigin(preferredOrigin?: string): string {
  const candidates: Array<string | undefined> = [
    preferredOrigin,
    getActiveRequestOrigin(),
    getLastKnownSiteOrigin(),
    process.env.FRONTEND_URL,
    process.env.SITE_URL,
    process.env.PUBLIC_SITE_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    ...env.CORS_ORIGIN.split(","),
  ];

  const validOrigins = candidates
    .map((c) => c?.trim().replace(/\/$/, ""))
    .filter(
      (c): c is string =>
        Boolean(c) && (c!.startsWith("http://") || c!.startsWith("https://"))
    );

  // Prefer the active request origin first if it is non-localhost;
  // otherwise prefer any configured non-localhost origin before falling back.
  const firstActive = validOrigins[0];
  if (firstActive && !isLocalhostOrigin(firstActive)) {
    return firstActive;
  }

  const nonLocalhost = validOrigins.find((c) => !isLocalhostOrigin(c));
  if (nonLocalhost) {
    return nonLocalhost;
  }

  if (env.NODE_ENV === "production" || env.ON_APPSAIL) {
    return "https://rentz.live";
  }

  return firstActive || "https://rentz.live";
}

export function buildEmailCtaHtml(url: string, label: string): string {
  return `<div style="margin:18px 0;">
    <a href="${url}" style="display:inline-block;padding:12px 24px;background-color:#118C0D;color:#ffffff;font-weight:700;text-decoration:none;border-radius:9999px;font-size:13px;">${label}</a>
  </div>
  <p style="margin:0 0 8px;font-size:11px;color:#64748b;">Or open this link directly: <a href="${url}" style="color:#118C0D;word-break:break-all;">${url}</a></p>`;
}

export function renderRentzEmailHtml(params: {
  title: string;
  bodyHtml: string;
}): string {
  const siteOrigin = getEmailSiteOrigin();
  const hasInlinePngLogo = Boolean(resolveEmailLogoPath());
  const logoSrc = hasInlinePngLogo
    ? `cid:${EMAIL_LOGO_CID}`
    : `${siteOrigin}/rentz_logo.png`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${params.title}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f7f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f4f7f5;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:20px;overflow:hidden;">
          <!-- Top Accent Bar -->
          <tr>
            <td style="height:5px;background-color:#118C0D;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <!-- Header with RentZ Logo -->
          <tr>
            <td style="padding:24px 32px 18px;border-bottom:1px solid #f1f5f9;">
              <table role="presentation" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="vertical-align:middle;">
                    <img src="${logoSrc}" alt="RentZ" width="36" height="36" style="display:block;width:36px;height:36px;border:0;" />
                  </td>
                  <td style="padding-left:10px;vertical-align:middle;">
                    <span style="font-size:22px;font-weight:900;letter-spacing:-0.5px;color:#000000;">Rent</span><span style="font-size:22px;font-weight:900;letter-spacing:-0.5px;color:#118C0D;">Z</span>
                    <span style="display:block;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#64748b;margin-top:1px;">
                      Verified Peer-to-Peer Rentals
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Main Body -->
          <tr>
            <td style="padding:28px 32px;">
              <h1 style="margin:0 0 14px;font-size:20px;font-weight:800;color:#000000;letter-spacing:-0.3px;">
                ${params.title}
              </h1>
              <div style="font-size:14px;line-height:1.65;color:#334155;">
                ${params.bodyHtml}
              </div>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="padding:20px 32px 24px;background-color:#f8fafc;border-top:1px solid #e2e8f0;">
              <p style="margin:0 0 8px;font-size:12px;line-height:1.5;color:#475569;font-weight:600;">
                This is an auto-generated email — please do not reply to this email.
              </p>
              <p style="margin:0 0 12px;font-size:12px;line-height:1.5;color:#475569;">
                If you have any queries or need assistance, please contact our support team at
                <a href="mailto:support@rentz.live" style="color:#118C0D;font-weight:700;text-decoration:none;">support@rentz.live</a>.
              </p>
              <p style="margin:0;font-size:11px;color:#94a3b8;">
                &copy; ${new Date().getFullYear()} RentZ Marketplace &bull; Bengaluru
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function sendVerificationOtpEmail(to: string, code: string) {
  const loginUrl = `${getEmailSiteOrigin()}/login`;
  return sendEmail({
    to,
    subject: "RentZ Email Verification Code",
    html: renderRentzEmailHtml({
      title: "Verify your email address",
      bodyHtml: `
        <p style="margin:0 0 14px;">Use the 6-digit verification code below to complete your RentZ account registration. This code is valid for <strong>10 minutes</strong>.</p>
        <div style="margin:20px 0;padding:18px 20px;background-color:#f0fdf4;border:1px solid #bbf7d0;border-radius:14px;text-align:center;">
          <span style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:28px;font-weight:900;letter-spacing:8px;color:#118C0D;">${code}</span>
        </div>
        ${buildEmailCtaHtml(loginUrl, "Continue on RentZ")}
        <p style="margin:0;font-size:12px;color:#64748b;">If you did not request this verification code, you can safely ignore this email.</p>
      `,
    }),
    text: `Your RentZ email verification code is ${code}. It expires in 10 minutes. Continue at: ${loginUrl}\n\nThis is an auto-generated email — please do not reply. For any queries, contact support@rentz.live.`,
  });
}

export async function sendPasswordResetEmail(to: string, code: string) {
  const loginUrl = `${getEmailSiteOrigin()}/login`;
  return sendEmail({
    to,
    subject: "RentZ Password Reset Code",
    html: renderRentzEmailHtml({
      title: "Reset your RentZ password",
      bodyHtml: `
        <p style="margin:0 0 14px;">We received a request to reset your RentZ account password. Enter the 6-digit code below within <strong>15 minutes</strong>:</p>
        <div style="margin:20px 0;padding:18px 20px;background-color:#f0fdf4;border:1px solid #bbf7d0;border-radius:14px;text-align:center;">
          <span style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:28px;font-weight:900;letter-spacing:8px;color:#118C0D;">${code}</span>
        </div>
        ${buildEmailCtaHtml(loginUrl, "Reset Password on RentZ")}
        <p style="margin:0;font-size:12px;color:#64748b;">If you did not request a password reset, please ignore this email or contact support@rentz.live.</p>
      `,
    }),
    text: `Your RentZ password reset code is ${code}. It expires in 15 minutes. Sign in at: ${loginUrl}\n\nThis is an auto-generated email — please do not reply. For any queries, contact support@rentz.live.`,
  });
}

export async function sendWelcomeEmail(to: string, fullName: string) {
  const ekycUrl = `${getEmailSiteOrigin()}/ekyc`;
  return sendEmail({
    to,
    subject: "Welcome to RentZ Marketplace!",
    html: renderRentzEmailHtml({
      title: `Welcome to RentZ, ${fullName}!`,
      bodyHtml: `
        <p style="margin:0 0 14px;">Your RentZ account is now active. Complete your eKYC verification to browse verified equipment, book rentals, or list your own items as a lender.</p>
        ${buildEmailCtaHtml(ekycUrl, "Complete Your eKYC Verification")}
      `,
    }),
    text: `Welcome to RentZ, ${fullName}! Your account is now active. Complete your eKYC here: ${ekycUrl}\n\nThis is an auto-generated email — please do not reply. For any queries, contact support@rentz.live.`,
  });
}

function resolveRentalTabForStatus(status: string): string {
  if (status === "ACTIVE" || status === "OVERDUE" || status === "RETURN_REQUESTED") return "active";
  if (status === "APPROVED_AWAITING_PAYMENT") return "approved";
  if (status === "COMPLETED" || status === "REJECTED") return "completed";
  return "pending";
}

export async function sendRentalStatusEmail(params: {
  to: string;
  renterName: string;
  requestId: string;
  itemTitle: string;
  status: string;
  note?: string;
  actionPath?: string;
}) {
  const origin = getEmailSiteOrigin();
  const tab = resolveRentalTabForStatus(params.status);
  const targetUrl = params.actionPath
    ? `${origin}${params.actionPath.startsWith("/") ? params.actionPath : `/${params.actionPath}`}`
    : `${origin}/dashboard/my-rentals?tab=${tab}&requestId=${encodeURIComponent(params.requestId)}`;

  return sendEmail({
    to: params.to,
    subject: `RentZ Booking ${params.requestId} — ${params.status}`,
    html: renderRentzEmailHtml({
      title: `Booking Update: ${params.requestId}`,
      bodyHtml: `
        <p style="margin:0 0 10px;">Hi ${params.renterName},</p>
        <p style="margin:0 0 12px;">Your rental request for <strong>${params.itemTitle}</strong> is now <strong style="color:#118C0D;">${params.status}</strong>.</p>
        ${params.note ? `<div style="padding:12px 16px;background-color:#f8fafc;border-left:3px solid #118C0D;border-radius:8px;margin-top:12px;">${params.note}</div>` : ""}
        ${buildEmailCtaHtml(targetUrl, "Open Booking in RentZ")}
      `,
    }),
    text: `Booking ${params.requestId} (${params.itemTitle}) status: ${params.status}. ${params.note || ""}\n\nView booking directly: ${targetUrl}\n\nThis is an auto-generated email — please do not reply. For any queries, contact support@rentz.live.`,
  });
}

export async function sendDraftOrderReminderEmail(params: {
  to: string;
  renterName: string;
  itemTitle: string;
  itemId: string;
  stageLabel: "15-minute" | "30-minute" | "8-hour";
}) {
  const resumeUrl = `${getEmailSiteOrigin()}/booking?item=${encodeURIComponent(params.itemId)}`;
  return sendEmail({
    to: params.to,
    subject: `Complete your pending RentZ order for ${params.itemTitle}`,
    html: renderRentzEmailHtml({
      title: "Your RentZ Order Draft is Waiting",
      bodyHtml: `
        <p style="margin:0 0 10px;">Hi ${params.renterName},</p>
        <p style="margin:0 0 12px;">You started a rental booking for <strong>${params.itemTitle}</strong> and saved your progress as a draft.</p>
        <p style="margin:0 0 16px;">Your entered dates and delivery details are safely saved so you can pick up right where you left off. Drafts are automatically cleared after 24 hours.</p>
        ${buildEmailCtaHtml(resumeUrl, "Resume Your Booking")}
        <p style="margin:0;font-size:12px;color:#64748b;">Reminder (${params.stageLabel} check-in): If you no longer wish to rent this item, you can discard the draft when you log in.</p>
      `,
    }),
    text: `Hi ${params.renterName}, you have a pending draft order for ${params.itemTitle}. Resume here: ${resumeUrl}. Drafts auto-clear after 24 hours.\n\nThis is an auto-generated email — please do not reply. For any queries, contact support@rentz.live.`,
  });
}

export async function sendVerificationMeetingInviteEmail(params: {
  to: string;
  recipientName: string;
  kycTypeLabel: string;
  meetingLink: string;
  timing: string;
  documentsNeeded: string;
  instructions: string;
  portalPath?: string;
}) {
  const portalUrl = params.portalPath
    ? `${getEmailSiteOrigin()}${params.portalPath.startsWith("/") ? params.portalPath : `/${params.portalPath}`}`
    : `${getEmailSiteOrigin()}/ekyc`;
  return sendEmail({
    to: params.to,
    subject: `RentZ Video Verification Call Invite — ${params.kycTypeLabel}`,
    html: renderRentzEmailHtml({
      title: `Video Verification Scheduled: ${params.kycTypeLabel}`,
      bodyHtml: `
        <p style="margin:0 0 10px;">Hi ${params.recipientName},</p>
        <p style="margin:0 0 14px;">Our verification team is ready for your live video KYC check. Please join the meeting using the details below:</p>
        <div style="padding:14px 16px;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;margin:0 0 16px;font-size:13px;line-height:1.6;">
          <p style="margin:0 0 6px;"><strong>Scheduled Timing:</strong> ${params.timing}</p>
          <p style="margin:0 0 6px;"><strong>Documents Needed:</strong> ${params.documentsNeeded}</p>
          <p style="margin:0;"><strong>Meeting Link:</strong> <a href="${params.meetingLink}" style="color:#118C0D;font-weight:700;">${params.meetingLink}</a></p>
        </div>
        <div style="padding:12px 16px;background-color:#ecfdf5;border-left:3px solid #118C0D;border-radius:8px;margin:0 0 18px;font-size:12px;color:#065f46;white-space:pre-line;">
          <strong>Instructions:</strong><br/>${params.instructions}
        </div>
        <div style="margin:18px 0;">
          <a href="${params.meetingLink}" style="display:inline-block;padding:12px 24px;background-color:#118C0D;color:#ffffff;font-weight:700;text-decoration:none;border-radius:9999px;font-size:13px;margin-right:8px;">Join Verification Meeting</a>
          <a href="${portalUrl}" style="display:inline-block;padding:12px 20px;border:1px solid #118C0D;color:#118C0D;font-weight:700;text-decoration:none;border-radius:9999px;font-size:13px;">View Verification Status</a>
        </div>
      `,
    }),
    text: `Hi ${params.recipientName},\n\nYour ${params.kycTypeLabel} video verification is scheduled.\nTiming: ${params.timing}\nDocuments Needed: ${params.documentsNeeded}\nMeeting Link: ${params.meetingLink}\nVerification Page: ${portalUrl}\n\nInstructions:\n${params.instructions}\n\nThis is an auto-generated email — please do not reply. For any queries, contact support@rentz.live.`,
  });
}
