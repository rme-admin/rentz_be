import express from "express";
import path from "path";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { env } from "./config/env";
import { errorHandler } from "./middleware/errorHandler";
import { createRateLimiter } from "./middleware/rateLimit";
import { restorePublicFiles } from "./services/objectStore";
import { requestContextMiddleware } from "./utils/requestContext";

import authRoutes from "./routes/auth.routes";
import itemsRoutes from "./routes/items.routes";
import rentalsRoutes from "./routes/rentals.routes";
import usersRoutes from "./routes/users.routes";
import wishlistRoutes from "./routes/wishlist.routes";
import hubsRoutes from "./routes/hubs.routes";
import categoriesRoutes from "./routes/categories.routes";
import configRoutes from "./routes/config.routes";
import enquiriesRoutes from "./routes/enquiries.routes";
import paymentsRoutes from "./routes/payments.routes";
import uploadsRoutes from "./routes/uploads.routes";
import ekycRoutes from "./routes/ekyc.routes";
import rbacRoutes from "./routes/rbac.routes";
import letterheadRoutes from "./routes/letterhead.routes";
import draftsRoutes from "./routes/drafts.routes";
import lenderRoutes from "./routes/lender.routes";
import cronRoutes from "./routes/cron.routes";
import trashRoutes from "./routes/trash.routes";
import databaseRoutes from "./routes/database.routes";
import reportsRoutes from "./routes/reports.routes";

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");

const authLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 35,
  message: "Too many authentication attempts. Please wait a minute and try again.",
});

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);
// On Catalyst AppSail the gateway adds CORS headers (Authorized Domains); adding them here too duplicates them
if (!env.ON_APPSAIL) {
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(",").map((s) => s.trim()),
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      credentials: true,
    })
  );
}
app.use(
  express.json({
    limit: "60mb",
    verify: (req, _res, buf) => {
      (req as typeof req & { rawBody?: Buffer }).rawBody = buf;
    },
  })
);
app.use(requestContextMiddleware);
app.use(morgan(env.NODE_ENV === "development" ? "dev" : "combined"));
app.use(restorePublicFiles);
app.use("/public", express.static(path.resolve(process.cwd(), "public")));
app.use("/uploads", express.static(path.resolve(process.cwd(), "public", "uploads")));

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "rentz-be",
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/auth", authLimiter, authRoutes);
app.use("/api/items", itemsRoutes);
app.use("/api/rentals", rentalsRoutes);
app.use("/api/users", usersRoutes);
app.use("/api/wishlist", wishlistRoutes);
app.use("/api/hubs", hubsRoutes);
app.use("/api/categories", categoriesRoutes);
app.use("/api/config", configRoutes);
app.use("/api/enquiries", enquiriesRoutes);
app.use("/api/payments", paymentsRoutes);
app.use("/api/uploads", uploadsRoutes);
app.use("/api/ekyc", ekycRoutes);
app.use("/api/rbac", rbacRoutes);
app.use("/api/letterhead", letterheadRoutes);
app.use("/api/drafts", draftsRoutes);
app.use("/api/lender", lenderRoutes);
app.use("/api/cron", cronRoutes);
app.use("/api/trash", trashRoutes);
app.use("/api/database", databaseRoutes);
app.use("/api/reports", reportsRoutes);

app.use((_req, res) => {
  res.status(404).json({ error: "Route not found" });
});

app.use(errorHandler);

export default app;
