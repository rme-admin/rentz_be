import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { env } from "../config/env";
import { requireAuth, requireRole, requireAdminOrPerm } from "../middleware/auth";
import { buildEmailCtaHtml, getEmailSiteOrigin, renderRentzEmailHtml, sendEmail } from "../services/email.service";
import { getCashfreeConfigFromDb } from "../services/cashfree.service";
import { getSmsConfigFromDb, sendSms } from "../services/sms.service";
import { resolveDeleteAction } from "../utils/deletePolicy";
import { ensureDefaultPermissions } from "./rbac.routes";

const router = Router();

const DEFAULT_VERIFICATION_CRITERIA = [
  {
    id: "crit-1",
    title: "User name and name in the Aadhaar should match",
    requireCheckbox: true,
    requireComment: true,
    isActive: true,
  },
  {
    id: "crit-2",
    title: "User name and PAN name should match",
    requireCheckbox: true,
    requireComment: true,
    isActive: true,
  },
  {
    id: "crit-3",
    title: "Confirm the DOB and fill the field",
    requireCheckbox: true,
    requireComment: false,
    isActive: true,
  },
  {
    id: "crit-4",
    title: "Confirm the image of the person in all documents and in live call",
    requireCheckbox: true,
    requireComment: false,
    isActive: true,
  },
  {
    id: "crit-5",
    title: "Capture photo of the person in call and save",
    requireCheckbox: true,
    requireComment: false,
    isActive: true,
  },
];

const DEFAULT_FAQS = [
  {
    id: "faq-1",
    question: "How do I complete my eKYC verification?",
    answer:
      "After logging in, go to your Profile or the eKYC page to submit your Aadhaar and PAN details for verification.",
    linkLabel: "Go to eKYC Verification",
    linkUrl: "/ekyc",
  },
  {
    id: "faq-2",
    question: "How does the security deposit work?",
    answer:
      "A refundable security deposit is held during your rental period and released once the item is returned and inspected.",
    linkLabel: "",
    linkUrl: "",
  },
];

const DEFAULT_EKYC_SETUP_CUSTOMER = {
  documents: [
    {
      id: "doc-aadhaar",
      name: "Aadhaar Card",
      description: "Government-issued 12-digit Aadhaar identity card.",
      isRequired: true,
      allowPdfOrImage: true,
      fields: [
        {
          id: "aadhaarNumber",
          label: "12-Digit Aadhaar Number",
          type: "text",
          required: true,
          placeholder: "123456789012",
          minLength: 12,
          maxLength: 12,
          charPattern: "999999999999",
          maskForUser: true,
          maskForEmployee: false,
          maskFirstChars: 8,
          maskLastChars: 0,
        },
        {
          id: "dob",
          label: "Date of Birth",
          type: "date",
          required: true,
          placeholder: "YYYY-MM-DD",
        },
      ],
    },
    {
      id: "doc-pan",
      name: "PAN Card",
      description: "Permanent Account Number card (if available).",
      isRequired: false,
      allowPdfOrImage: true,
      fields: [
        {
          id: "panNumber",
          label: "PAN Number",
          type: "text",
          required: false,
          placeholder: "ABCDE1234F",
          minLength: 10,
          maxLength: 10,
          charPattern: "AAAAA9999A",
          maskForUser: true,
          maskForEmployee: false,
          maskFirstChars: 0,
          maskLastChars: 5,
        },
      ],
    },
  ],
};

const DEFAULT_EKYC_SETUP_LENDER = {
  documents: [
    {
      id: "lender-aadhaar",
      name: "Aadhaar Card",
      description: "Authorized signatory 12-digit Aadhaar card.",
      isRequired: true,
      allowPdfOrImage: true,
      fields: [
        {
          id: "aadhaarNumber",
          label: "12-Digit Aadhaar Number",
          type: "text",
          required: true,
          placeholder: "123456789012",
          minLength: 12,
          maxLength: 12,
          charPattern: "999999999999",
          maskForUser: true,
          maskForEmployee: false,
          maskFirstChars: 8,
          maskLastChars: 0,
        },
      ],
    },
    {
      id: "lender-pan",
      name: "PAN Card",
      description: "Individual or Business PAN card.",
      isRequired: true,
      allowPdfOrImage: true,
      fields: [
        {
          id: "panNumber",
          label: "PAN Number",
          type: "text",
          required: true,
          placeholder: "ABCDE1234F",
          minLength: 10,
          maxLength: 10,
          charPattern: "AAAAA9999A",
          maskForUser: true,
          maskForEmployee: false,
          maskFirstChars: 0,
          maskLastChars: 5,
        },
      ],
    },
  ],
};

const DEFAULT_CUSTOMER_VERIFICATION_RULES = {
  enabled: true,
  requireForAll: false,
  minItemValue: 5000,
  minDailyRate: 0,
  requireForLowRatingBelow: 4.0,
  requireForOverdueOrRejectedHistory: true,
  requireForUnverifiedEkyc: true,
};

const DEFAULT_LEGAL_AGREEMENT_CONFIG = {
  title: "RentZ Equipment Rental & Security Deposit Agreement",
  templateBody:
    "This Rental Agreement is entered into between {{renterName}} (Renter) and {{lenderName}} (Lender/Hub) via RentZ for the equipment {{itemTitle}} from {{startDate}} to {{endDate}}. Total Rental Fee: INR {{totalRent}}. Refundable Security Deposit: INR {{safetyDeposit}}.",
  termsBullets: [
    "The Renter agrees to return the equipment in the same condition as received, subject to normal wear and tear.",
    "Late returns accrue daily interest as configured on the listing.",
    "Any verified damage or missing accessories may be deducted from the refundable security deposit.",
    "The equipment may not be sub-leased, transferred, or used for unlawful activities.",
  ],
  fields: [
    {
      id: "fld-full-name",
      label: "Full Legal Name",
      key: "renterFullName",
      type: "text",
      required: true,
    },
    {
      id: "fld-ack-condition",
      label: "I agree to inspect and return the equipment in good condition",
      key: "ackCondition",
      type: "checkbox",
      required: true,
    },
  ],
};

const DEFAULT_GOOGLE_MAPS_CONFIG = {
  provider: "osm" as "osm" | "google",
  apiKey: "",
  enabled: true,
  enablePlacesAutocomplete: true,
  enableGeocoding: true,
  defaultCountry: "IN",
  defaultLat: 13.3525,
  defaultLng: 74.7928,
  defaultZoom: 12,
};

const DEFAULT_GOOGLE_AUTH_CONFIG = {
  enabled: true,
  clientId: "",
  clientSecret: "",
};

router.get("/bootstrap", async (_req, res) => {
  await ensureDefaultPermissions();
  const [hubs, categories, configs, identityDocs, websitePages, portalRoles] = await Promise.all([
    prisma.pickupHub.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" } }),
    prisma.productCategory.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" } }),
    prisma.platformConfig.findMany(),
    prisma.identityDocType.findMany({ where: { deletedAt: null } }),
    prisma.websitePage.findMany(),
    prisma.rbacRole.findMany({
      where: { name: { in: ["User", "Lender"] } },
      select: { name: true, permissions: true },
    }),
  ]);

  const userPortalRole = portalRoles.find((r) => r.name.trim().toLowerCase() === "user");
  const lenderPortalRole = portalRoles.find((r) => r.name.trim().toLowerCase() === "lender");
  const portalRolePermissions = {
    user: Array.isArray(userPortalRole?.permissions)
      ? (userPortalRole!.permissions as string[])
      : [],
    lender: Array.isArray(lenderPortalRole?.permissions)
      ? (lenderPortalRole!.permissions as string[])
      : [],
  };

  const cfgMap = new Map(configs.map((c) => [c.key, c.value]));
  const cashfreeCfg = await getCashfreeConfigFromDb();
  const rawMapsCfg = (cfgMap.get("google_maps_config") as typeof DEFAULT_GOOGLE_MAPS_CONFIG | undefined) ?? DEFAULT_GOOGLE_MAPS_CONFIG;
  const rawGoogleAuthCfg =
    (cfgMap.get("google_auth_config") as typeof DEFAULT_GOOGLE_AUTH_CONFIG | undefined) ??
    DEFAULT_GOOGLE_AUTH_CONFIG;
  const resolvedGoogleAuthEnabled = rawGoogleAuthCfg.enabled !== false;
  const resolvedGoogleClientId = (rawGoogleAuthCfg.clientId || "").trim();

  res.json({
    hubs,
    categories,
    feeConfig: cfgMap.get("fee_config") ?? null,
    contactConfig: cfgMap.get("contact_config") ?? null,
    highValueThreshold: cashfreeCfg.highValueThreshold,
    ekycMode: cashfreeCfg.ekycMode,
    lenderEkycMode: cashfreeCfg.lenderEkycMode,
    ekycExpiryDays: cashfreeCfg.ekycExpiryDays,
    extensionDeadlineHours: cashfreeCfg.extensionDeadlineHours,
    verificationCriteria: cfgMap.get("verification_criteria") ?? DEFAULT_VERIFICATION_CRITERIA,
    ekycSetupCustomer: cfgMap.get("ekyc_setup_customer") ?? DEFAULT_EKYC_SETUP_CUSTOMER,
    ekycSetupLender: cfgMap.get("ekyc_setup_lender") ?? DEFAULT_EKYC_SETUP_LENDER,
    customerVerificationRules:
      cfgMap.get("customer_verification_rules") ?? DEFAULT_CUSTOMER_VERIFICATION_RULES,
    legalAgreementConfig:
      cfgMap.get("legal_agreement_config") ?? DEFAULT_LEGAL_AGREEMENT_CONFIG,
    googleMapsConfig: {
      ...DEFAULT_GOOGLE_MAPS_CONFIG,
      ...rawMapsCfg,
      provider: rawMapsCfg.provider === "google" ? "google" : "osm",
      apiKey:
        rawMapsCfg.enabled && rawMapsCfg.provider === "google"
          ? rawMapsCfg.apiKey || ""
          : "",
      hasApiKey: Boolean(rawMapsCfg.apiKey),
    },
    googleAuthConfig: {
      enabled: resolvedGoogleAuthEnabled,
      clientId: resolvedGoogleAuthEnabled ? resolvedGoogleClientId : "",
      hasClientSecret: Boolean((rawGoogleAuthCfg.clientSecret || "").trim()),
    },
    faqs: cfgMap.get("help_faqs") ?? DEFAULT_FAQS,
    identityDocs,
    websitePages,
    portalRolePermissions,
  });
});

router.get("/fees", async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({ where: { key: "fee_config" } });
  res.json({ feeConfig: row?.value ?? null });
});

router.put("/fees", requireAuth, requireAdminOrPerm("master-fees-edit", "master-fees"), async (req, res) => {
  const value = z
    .object({
      providerCommissionPercent: z.number().nonnegative(),
      renterConvenienceFee: z.number().nonnegative(),
      gstPercent: z.number().nonnegative(),
      lateInterestDailyPercent: z.number().nonnegative(),
    })
    .parse(req.body);

  const row = await prisma.platformConfig.upsert({
    where: { key: "fee_config" },
    update: { value },
    create: { key: "fee_config", value },
  });
  res.json({ feeConfig: row.value });
});

router.get("/razorpay", requireAuth, requireAdminOrPerm("master-razorpay-edit", "master-razorpay"), async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({ where: { key: "razorpay_config" } });
  const raw = (row?.value as Record<string, unknown> | null) || null;
  if (!raw) {
    res.json({ razorpayConfig: null });
    return;
  }
  res.json({
    razorpayConfig: {
      ...raw,
      keySecret: (raw.keySecret as string) || "",
      webhookSecret: (raw.webhookSecret as string) || "",
      testKeyId:
        (raw.testKeyId as string) ||
        (!raw.isLiveMode ? (raw.keyId as string) || "" : ""),
      testKeySecret:
        (raw.testKeySecret as string) ||
        (!raw.isLiveMode ? (raw.keySecret as string) || "" : ""),
      testWebhookSecret:
        (raw.testWebhookSecret as string) ||
        (!raw.isLiveMode ? (raw.webhookSecret as string) || "" : ""),
      testWebhookUrl:
        (raw.testWebhookUrl as string) ||
        (!raw.isLiveMode ? (raw.webhookUrl as string) || "" : ""),
      liveKeyId:
        (raw.liveKeyId as string) ||
        (raw.isLiveMode ? (raw.keyId as string) || "" : ""),
      liveKeySecret:
        (raw.liveKeySecret as string) ||
        (raw.isLiveMode ? (raw.keySecret as string) || "" : ""),
      liveWebhookSecret:
        (raw.liveWebhookSecret as string) ||
        (raw.isLiveMode ? (raw.webhookSecret as string) || "" : ""),
      liveWebhookUrl:
        (raw.liveWebhookUrl as string) ||
        (raw.isLiveMode ? (raw.webhookUrl as string) || "" : ""),
      hasKeySecret: Boolean(raw.keySecret),
      hasWebhookSecret: Boolean(raw.webhookSecret),
    },
  });
});

router.put("/razorpay", requireAuth, requireAdminOrPerm("master-razorpay-edit", "master-razorpay"), async (req, res) => {
  const value = z
    .object({
      keyId: z.string(),
      keySecret: z.string().optional().default(""),
      webhookSecret: z.string().optional().default(""),
      webhookUrl: z.string().optional().default(""),
      testKeyId: z.string().optional().default(""),
      testKeySecret: z.string().optional().default(""),
      testWebhookSecret: z.string().optional().default(""),
      testWebhookUrl: z.string().optional().default(""),
      liveKeyId: z.string().optional().default(""),
      liveKeySecret: z.string().optional().default(""),
      liveWebhookSecret: z.string().optional().default(""),
      liveWebhookUrl: z.string().optional().default(""),
      isLiveMode: z.boolean(),
      currency: z.string(),
      autoRefundDeposit: z.boolean(),
    })
    .parse(req.body);

  const existingRow = await prisma.platformConfig.findUnique({ where: { key: "razorpay_config" } });
  const existingVal = (existingRow?.value as Record<string, unknown> | null) || {};
  const testKeyId = value.testKeyId.trim() || (!value.isLiveMode ? value.keyId.trim() : String(existingVal.testKeyId || ""));
  const testKeySecret = value.testKeySecret.trim() || (!value.isLiveMode ? value.keySecret.trim() : "") || String(existingVal.testKeySecret || "");
  const testWebhookSecret = value.testWebhookSecret.trim() || (!value.isLiveMode ? value.webhookSecret.trim() : "") || String(existingVal.testWebhookSecret || "");
  const testWebhookUrl = value.testWebhookUrl.trim() || (!value.isLiveMode ? value.webhookUrl.trim() : String(existingVal.testWebhookUrl || ""));

  const liveKeyId = value.liveKeyId.trim() || (value.isLiveMode ? value.keyId.trim() : String(existingVal.liveKeyId || ""));
  const liveKeySecret = value.liveKeySecret.trim() || (value.isLiveMode ? value.keySecret.trim() : "") || String(existingVal.liveKeySecret || "");
  const liveWebhookSecret = value.liveWebhookSecret.trim() || (value.isLiveMode ? value.webhookSecret.trim() : "") || String(existingVal.liveWebhookSecret || "");
  const liveWebhookUrl = value.liveWebhookUrl.trim() || (value.isLiveMode ? value.webhookUrl.trim() : String(existingVal.liveWebhookUrl || ""));

  const finalValue = {
    ...value,
    testKeyId,
    testKeySecret,
    testWebhookSecret,
    testWebhookUrl,
    liveKeyId,
    liveKeySecret,
    liveWebhookSecret,
    liveWebhookUrl,
    keyId: value.isLiveMode ? liveKeyId : testKeyId,
    keySecret: (value.isLiveMode ? liveKeySecret : testKeySecret) || value.keySecret.trim() || String(existingVal.keySecret || ""),
    webhookSecret: (value.isLiveMode ? liveWebhookSecret : testWebhookSecret) || value.webhookSecret.trim() || String(existingVal.webhookSecret || ""),
    webhookUrl: (value.isLiveMode ? liveWebhookUrl : testWebhookUrl) || value.webhookUrl.trim(),
  };

  await prisma.platformConfig.upsert({
    where: { key: "razorpay_config" },
    update: { value: finalValue },
    create: { key: "razorpay_config", value: finalValue },
  });
  res.json({
    razorpayConfig: {
      ...finalValue,
      keySecret: finalValue.keySecret || "",
      webhookSecret: finalValue.webhookSecret || "",
      hasKeySecret: Boolean(finalValue.keySecret),
      hasWebhookSecret: Boolean(finalValue.webhookSecret),
    },
  });
});

router.get("/identity-docs", async (_req, res) => {
  const identityDocs = await prisma.identityDocType.findMany({ where: { deletedAt: null } });
  res.json({ identityDocs });
});

router.post("/identity-docs", requireAuth, requireAdminOrPerm("master-docs-edit", "master-docs"), async (req, res) => {
  const data = z
    .object({
      name: z.string().min(1),
      isMandatoryDefault: z.boolean().default(false),
      isActive: z.boolean().default(true),
      description: z.string().optional(),
    })
    .parse(req.body);

  const doc = await prisma.identityDocType.create({
    data: {
      id: `doc-${Date.now()}`,
      ...data,
    },
  });
  res.status(201).json({ identityDoc: doc });
});

router.put("/identity-docs/:id", requireAuth, requireAdminOrPerm("master-docs-edit", "master-docs"), async (req, res) => {
  const id = String(req.params.id);
  const data = z
    .object({
      name: z.string().min(1).optional(),
      isMandatoryDefault: z.boolean().optional(),
      isActive: z.boolean().optional(),
      description: z.string().optional(),
    })
    .parse(req.body);

  const doc = await prisma.identityDocType.update({ where: { id }, data });
  res.json({ identityDoc: doc });
});

router.delete("/identity-docs/:id", requireAuth, requireAdminOrPerm("docs-soft-delete", "docs-hard-delete", "master-docs-edit", "master-docs"), async (req, res) => {
  const id = String(req.params.id);
  const mode = resolveDeleteAction({
    user: req.user!,
    requestedMode: req.query.mode,
    softPermKeys: ["docs-soft-delete", "master-docs-edit", "master-docs"],
    hardPermKeys: ["docs-hard-delete"],
  });

  if (mode === "hard") {
    await prisma.identityDocType.delete({ where: { id } });
  } else {
    await prisma.identityDocType.update({
      where: { id },
      data: { deletedAt: new Date(), deletedBy: req.user!.id },
    });
  }
  res.json({ success: true, mode });
});

router.post("/identity-docs/:id/restore", requireAuth, requireAdminOrPerm("docs-restore", "docs-hard-delete"), async (req, res) => {
  const id = String(req.params.id);
  const identityDoc = await prisma.identityDocType.update({
    where: { id },
    data: { deletedAt: null, deletedBy: null },
  });
  res.json({ success: true, identityDoc });
});

router.get("/pages", async (_req, res) => {
  const websitePages = await prisma.websitePage.findMany();
  res.json({ websitePages });
});

router.put("/pages/:slug", requireAuth, requireAdminOrPerm("master-pages-edit"), async (req, res) => {
  const slug = String(req.params.slug);
  const data = z
    .object({
      title: z.string().min(1).optional(),
      subtitle: z.string().optional(),
      content: z
        .array(
          z.object({
            heading: z.string(),
            body: z.string(),
          })
        )
        .optional(),
      lastUpdated: z.string().optional(),
      isPublished: z.boolean().optional(),
    })
    .parse(req.body);

  const lastUpdated = data.lastUpdated || new Date().toISOString().split("T")[0];
  const page = await prisma.websitePage.upsert({
    where: { slug },
    update: {
      ...data,
      lastUpdated,
    },
    create: {
      slug,
      title: data.title || slug,
      subtitle: data.subtitle || "",
      content: data.content || [],
      lastUpdated,
      isPublished: data.isPublished ?? true,
    },
  });
  res.json({ websitePage: page });

  if (slug === "terms") {
    const termsOrigin = getEmailSiteOrigin();
    // Notify all active registered users asynchronously when Terms & Conditions are updated
    void (async () => {
      try {
        const users = await prisma.user.findMany({
          where: { isActive: true },
          select: { email: true, firstName: true },
        });
        for (const u of users) {
          if (!u.email) continue;
          await sendEmail({
            to: u.email,
            subject: "RentZ Terms & Conditions Updated",
            html: renderRentzEmailHtml({
              title: "Updated Terms & Conditions",
              bodyHtml: `
                <p style="margin:0 0 12px;">Hi ${u.firstName || "there"},</p>
                <p style="margin:0 0 12px;">We have updated our <strong>Terms &amp; Conditions</strong> (effective ${lastUpdated}).</p>
                <p style="margin:0 0 16px;">Please review the updated terms at your convenience:</p>
                ${buildEmailCtaHtml(`${termsOrigin}/terms`, "View Terms & Conditions")}
              `,
            }),
          }).catch(() => {});
        }
      } catch {
        // ignore background notification failure
      }
    })();
  }
});

router.get("/faqs", async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({ where: { key: "help_faqs" } });
  res.json({ faqs: row?.value ?? DEFAULT_FAQS });
});

router.put("/faqs", requireAuth, requireAdminOrPerm("master-faq-edit", "master-faq"), async (req, res) => {
  const faqs = z
    .array(
      z.object({
        id: z.string().min(1),
        question: z.string().min(1),
        answer: z.string().min(1),
        linkLabel: z.string().optional().default(""),
        linkUrl: z.string().optional().default(""),
      })
    )
    .parse(req.body.faqs ?? req.body);

  await prisma.platformConfig.upsert({
    where: { key: "help_faqs" },
    update: { value: faqs },
    create: { key: "help_faqs", value: faqs },
  });
  res.json({ faqs });
});

router.get("/contact", async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({ where: { key: "contact_config" } });
  res.json({ contactConfig: row?.value ?? null });
});

router.put("/contact", requireAuth, requireAdminOrPerm("master-contact-reply", "master-contact"), async (req, res) => {
  const value = z
    .object({
      officeTitle: z.string(),
      officeAddress: z.string(),
      phones: z.string(),
      workingHours: z.string(),
      supportEmail: z.string().email(),
      mapQuery: z.string(),
    })
    .parse(req.body);

  const row = await prisma.platformConfig.upsert({
    where: { key: "contact_config" },
    update: { value },
    create: { key: "contact_config", value },
  });
  res.json({ contactConfig: row.value });
});

router.get("/smtp", requireAuth, requireAdminOrPerm("master-smtp-edit", "master-smtp"), async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({ where: { key: "smtp_config" } });
  const raw = (row?.value as Record<string, unknown> | null) || null;
  if (!raw) {
    res.json({ smtpConfig: null });
    return;
  }
  res.json({
    smtpConfig: {
      ...raw,
      pass: (raw.pass as string) || "",
      hasPassword: Boolean(raw.pass),
    },
  });
});

router.put("/smtp", requireAuth, requireAdminOrPerm("master-smtp-edit", "master-smtp"), async (req, res) => {
  const value = z
    .object({
      provider: z.string().default("zoho"),
      host: z.string().default("smtp.zoho.in"),
      port: z.number().int().positive().default(465),
      secure: z.boolean().default(true),
      user: z.string(),
      pass: z.string().optional().default(""),
      fromName: z.string().default("RentZ Marketplace"),
      fromEmail: z.string().default("noreply@rentz.in"),
      isActive: z.boolean().default(true),
    })
    .parse(req.body);

  const existingRow = await prisma.platformConfig.findUnique({ where: { key: "smtp_config" } });
  const existingVal = (existingRow?.value as Record<string, unknown> | null) || {};
  const finalPass = value.pass.trim() || String(existingVal.pass || "");
  if (!finalPass) {
    res.status(400).json({ error: "App Password is required when configuring SMTP for the first time." });
    return;
  }
  const finalValue = { ...value, pass: finalPass };

  await prisma.platformConfig.upsert({
    where: { key: "smtp_config" },
    update: { value: finalValue },
    create: { key: "smtp_config", value: finalValue },
  });
  res.json({
    smtpConfig: {
      ...finalValue,
      pass: finalValue.pass || "",
      hasPassword: true,
    },
  });
});

router.post("/smtp/test", requireAuth, requireAdminOrPerm("master-smtp-edit", "master-smtp"), async (req, res) => {
  const { to } = z.object({ to: z.string().email() }).parse(req.body);
  const siteOrigin = getEmailSiteOrigin();
  const result = await sendEmail({
    to,
    subject: "RentZ Zoho SMTP Test Email",
    html: renderRentzEmailHtml({
      title: "Zoho SMTP Test Successful",
      bodyHtml: `
        <p style="margin:0 0 12px;">Your Zoho Mail SMTP configuration in RentZ is working and delivering branded emails properly.</p>
        ${buildEmailCtaHtml(`${siteOrigin}/admin/master/smtp`, "Open RentZ Admin")}
      `,
    }),
    text: `Your Zoho Mail SMTP configuration in RentZ is working! Open RentZ: ${siteOrigin}`,
  });
  res.json(result);
});

router.get("/cashfree", requireAuth, requireAdminOrPerm("master-cashfree-edit", "master-cashfree"), async (_req, res) => {
  const cashfreeConfig = await getCashfreeConfigFromDb();
  res.json({
    cashfreeConfig: {
      ...cashfreeConfig,
      clientSecret: cashfreeConfig.clientSecret || "",
      hasClientSecret: Boolean(cashfreeConfig.clientSecret),
    },
  });
});

router.put("/cashfree", requireAuth, requireAdminOrPerm("master-cashfree-edit", "master-cashfree"), async (req, res) => {
  const value = z
    .object({
      clientId: z.string().default(""),
      clientSecret: z.string().default(""),
      environment: z.enum(["sandbox", "production"]).default("sandbox"),
      ekycMode: z.enum(["manual", "automatic"]).default("manual"),
      lenderEkycMode: z.enum(["manual", "automatic"]).optional().default("manual"),
      highValueThreshold: z.number().min(0).default(5000),
      ekycExpiryDays: z.number().min(1).default(365),
      extensionDeadlineHours: z.number().min(1).default(36),
    })
    .parse(req.body);

  const existing = await getCashfreeConfigFromDb();
  const finalValue = {
    ...value,
    clientSecret: value.clientSecret.trim() || existing.clientSecret || "",
  };

  await prisma.platformConfig.upsert({
    where: { key: "cashfree_config" },
    update: { value: finalValue },
    create: { key: "cashfree_config", value: finalValue },
  });
  res.json({
    cashfreeConfig: {
      ...finalValue,
      clientSecret: finalValue.clientSecret || "",
      hasClientSecret: Boolean(finalValue.clientSecret),
    },
  });
});

router.get("/verification-criteria", requireAuth, requireRole("admin"), async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({
    where: { key: "verification_criteria" },
  });
  res.json({ criteria: row?.value ?? DEFAULT_VERIFICATION_CRITERIA });
});

router.put("/verification-criteria", requireAuth, requireAdminOrPerm("master-cashfree-edit", "master-cashfree"), async (req, res) => {
  const { criteria } = z
    .object({
      criteria: z.array(
        z.object({
          id: z.string().min(1),
          title: z.string().min(2),
          requireCheckbox: z.boolean().default(true),
          requireComment: z.boolean().default(false),
          isActive: z.boolean().default(true),
        })
      ),
    })
    .parse(req.body);

  const row = await prisma.platformConfig.upsert({
    where: { key: "verification_criteria" },
    update: { value: criteria },
    create: { key: "verification_criteria", value: criteria },
  });
  res.json({ criteria: row.value });
});

const ekycFieldSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  type: z.enum(["text", "date"]),
  required: z.boolean().default(true),
  placeholder: z.string().optional().default(""),
  minLength: z.number().int().nonnegative().optional(),
  maxLength: z.number().int().positive().optional(),
  charPattern: z.string().optional().default(""),
  maskForUser: z.boolean().optional().default(false),
  maskForEmployee: z.boolean().optional().default(false),
  maskFirstChars: z.number().int().nonnegative().optional().default(0),
  maskLastChars: z.number().int().nonnegative().optional().default(0),
});

const ekycSetupSchema = z.object({
  documents: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      description: z.string().optional().default(""),
      isRequired: z.boolean().default(true),
      allowPdfOrImage: z.boolean().default(true),
      fields: z.array(ekycFieldSchema).default([]),
    })
  ),
});

router.get("/ekyc-setup/:target", async (req, res) => {
  const target = req.params.target === "lender" ? "lender" : "customer";
  const key = target === "lender" ? "ekyc_setup_lender" : "ekyc_setup_customer";
  const row = await prisma.platformConfig.findUnique({ where: { key } });
  const fallback = target === "lender" ? DEFAULT_EKYC_SETUP_LENDER : DEFAULT_EKYC_SETUP_CUSTOMER;
  res.json({ target, setup: row?.value ?? fallback });
});

router.put(
  "/ekyc-setup/:target",
  requireAuth,
  requireAdminOrPerm("users-ekyc-setup", "lenders-ekyc-setup", "master-docs", "master-cashfree"),
  async (req, res) => {
    const target = req.params.target === "lender" ? "lender" : "customer";
    const key = target === "lender" ? "ekyc_setup_lender" : "ekyc_setup_customer";
    const setup = ekycSetupSchema.parse(req.body);
    const row = await prisma.platformConfig.upsert({
      where: { key },
      update: { value: setup },
      create: { key, value: setup },
    });
    res.json({ target, setup: row.value });
  }
);

router.get("/customer-verification-rules", async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({
    where: { key: "customer_verification_rules" },
  });
  res.json({ rules: row?.value ?? DEFAULT_CUSTOMER_VERIFICATION_RULES });
});

router.put(
  "/customer-verification-rules",
  requireAuth,
  requireAdminOrPerm("orders-verifications", "orders-view", "master-cashfree"),
  async (req, res) => {
    const rules = z
      .object({
        enabled: z.boolean().default(true),
        requireForAll: z.boolean().default(false),
        minItemValue: z.number().nonnegative().default(5000),
        minDailyRate: z.number().nonnegative().default(0),
        requireForLowRatingBelow: z.number().min(0).max(5).default(4.0),
        requireForOverdueOrRejectedHistory: z.boolean().default(true),
        requireForUnverifiedEkyc: z.boolean().default(true),
      })
      .parse(req.body);

    const row = await prisma.platformConfig.upsert({
      where: { key: "customer_verification_rules" },
      update: { value: rules },
      create: { key: "customer_verification_rules", value: rules },
    });
    res.json({ rules: row.value });
  }
);

router.get("/legal-agreement", async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({
    where: { key: "legal_agreement_config" },
  });
  res.json({ legalAgreementConfig: row?.value ?? DEFAULT_LEGAL_AGREEMENT_CONFIG });
});

router.put(
  "/legal-agreement",
  requireAuth,
  requireAdminOrPerm("master-agreement", "master-pages", "master-docs"),
  async (req, res) => {
    const cfg = z
      .object({
        title: z.string().min(2),
        templateBody: z.string().min(5),
        termsBullets: z.array(z.string()).default([]),
        fields: z
          .array(
            z.object({
              id: z.string().min(1),
              label: z.string().min(1),
              key: z.string().min(1),
              type: z.enum(["text", "checkbox", "signature"]).default("text"),
              required: z.boolean().default(true),
            })
          )
          .default([]),
      })
      .parse(req.body);

    const row = await prisma.platformConfig.upsert({
      where: { key: "legal_agreement_config" },
      update: { value: cfg },
      create: { key: "legal_agreement_config", value: cfg },
    });
    res.json({ legalAgreementConfig: row.value });
  }
);

router.get(
  "/google-maps",
  requireAuth,
  requireAdminOrPerm("master-maps", "master-contact", "master-hubs"),
  async (_req, res) => {
    const row = await prisma.platformConfig.findUnique({
      where: { key: "google_maps_config" },
    });
    const raw = (row?.value as typeof DEFAULT_GOOGLE_MAPS_CONFIG | undefined) ?? DEFAULT_GOOGLE_MAPS_CONFIG;
    res.json({
      googleMapsConfig: {
        ...DEFAULT_GOOGLE_MAPS_CONFIG,
        ...raw,
        apiKey: raw.apiKey || "",
        hasApiKey: Boolean(raw.apiKey),
      },
    });
  }
);

router.put(
  "/google-maps",
  requireAuth,
  requireAdminOrPerm("master-maps", "master-contact", "master-hubs"),
  async (req, res) => {
    const incoming = z
      .object({
        provider: z.enum(["osm", "google"]).default("osm"),
        apiKey: z.string().optional().default(""),
        enabled: z.boolean().default(true),
        enablePlacesAutocomplete: z.boolean().default(true),
        enableGeocoding: z.boolean().default(true),
        defaultCountry: z.string().min(2).max(4).default("IN"),
        defaultLat: z.number().default(13.3525),
        defaultLng: z.number().default(74.7928),
        defaultZoom: z.number().int().min(3).max(20).default(12),
      })
      .parse(req.body);

    const existingRow = await prisma.platformConfig.findUnique({
      where: { key: "google_maps_config" },
    });
    const existing = (existingRow?.value as typeof DEFAULT_GOOGLE_MAPS_CONFIG | undefined) ?? DEFAULT_GOOGLE_MAPS_CONFIG;

    const finalValue = {
      ...incoming,
      apiKey: incoming.apiKey.trim() || existing.apiKey || "",
    };

    await prisma.platformConfig.upsert({
      where: { key: "google_maps_config" },
      update: { value: finalValue },
      create: { key: "google_maps_config", value: finalValue },
    });

    res.json({
      googleMapsConfig: {
        ...finalValue,
        apiKey: finalValue.apiKey || "",
        hasApiKey: Boolean(finalValue.apiKey),
      },
    });
  }
);

router.get(
  "/google-auth",
  requireAuth,
  requireAdminOrPerm("master-google-auth", "master-maps", "master-cashfree"),
  async (_req, res) => {
    const row = await prisma.platformConfig.findUnique({
      where: { key: "google_auth_config" },
    });
    const raw =
      (row?.value as typeof DEFAULT_GOOGLE_AUTH_CONFIG | undefined) ??
      DEFAULT_GOOGLE_AUTH_CONFIG;
    res.json({
      googleAuthConfig: {
        enabled: raw.enabled !== false,
        clientId: (raw.clientId || "").trim(),
        clientSecret: (raw.clientSecret || "").trim(),
        hasClientSecret: Boolean((raw.clientSecret || "").trim()),
      },
    });
  }
);

router.put(
  "/google-auth",
  requireAuth,
  requireAdminOrPerm("master-google-auth", "master-maps", "master-cashfree"),
  async (req, res) => {
    const incoming = z
      .object({
        enabled: z.boolean().default(true),
        clientId: z.string().optional().default(""),
        clientSecret: z.string().optional().default(""),
      })
      .parse(req.body);

    const existingRow = await prisma.platformConfig.findUnique({
      where: { key: "google_auth_config" },
    });
    const existing =
      (existingRow?.value as typeof DEFAULT_GOOGLE_AUTH_CONFIG | undefined) ??
      DEFAULT_GOOGLE_AUTH_CONFIG;

    const finalValue = {
      enabled: incoming.enabled,
      clientId: incoming.clientId.trim() || existing.clientId || "",
      clientSecret: incoming.clientSecret.trim() || existing.clientSecret || "",
    };

    await prisma.platformConfig.upsert({
      where: { key: "google_auth_config" },
      update: { value: finalValue },
      create: { key: "google_auth_config", value: finalValue },
    });

    res.json({
      googleAuthConfig: {
        enabled: finalValue.enabled,
        clientId: finalValue.clientId,
        clientSecret: finalValue.clientSecret || "",
        hasClientSecret: Boolean(finalValue.clientSecret),
      },
    });
  }
);

router.get(
  "/sms",
  requireAuth,
  requireAdminOrPerm("master-sms", "master-smtp"),
  async (_req, res) => {
    const cfg = await getSmsConfigFromDb();
    res.json({
      smsConfig: {
        ...cfg,
        apiKey: cfg.apiKey || "",
        hasApiKey: Boolean(cfg.apiKey),
      },
    });
  }
);

router.put(
  "/sms",
  requireAuth,
  requireAdminOrPerm("master-sms", "master-smtp"),
  async (req, res) => {
    const incoming = z
      .object({
        enabled: z.boolean().default(false),
        provider: z.enum(["webhook", "msg91", "fast2sms", "twilio"]).default("webhook"),
        webhookUrl: z.string().optional().default(""),
        apiKey: z.string().optional().default(""),
        senderId: z.string().optional().default("RENTZ"),
        templateId: z.string().optional().default(""),
        templates: z
          .array(
            z.object({
              id: z.string(),
              eventKey: z.string().min(1),
              name: z.string().min(1),
              templateId: z.string().optional().default(""),
              senderId: z.string().optional(),
              body: z.string().min(1),
              isActive: z.boolean().default(true),
            })
          )
          .optional(),
      })
      .parse(req.body);

    const existing = await getSmsConfigFromDb();
    const finalValue = {
      ...incoming,
      apiKey: incoming.apiKey.trim() || existing.apiKey || "",
      templates: incoming.templates ?? existing.templates,
    };

    await prisma.platformConfig.upsert({
      where: { key: "sms_config" },
      update: { value: finalValue as object },
      create: { key: "sms_config", value: finalValue as object },
    });

    res.json({
      smsConfig: {
        ...finalValue,
        apiKey: finalValue.apiKey || "",
        hasApiKey: Boolean(finalValue.apiKey),
      },
    });
  }
);

router.post(
  "/sms-test",
  requireAuth,
  requireAdminOrPerm("master-sms", "master-smtp"),
  async (req, res) => {
    const { phone } = z.object({ phone: z.string().min(6) }).parse(req.body);
    const result = await sendSms(
      phone,
      "RentZ Test SMS: Your SMS gateway configuration is working!"
    );
    res.json(result);
  }
);

export default router;
