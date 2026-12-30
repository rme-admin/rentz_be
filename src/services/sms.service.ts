import { prisma } from "../config/prisma";

export interface SmsTemplateEntry {
  id: string;
  eventKey: string;
  name: string;
  templateId: string;
  senderId?: string;
  body: string;
  isActive: boolean;
}

export const DEFAULT_SMS_TEMPLATES: SmsTemplateEntry[] = [
  {
    id: "tpl_otp_login",
    eventKey: "OTP_LOGIN",
    name: "Login / Verification OTP",
    templateId: "",
    body: "Your RentZ verification OTP is {{otp}}. Valid for 10 minutes. Do not share with anyone.",
    isActive: true,
  },
  {
    id: "tpl_welcome_set_password",
    eventKey: "WELCOME_SET_PASSWORD",
    name: "Welcome & Set Password Link",
    templateId: "",
    body: "Welcome to RentZ, {{name}}! Set your account password here: {{link}}",
    isActive: true,
  },
  {
    id: "tpl_ekyc_approved",
    eventKey: "EKYC_APPROVED",
    name: "Account eKYC Approved",
    templateId: "",
    body: "Hi {{name}}, your RentZ eKYC has been approved! You can now book equipment anytime.",
    isActive: true,
  },
  {
    id: "tpl_booking_approved",
    eventKey: "BOOKING_APPROVED",
    name: "Booking Approved (Pay Advance)",
    templateId: "",
    body: "Hi {{name}}, your RentZ booking {{orderId}} is approved! Pay advance of Rs.{{amount}} to start your rental.",
    isActive: true,
  },
  {
    id: "tpl_payment_confirmed",
    eventKey: "PAYMENT_CONFIRMED",
    name: "Payment Confirmed & Rental Active",
    templateId: "",
    body: "Payment of Rs.{{amount}} confirmed for RentZ booking {{orderId}}. Your rental is now ACTIVE!",
    isActive: true,
  },
  {
    id: "tpl_return_settled",
    eventKey: "RETURN_SETTLED",
    name: "Return Settled & Refund Update",
    templateId: "",
    body: "Hi {{name}}, return settled for booking {{orderId}}. Deposit refund: Rs.{{amount}}.",
    isActive: true,
  },
];

export interface SmsGatewayConfig {
  enabled: boolean;
  provider: "webhook" | "msg91" | "fast2sms" | "twilio";
  webhookUrl: string;
  apiKey: string;
  senderId: string;
  templateId: string;
  templates: SmsTemplateEntry[];
}

export async function getSmsConfigFromDb(): Promise<SmsGatewayConfig> {
  const row = await prisma.platformConfig.findUnique({ where: { key: "sms_config" } });
  const raw = (row?.value as Partial<SmsGatewayConfig> | undefined) || {};
  const templates =
    Array.isArray(raw.templates) && raw.templates.length > 0
      ? raw.templates
      : DEFAULT_SMS_TEMPLATES;
  return {
    enabled: raw.enabled ?? false,
    provider: raw.provider || "webhook",
    webhookUrl: raw.webhookUrl || "",
    apiKey: raw.apiKey || "",
    senderId: raw.senderId || "RENTZ",
    templateId: raw.templateId || "",
    templates,
  };
}

function interpolateSmsBody(
  body: string,
  variables?: Record<string, string | number>
): string {
  if (!variables) return body;
  let out = body;
  for (const [k, v] of Object.entries(variables)) {
    const val = String(v ?? "");
    out = out.replace(new RegExp(`\\{\\{${k}\\}\\}|\\{${k}\\}`, "g"), val);
  }
  return out;
}

export async function sendSms(
  phone: string,
  message: string,
  options?: {
    eventKey?: string;
    templateId?: string;
    variables?: Record<string, string | number>;
  }
): Promise<{ ok: boolean; reason?: string; usedTemplateId?: string }> {
  const cleanPhone = (phone || "").trim();
  if (!cleanPhone) return { ok: false, reason: "Missing phone number" };

  const cfg = await getSmsConfigFromDb().catch(() => null);
  const matchedTpl =
    options?.eventKey && cfg?.templates
      ? cfg.templates.find((t) => t.eventKey === options.eventKey && t.isActive)
      : undefined;

  const finalMessage =
    matchedTpl && options?.variables
      ? interpolateSmsBody(matchedTpl.body, options.variables)
      : message;
  const effectiveTemplateId =
    options?.templateId || matchedTpl?.templateId || cfg?.templateId || "";
  const effectiveSenderId = matchedTpl?.senderId || cfg?.senderId || "RENTZ";

  console.log(
    `[RentZ SMS] ${cleanPhone} [tpl=${effectiveTemplateId || "default"}]: ${finalMessage}`
  );

  if (!cfg || !cfg.enabled) {
    return {
      ok: true,
      reason: "Logged only (SMS gateway disabled)",
      usedTemplateId: effectiveTemplateId,
    };
  }

  try {
    if (cfg.provider === "fast2sms" && cfg.apiKey) {
      const digits = cleanPhone.replace(/\D/g, "").slice(-10);
      const resp = await fetch("https://www.fast2sms.com/dev/bulkV2", {
        method: "POST",
        headers: {
          authorization: cfg.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          route: effectiveTemplateId ? "dlt" : "q",
          sender_id: effectiveSenderId,
          message: effectiveTemplateId || finalMessage,
          variables_values: options?.variables
            ? Object.values(options.variables).join("|")
            : undefined,
          numbers: digits,
        }),
      });
      return {
        ok: resp.ok,
        reason: resp.ok ? undefined : `Fast2SMS HTTP ${resp.status}`,
        usedTemplateId: effectiveTemplateId,
      };
    }

    if (cfg.provider === "msg91" && cfg.apiKey) {
      const digits = cleanPhone.replace(/\D/g, "");
      const resp = await fetch("https://control.msg91.com/api/v5/flow/", {
        method: "POST",
        headers: {
          authkey: cfg.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          template_id: effectiveTemplateId,
          sender: effectiveSenderId,
          short_url: "0",
          mobiles: digits,
          var1: finalMessage,
          ...(options?.variables || {}),
        }),
      });
      return {
        ok: resp.ok,
        reason: resp.ok ? undefined : `MSG91 HTTP ${resp.status}`,
        usedTemplateId: effectiveTemplateId,
      };
    }

    if (cfg.webhookUrl) {
      const resp = await fetch(cfg.webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
        },
        body: JSON.stringify({
          phone: cleanPhone,
          message: finalMessage,
          senderId: effectiveSenderId,
          templateId: effectiveTemplateId,
          eventKey: options?.eventKey || "",
          variables: options?.variables || {},
        }),
      });
      return {
        ok: resp.ok,
        reason: resp.ok ? undefined : `Webhook HTTP ${resp.status}`,
        usedTemplateId: effectiveTemplateId,
      };
    }

    return { ok: false, reason: "No SMS gateway URL or API key configured." };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "SMS delivery error";
    console.error("[RentZ SMS] Delivery failed:", msg);
    return { ok: false, reason: msg };
  }
}
