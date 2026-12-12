import app from "./app";
import { env } from "./config/env";
import { prisma } from "./config/prisma";
import { startDraftReminderScheduler } from "./services/draftReminder.service";

async function start() {
  try {
    await prisma.$connect();
    console.log("Connected to MySQL database via Prisma.");

    app.listen(env.PORT, () => {
      console.log(`RentZ Backend running at http://localhost:${env.PORT}`);
      startDraftReminderScheduler();
    });
  } catch (err) {
    console.error("Failed to start server:", err);
    process.exit(1);
  }
}

start();
