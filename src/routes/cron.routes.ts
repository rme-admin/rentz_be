import { Router } from "express";
import { processDraftOrderRemindersAndCleanup } from "../services/draftReminder.service";

const router = Router();

// POST /api/cron/run — External cron trigger for draft reminders & 24h cleanup
// (Works cleanly on serverless/AppSail deployments where in-process setInterval may sleep)
router.post("/run", async (_req, res) => {
  await processDraftOrderRemindersAndCleanup();
  res.json({
    ok: true,
    ranAt: new Date().toISOString(),
  });
});

export default router;
