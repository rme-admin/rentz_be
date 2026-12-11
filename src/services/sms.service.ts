import { prisma } from "../config/prisma";

export interface SmsGatewayConfig {
  enabled: boolean;
  provider: "webhook" | "msg91" | "fast2sms" | "twilio";
  webhookUrl: string;
  apiKey: string;
  senderId: string;
  templateId: string;
}

export async function getSmsConfigFromDb(): Promise<SmsGatewayConfig> {
  const row = await prisma.platformConfig.findUnique({ where: { key: "sms_config" } });
  const raw = (row?.value as Partial<SmsGatewayConfig> | undefined) || {};
  return {
    enabled: raw.enabled ?? Boolean(process.env.SMS_WEBHOOK_URL),
    provider: raw.provider || "webhook",
    webhookUrl: raw.webhookUrl || process.env.SMS_WEBHOOK_URL || "",
    apiKey: raw.apiKey || "",
    senderId: raw.senderId || "RENTZ",
    templateId: raw.templateId || "",
  };
}

export async function sendSms(
  phone: string,
  message: string
): Promise<{ ok: boolean; reason?: string }> {
  const cleanPhone = (phone || "").trim();
  if (!cleanPhone) return { ok: false, reason: "Missing phone number" };

  console.log(`[RentZ SMS] ${cleanPhone}: ${message}`);

  const cfg = await getSmsConfigFromDb().catch(() => null);
  if (!cfg || !cfg.enabled) {
    return { ok: true, reason: "Logged only (SMS gateway disabled)" };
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
          route: "q",
          message,
          numbers: digits,
        }),
      });
      return { ok: resp.ok, reason: resp.ok ? undefined : `Fast2SMS HTTP ${resp.status}` };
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
          template_id: cfg.templateId,
          sender: cfg.senderId,
          short_url: "0",
          mobiles: digits,
          var1: message,
        }),
      });
      return { ok: resp.ok, reason: resp.ok ? undefined : `MSG91 HTTP ${resp.status}` };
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
          message,
          senderId: cfg.senderId,
          templateId: cfg.templateId,
        }),
      });
      return { ok: resp.ok, reason: resp.ok ? undefined : `Webhook HTTP ${resp.status}` };
    }

    return { ok: false, reason: "No SMS gateway URL or API key configured." };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "SMS delivery error";
    console.error("[RentZ SMS] Delivery failed:", msg);
    return { ok: false, reason: msg };
  }
}
