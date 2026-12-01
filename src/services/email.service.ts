import nodemailer from "nodemailer";
import { prisma } from "../config/prisma";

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

    const fromAddress = cfg.fromEmail || cfg.user;
    const info = await transporter.sendMail({
      from: `"${cfg.fromName || "RentZ Marketplace"}" <${fromAddress}>`,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });

    return { sent: true, messageId: info.messageId };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown SMTP error";
    console.error("Zoho SMTP send failed:", message);
    return { sent: false, reason: message };
  }
}

export async function sendWelcomeEmail(to: string, fullName: string) {
  return sendEmail({
    to,
    subject: "Welcome to RentZ Marketplace!",
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #0f172a;">Welcome to RentZ, ${fullName}!</h2>
        <p>Your account is now active. You can browse verified rentals, submit bookings, or apply to become a verified lender.</p>
        <p style="color: #64748b; font-size: 12px;">RentZ Marketplace • Bengaluru</p>
      </div>
    `,
    text: `Welcome to RentZ, ${fullName}! Your account is now active.`,
  });
}

export async function sendRentalStatusEmail(params: {
  to: string;
  renterName: string;
  requestId: string;
  itemTitle: string;
  status: string;
  note?: string;
}) {
  return sendEmail({
    to: params.to,
    subject: `RentZ Booking ${params.requestId} — ${params.status}`,
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #0f172a;">Booking Update: ${params.requestId}</h2>
        <p>Hi ${params.renterName},</p>
        <p>Your rental request for <strong>${params.itemTitle}</strong> is now <strong>${params.status}</strong>.</p>
        ${params.note ? `<p>${params.note}</p>` : ""}
        <p style="color: #64748b; font-size: 12px;">RentZ Marketplace • Bengaluru</p>
      </div>
    `,
    text: `Booking ${params.requestId} (${params.itemTitle}) status: ${params.status}. ${params.note || ""}`,
  });
}
