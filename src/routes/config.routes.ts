import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { requireAuth, requireRole } from "../middleware/auth";
import { sendEmail } from "../services/email.service";
import { getCashfreeConfigFromDb } from "../services/cashfree.service";

const router = Router();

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
    identityDocs,
    websitePages,
  });
});

router.get("/fees", async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({ where: { key: "fee_config" } });
  res.json({ feeConfig: row?.value ?? null });
});

router.put("/fees", requireAuth, requireRole("admin"), async (req, res) => {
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

router.get("/razorpay", requireAuth, requireRole("admin"), async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({ where: { key: "razorpay_config" } });
  res.json({ razorpayConfig: row?.value ?? null });
});

router.put("/razorpay", requireAuth, requireRole("admin"), async (req, res) => {
  const value = z
    .object({
      keyId: z.string(),
      keySecret: z.string(),
      webhookSecret: z.string(),
      isLiveMode: z.boolean(),
      currency: z.string(),
      autoRefundDeposit: z.boolean(),
    })
    .parse(req.body);

  const row = await prisma.platformConfig.upsert({
    where: { key: "razorpay_config" },
    update: { value },
    create: { key: "razorpay_config", value },
  });
  res.json({ razorpayConfig: row.value });
});

router.get("/identity-docs", async (_req, res) => {
  const identityDocs = await prisma.identityDocType.findMany();
  res.json({ identityDocs });
});

router.post("/identity-docs", requireAuth, requireRole("admin"), async (req, res) => {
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

router.put("/identity-docs/:id", requireAuth, requireRole("admin"), async (req, res) => {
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

router.delete("/identity-docs/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const id = String(req.params.id);
  await prisma.identityDocType.delete({ where: { id } });
  res.json({ success: true });
});

router.get("/pages", async (_req, res) => {
  const websitePages = await prisma.websitePage.findMany();
  res.json({ websitePages });
});

router.put("/pages/:slug", requireAuth, requireRole("admin"), async (req, res) => {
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
});

router.get("/contact", async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({ where: { key: "contact_config" } });
  res.json({ contactConfig: row?.value ?? null });
});

router.put("/contact", requireAuth, requireRole("admin"), async (req, res) => {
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

router.get("/smtp", requireAuth, requireRole("admin"), async (_req, res) => {
  const row = await prisma.platformConfig.findUnique({ where: { key: "smtp_config" } });
  res.json({ smtpConfig: row?.value ?? null });
});

router.put("/smtp", requireAuth, requireRole("admin"), async (req, res) => {
  const value = z
    .object({
      provider: z.string().default("zoho"),
      host: z.string().default("smtp.zoho.in"),
      port: z.number().int().positive().default(465),
      secure: z.boolean().default(true),
      user: z.string(),
      pass: z.string(),
      fromName: z.string().default("RentZ Marketplace"),
      fromEmail: z.string().default("noreply@rentz.in"),
      isActive: z.boolean().default(true),
    })
    .parse(req.body);

  const row = await prisma.platformConfig.upsert({
    where: { key: "smtp_config" },
    update: { value },
    create: { key: "smtp_config", value },
  });
  res.json({ smtpConfig: row.value });
});

router.post("/smtp/test", requireAuth, requireRole("admin"), async (req, res) => {
  const { to } = z.object({ to: z.string().email() }).parse(req.body);
  const result = await sendEmail({
    to,
    subject: "RentZ Zoho SMTP Test Email",
    html: `<p>Your Zoho Mail SMTP configuration in RentZ is working!</p>`,
    text: "Your Zoho Mail SMTP configuration in RentZ is working!",
  });
  res.json(result);
});

router.get("/cashfree", requireAuth, requireRole("admin"), async (_req, res) => {
  const cashfreeConfig = await getCashfreeConfigFromDb();
  res.json({ cashfreeConfig });
});

router.put("/cashfree", requireAuth, requireRole("admin"), async (req, res) => {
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

  const row = await prisma.platformConfig.upsert({
    where: { key: "cashfree_config" },
    update: { value },
    create: { key: "cashfree_config", value },
  });
  res.json({ cashfreeConfig: row.value });
});

export default router;
