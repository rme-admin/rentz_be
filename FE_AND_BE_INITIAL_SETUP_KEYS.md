# RentZ — Frontend & Backend Initial Setup Keys (Disaster Recovery Reference)

> **Security Notice:** Keep this file **blank in Git**. Download or copy it to your password manager / encrypted vault, fill in your production values, and store it offline for disaster recovery.

---

## 1. Backend Environment Variables (`rentz-be/.env`)

### Mandatory Keys (Backend Cannot Run or Authenticate Without These)
| Key | Required | Purpose | Your Value (Fill Offline) |
| :--- | :---: | :--- | :--- |
| `DATABASE_URL` | **Yes** | MySQL connection string (`mysql://USER:PASS@HOST:3306/rentz`) | `DATABASE_URL=` |
| `PORT` | **Yes** | Express API port (e.g., `4000`) | `PORT=` |
| `NODE_ENV` | **Yes** | `development` or `production` | `NODE_ENV=` |
| `CORS_ORIGIN` | **Yes** | Comma-separated allowed frontend origins (e.g., `https://rentz.live,https://www.rentz.live`) — also used for email logo & password-setup links | `CORS_ORIGIN=` |
| `JWT_ACCESS_SECRET` | **Yes** | Long random 64-char hex secret for signing 15m access tokens | `JWT_ACCESS_SECRET=` |
| `JWT_REFRESH_SECRET` | **Yes** | Long random 64-char hex secret for signing 30d refresh tokens | `JWT_REFRESH_SECRET=` |

### Optional / Fallback Keys (Can Also Be Managed in Admin Panel)
| Key | Required | Purpose | Your Value (Fill Offline) |
| :--- | :---: | :--- | :--- |
| `GOOGLE_CLIENT_ID` | Optional | Fallback Google OAuth 2.0 Client ID (overridden by Admin -> Integrations -> Google Sign-In) | `GOOGLE_CLIENT_ID=` |
| `GOOGLE_CLIENT_SECRET` | Optional | Fallback Google OAuth 2.0 Client Secret | `GOOGLE_CLIENT_SECRET=` |
| `SMS_WEBHOOK_URL` | Optional | Fallback HTTP webhook URL for SMS delivery (overridden by Admin -> Integrations -> SMS Gateway) | `SMS_WEBHOOK_URL=` |

---

## 2. Frontend Environment Variables (`rentz/.env.local`)

| Key | Required | Purpose | Your Value (Fill Offline) |
| :--- | :---: | :--- | :--- |
| `NEXT_PUBLIC_API_URL` | **Yes** | Public backend API base URL (e.g., `https://api.rentz.live/api` or `http://localhost:4000/api`) | `NEXT_PUBLIC_API_URL=` |
| `NEXT_PUBLIC_SITE_URL` | **Yes** | Public frontend origin (`https://rentz.live`) used for Open Graph share thumbnails & canonical URLs | `NEXT_PUBLIC_SITE_URL=` |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | Optional | Fallback Google OAuth Client ID (also configurable in Admin Panel) | `NEXT_PUBLIC_GOOGLE_CLIENT_ID=` |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | Optional | Fallback Google Maps API key (also configurable in Admin Panel) | `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=` |

---

## 3. Admin Panel Integrations (Stored in MySQL `platform_configs`)

If the database is restored from scratch, re-enter these in **Admin -> Integrations & APIs**:

### 3.1 Zoho Mail / SMTP (`/admin/master/smtp`)
- `host`: `smtp.zoho.in` (or `smtp.zoho.com`)
- `port`: `465` (SSL) or `587` (TLS)
- `user` / `fromEmail`: `___________________________`
- `appPassword` (Zoho App-Specific Password): `___________________________`

### 3.2 Razorpay Payment Gateway (`/admin/master/razorpay`)
- `keyId`: `___________________________`
- `keySecret`: `___________________________`
- `webhookSecret`: `___________________________`

### 3.3 Cashfree eKYC & Thresholds (`/admin/master/cashfree`)
- `environment`: `sandbox` / `production`
- `ekycMode`: `manual` / `automatic`
- `clientId`: `___________________________`
- `clientSecret`: `___________________________`
- `highValueThreshold`: `5000`
- `ekycExpiryDays`: `365`

### 3.4 SMS Gateway (`/admin/master/sms`)
- `provider`: `webhook` / `msg91` / `fast2sms` / `twilio`
- `senderId`: `RENTZ`
- `templateId` (DLT): `___________________________`
- `apiKey` / `authToken`: `___________________________`
- `webhookUrl` (if webhook): `___________________________`

### 3.5 Google Maps (`/admin/master/maps`)
- `provider`: `osm` (OpenStreetMap) or `google` (Google Maps — requires Google Cloud Billing + Maps JS + Geocoding APIs)
- `apiKey`: `___________________________`

### 3.6 Google Sign-In OAuth (`/admin/master/google-auth`)
- `clientId`: `___________________________`
- `clientSecret`: `___________________________`

---

## 4. Disaster Recovery Commands (Clean Server / DB Restore)

1. **Restore Backend & Database Schema**:
   ```bash
   cd rentz-be
   npm install
   npx prisma db push
   npx prisma generate
   npm run build
   ```
2. **Seed Initial Admin, Hubs, Categories & RBAC Permissions**:
   - Visit `/admin/accesses/permissions` (automatically runs `ensureDefaultPermissions()`), or run `npx tsx prisma/seed.ts` if starting from an empty database.
3. **Build & Start Frontend**:
   ```bash
   cd rentz
   npm install
   npm run build
   npm start
   ```
