import { prisma } from "../config/prisma";
import { sendDraftOrderReminderEmail } from "./email.service";

const MIN_MS = 60 * 1000;
const FIFTEEN_MIN_MS = 15 * MIN_MS;
const THIRTY_MIN_MS = 30 * MIN_MS;
const EIGHT_HOURS_MS = 8 * 60 * MIN_MS;

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let isRunning = false;

export async function processDraftOrderRemindersAndCleanup(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try {
    const now = new Date();

    // 1. Auto-clear drafts older than 24 hours (expiresAt < now)
    await prisma.draftOrder.deleteMany({
      where: { expiresAt: { lt: now } },
    });

    // 2. Check active drafts for 15m, 30m, and 8h reminders
    const drafts = await prisma.draftOrder.findMany({
      where: {
        OR: [
          { reminder15mSent: false },
          { reminder30mSent: false },
          { reminder8hSent: false },
        ],
      },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            isActive: true,
            deletedAt: true,
          },
        },
      },
    });

    for (const draft of drafts) {
      if (!draft.user || !draft.user.isActive || draft.user.deletedAt || !draft.user.email) {
        continue;
      }

      const ageMs = now.getTime() - draft.updatedAt.getTime();
      const renterName = `${draft.user.firstName} ${draft.user.lastName}`.trim() || "Customer";

      if (ageMs >= EIGHT_HOURS_MS && !draft.reminder8hSent) {
        await sendDraftOrderReminderEmail({
          to: draft.user.email,
          renterName,
          itemTitle: draft.itemTitle,
          itemId: draft.itemId,
          stageLabel: "8-hour",
        }).catch(() => {});
        await prisma.draftOrder.update({
          where: { id: draft.id },
          data: { reminder15mSent: true, reminder30mSent: true, reminder8hSent: true },
        });
      } else if (ageMs >= THIRTY_MIN_MS && !draft.reminder30mSent) {
        await sendDraftOrderReminderEmail({
          to: draft.user.email,
          renterName,
          itemTitle: draft.itemTitle,
          itemId: draft.itemId,
          stageLabel: "30-minute",
        }).catch(() => {});
        await prisma.draftOrder.update({
          where: { id: draft.id },
          data: { reminder15mSent: true, reminder30mSent: true },
        });
      } else if (ageMs >= FIFTEEN_MIN_MS && !draft.reminder15mSent) {
        await sendDraftOrderReminderEmail({
          to: draft.user.email,
          renterName,
          itemTitle: draft.itemTitle,
          itemId: draft.itemId,
          stageLabel: "15-minute",
        }).catch(() => {});
        await prisma.draftOrder.update({
          where: { id: draft.id },
          data: { reminder15mSent: true },
        });
      }
    }
  } catch (err) {
    console.error("DraftOrder reminder/cleanup tick failed:", err);
  } finally {
    isRunning = false;
  }
}

export function startDraftReminderScheduler(): void {
  if (schedulerTimer) return;
  // Run once on startup and then every 60 seconds
  void processDraftOrderRemindersAndCleanup();
  schedulerTimer = setInterval(() => {
    void processDraftOrderRemindersAndCleanup();
  }, 60 * 1000);
}
