import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireRole, requireAdminOrPerm } from "../middleware/auth";
import { sendEmail } from "../services/email.service";
import { getCashfreeConfigFromDb } from "../services/cashfree.service";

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

router.get("/bootstrap", async (_req, res) => {
  const [hubs, categories, configs, identityDocs, websitePages] = await Promise.all([
    prisma.pickupHub.findMany({ orderBy: { name: "asc" } }),
    prisma.productCategory.findMany({ orderBy: { name: "asc" } }),
    prisma.platformConfig.findMany(),
    prisma.identityDocType.findMany(),
    prisma.websitePage.findMany(),
  ]);

  const cfgMap = new Map(configs.map((c) => [c.key, c.value]));
  const cashfreeCfg = await getCashfreeConfigFromDb();

  res.json({
    hubs,
    categories,
    feeConfig: cfgMap.get("fee_config") ?? null,
    contactConfig: cfgMap.get("contact_config") ?? null,
    highValueThreshold: cashfreeCfg.highValueThreshold,
    ekycMode: cashfreeCfg.ekycMode,
    ekycExpiryDays: cashfreeCfg.ekycExpiryDays,
    extensionDeadlineHours: cashfreeCfg.extensionDeadlineHours,
    verificationCriteria: cfgMap.get("verification_criteria") ?? DEFAULT_VERIFICATION_CRITERIA,
    faqs: cfgMap.get("help_faqs") ?? DEFAULT_FAQS,
    identityDocs,
    websitePages,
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
      keySecret: "",
      webhookSecret: "",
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
      isLiveMode: z.boolean(),
      currency: z.string(),
      autoRefundDeposit: z.boolean(),
    })
    .parse(req.body);

  const existingRow = await prisma.platformConfig.findUnique({ where: { key: "razorpay_config" } });
  const existingVal = (existingRow?.value as Record<string, unknown> | null) || {};
  const finalValue = {
    ...value,
    keySecret: value.keySecret.trim() || String(existingVal.keySecret || ""),
    webhookSecret: value.webhookSecret.trim() || String(existingVal.webhookSecret || ""),
  };

  await prisma.platformConfig.upsert({
    where: { key: "razorpay_config" },
    update: { value: finalValue },
    create: { key: "razorpay_config", value: finalValue },
  });
  res.json({
    razorpayConfig: {
      ...finalValue,
      keySecret: "",
      webhookSecret: "",
      hasKeySecret: Boolean(finalValue.keySecret),
      hasWebhookSecret: Boolean(finalValue.webhookSecret),
    },
  });
});

router.get("/identity-docs", async (_req, res) => {
  const identityDocs = await prisma.identityDocType.findMany();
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

router.delete("/identity-docs/:id", requireAuth, requireAdminOrPerm("master-docs-edit", "master-docs"), async (req, res) => {
  const id = String(req.params.id);
  await prisma.identityDocType.delete({ where: { id } });
  res.json({ success: true });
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
    // Notify all active registered users asynchronously when Terms & Conditions are updated
    void (async () => {
      try {
        const users = await prisma.user.findMany({
          where: { isActive: true },
          select: { email: true, firstName: true },
        });
        const frontendUrl = process.env.FRONTEND_URL || "https://rentz.live";
        for (const u of users) {
          if (!u.email) continue;
          await sendEmail({
            to: u.email,
            subject: "RentZ Terms & Conditions Updated",
            html: `
              <div style="font-family:sans-serif;max-width:560px;margin:auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;">
                <h2 style="color:#059669;margin-top:0;">Updated Terms &amp; Conditions</h2>
                <p>Hi ${u.firstName || "there"},</p>
                <p>We have updated our <strong>Terms &amp; Conditions</strong> (effective ${lastUpdated}).</p>
                <p>Please review the updated terms at your convenience:</p>
                <p style="margin:20px 0;">
                  <a href="${frontendUrl}/terms" style="background:#059669;color:#ffffff;padding:10px 20px;border-radius:999px;text-decoration:none;font-weight:bold;">View Terms &amp; Conditions</a>
                </p>
                <p style="color:#64748b;font-size:12px;">If you have any questions, contact us at support@rentz.live.</p>
              </div>
            `,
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
      pass: "",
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
      pass: "",
      hasPassword: true,
    },
  });
});

router.post("/smtp/test", requireAuth, requireAdminOrPerm("master-smtp-edit", "master-smtp"), async (req, res) => {
  const { to } = z.object({ to: z.string().email() }).parse(req.body);
  const result = await sendEmail({
    to,
    subject: "RentZ Zoho SMTP Test Email",
    html: `<p>Your Zoho Mail SMTP configuration in RentZ is working!</p>`,
    text: "Your Zoho Mail SMTP configuration in RentZ is working!",
  });
  res.json(result);
});

router.get("/cashfree", requireAuth, requireAdminOrPerm("master-cashfree-edit", "master-cashfree"), async (_req, res) => {
  const cashfreeConfig = await getCashfreeConfigFromDb();
  res.json({
    cashfreeConfig: {
      ...cashfreeConfig,
      clientSecret: "",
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
      clientSecret: "",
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

export default router;
