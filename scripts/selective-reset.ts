import fs from "node:fs";
import path from "node:path";
import "dotenv/config";
import { prisma } from "../src/config/prisma";
import { ensureDefaultPermissions } from "../src/routes/rbac.routes";

const args = process.argv.slice(2);
const isDryRun = args.includes("--dry-run");
const skipBackup = args.includes("--no-backup");
const emailArg = args.find((a) => a.startsWith("--admin-email="));
const ADMIN_EMAIL = emailArg ? emailArg.split("=")[1].trim().toLowerCase() : null;

// PlatformConfig keys preserved across resets (API/gateway keys, SMTP, SMS, Maps, Google Auth, Fees)
const KEPT_CONFIG_KEYS = new Set([
  "razorpay_config",
  "smtp_config",
  "cashfree_config",
  "google_maps_config",
  "google_auth_config",
  "sms_config",
  "fee_config",
]);

const KEPT_ROLE_NAMES = new Set(["user", "admin", "lender"]);

const EMPTY_WEBSITE_PAGES = [
  { slug: "about", title: "About Us", content: "" },
  { slug: "privacy", title: "Privacy Policy", content: "" },
  { slug: "terms", title: "Terms and Conditions", content: "" },
];

async function createBackupSnapshot() {
  const backupDir = path.resolve(process.cwd(), "backups");
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(backupDir, `db_backup_${stamp}.json`);

  const [
    users,
    sessions,
    pickupHubs,
    productCategories,
    items,
    itemPickupHubs,
    rentalRequests,
    wishlistItems,
    platformConfigs,
    identityDocTypes,
    websitePages,
    contactEnquiries,
    rbacPermissions,
    rbacRoles,
    ekycRecords,
    letterheadPrints,
    draftOrders,
  ] = await Promise.all([
    prisma.user.findMany(),
    prisma.session.findMany(),
    prisma.pickupHub.findMany(),
    prisma.productCategory.findMany(),
    prisma.item.findMany(),
    prisma.itemPickupHub.findMany(),
    prisma.rentalRequest.findMany(),
    prisma.wishlistItem.findMany(),
    prisma.platformConfig.findMany(),
    prisma.identityDocType.findMany(),
    prisma.websitePage.findMany(),
    prisma.contactEnquiry.findMany(),
    prisma.rbacPermission.findMany(),
    prisma.rbacRole.findMany(),
    prisma.ekycRecord.findMany(),
    prisma.letterheadPrint.findMany(),
    prisma.draftOrder.findMany(),
  ]);

  const snapshot = {
    createdAt: new Date().toISOString(),
    data: {
      users,
      sessions,
      pickupHubs,
      productCategories,
      items,
      itemPickupHubs,
      rentalRequests,
      wishlistItems,
      platformConfigs,
      identityDocTypes,
      websitePages,
      contactEnquiries,
      rbacPermissions,
      rbacRoles,
      ekycRecords,
      letterheadPrints,
      draftOrders,
    },
  };

  fs.writeFileSync(backupPath, JSON.stringify(snapshot, null, 2), "utf8");
  return backupPath;
}

async function run() {
  console.log("RentZ Selective DB Reset");
  console.log(
    `- Preserving admin account(s): ${ADMIN_EMAIL || "all accounts with role = 'admin'"}`
  );
  console.log(`- Mode: ${isDryRun ? "DRY RUN (no changes written)" : "LIVE RESET"}`);

  const adminUsers = await prisma.user.findMany({
    where: ADMIN_EMAIL ? { email: ADMIN_EMAIL } : { role: "admin" },
    select: { id: true, email: true },
  });

  if (adminUsers.length === 0) {
    throw new Error(
      `No admin user found (${ADMIN_EMAIL || "role = 'admin'"}). Aborting reset so you do not lose admin access.`
    );
  }
  const preservedAdminIds = adminUsers.map((u) => u.id);

  if (!skipBackup && !isDryRun) {
    const backupFile = await createBackupSnapshot();
    console.log(`Backup written to: ${backupFile}`);
  }

  const allRoles = await prisma.rbacRole.findMany();
  const rolesToDelete = allRoles.filter(
    (r) => !KEPT_ROLE_NAMES.has(r.name.trim().toLowerCase())
  );

  const allConfigs = await prisma.platformConfig.findMany({
    select: { key: true },
  });
  const configsToDelete = allConfigs.filter((c) => !KEPT_CONFIG_KEYS.has(c.key));
  const configsToKeep = allConfigs.filter((c) => KEPT_CONFIG_KEYS.has(c.key));

  const counts = {
    usersToDelete: await prisma.user.count({
      where: { id: { notIn: preservedAdminIds } },
    }),
    sessionsToDelete: await prisma.session.count(),
    itemsToDelete: await prisma.item.count(),
    hubsToDelete: await prisma.pickupHub.count(),
    rentalsToDelete: await prisma.rentalRequest.count(),
    wishlistsToDelete: await prisma.wishlistItem.count(),
    draftsToDelete: await prisma.draftOrder.count(),
    ekycToDelete: await prisma.ekycRecord.count(),
    enquiriesToDelete: await prisma.contactEnquiry.count(),
    letterheadsToDelete: await prisma.letterheadPrint.count(),
    identityDocsToDelete: await prisma.identityDocType.count(),
    rolesToDelete: rolesToDelete.map((r) => r.name),
    configsToDelete: configsToDelete.map((c) => c.key),
    configsKept: configsToKeep.map((c) => c.key),
    categoriesKept: await prisma.productCategory.count(),
  };

  console.log("Summary:", JSON.stringify(counts, null, 2));

  if (isDryRun) {
    console.log("Dry run complete. No database records were modified.");
    return;
  }

  await prisma.$transaction(async (tx) => {
    await tx.draftOrder.deleteMany();
    await tx.wishlistItem.deleteMany();
    await tx.itemReview.deleteMany();
    await tx.rentalRequest.deleteMany();
    await tx.itemPickupHub.deleteMany();
    await tx.item.deleteMany();
    await tx.pickupHub.deleteMany();
    await tx.ekycRecord.deleteMany();
    await tx.session.deleteMany();
    await tx.contactEnquiry.deleteMany();
    await tx.letterheadPrint.deleteMany();
    await tx.identityDocType.deleteMany();

    if (configsToDelete.length > 0) {
      await tx.platformConfig.deleteMany({
        where: { key: { in: configsToDelete.map((c) => c.key) } },
      });
    }

    await tx.user.deleteMany({
      where: { id: { notIn: preservedAdminIds } },
    });

    await tx.user.updateMany({
      where: { id: { in: preservedAdminIds } },
      data: {
        role: "admin",
        isActive: true,
        deletedAt: null,
        deletedBy: null,
      },
    });

    if (rolesToDelete.length > 0) {
      await tx.rbacRole.deleteMany({
        where: { id: { in: rolesToDelete.map((r) => r.id) } },
      });
    }

    const today = new Date().toISOString().split("T")[0];
    await tx.websitePage.deleteMany();
    for (const page of EMPTY_WEBSITE_PAGES) {
      await tx.websitePage.create({
        data: {
          ...page,
          lastUpdated: today,
        },
      });
    }
  });

  await ensureDefaultPermissions();

  const permCount = await prisma.rbacPermission.count();
  const keptRoles = await prisma.rbacRole.findMany({ select: { name: true } });
  console.log(`Done! Synced ${permCount} permissions. Remaining roles:`, keptRoles.map((r) => r.name));
}

run()
  .catch((err) => {
    console.error("Selective reset failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
