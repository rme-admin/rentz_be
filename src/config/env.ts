import dotenv from "dotenv";

dotenv.config();

export const env = {
  // Catalyst AppSail assigns the port via X_ZOHO_CATALYST_LISTEN_PORT
  PORT: parseInt(process.env.X_ZOHO_CATALYST_LISTEN_PORT || process.env.PORT || "4000", 10),
  ON_APPSAIL: Boolean(process.env.X_ZOHO_CATALYST_LISTEN_PORT),
  NODE_ENV: process.env.NODE_ENV || "development",
  DATABASE_URL: process.env.DATABASE_URL || "mysql://root@127.0.0.1:3306/rentz",
  CORS_ORIGIN: process.env.CORS_ORIGIN || "http://localhost:3000",
  JWT_ACCESS_SECRET:
    process.env.JWT_ACCESS_SECRET || "rentz_access_secret_2026_change_in_prod",
  JWT_REFRESH_SECRET:
    process.env.JWT_REFRESH_SECRET || "rentz_refresh_secret_2026_change_in_prod",
  ACCESS_TOKEN_EXPIRES_IN: "15m",
  REFRESH_TOKEN_EXPIRES_DAYS: 30,
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || "",
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET || "",
};
