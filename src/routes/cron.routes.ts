import { Router } from "express";
import { processDraftOrderRemindersAndCleanup } from "../services/draftReminder.service";

const router = Router();

// POST /api/cron/run — External cron trigger for draft reminders & 24h cleanup
// (Works cleanly on serverless/AppSail deployments where in-process setInterval may sleep)
router.post("/run", async (req, res) => {
  const configuredSecret = process.env.CRON_SECRET?.trim();
  if (configuredSecret) {
    const provided =
      req.get("x-cron-secret") ||
      req.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
    if (provided !== configuredSecret) {
      res.status(401).json({ error: "Unauthorized cron trigger" });
      return;
    }
  }
  await processDraftOrderRemindersAndCleanup();
  res.json({
    ok: true,
    ranAt: new Date().toISOString(),
  });
});

export default router;
