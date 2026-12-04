# RentZ — Smart Peer-to-Peer Rental Platform (Backend API)

## Project Overview & Goals

**RentZ Backend (`rentz-be`)** powers the RentZ peer-to-peer and managed-fleet rental marketplace. Its goal is to provide a secure, auditable, and configurable API backbone for verified rentals, partner onboarding, escrow/payment tracking, and operations governance.

### Core Goals
- **Verified Trust & Compliance**: Enforce identity verification (manual document + live video call KYC or Cashfree DigiLocker/PAN), preserve full `ekyc_records` history on re-verification, and record multi-round reviewer audit trails (`reviewHistory` with staff ID, name, role, and timestamp).
- **Secure Role-Based Access**: Separate super-admin, employee operations, partner/lender, and renter capabilities with granular page and action permissions (`requireAdminOrPerm`).
- **Configurable Operations**: Store platform fees, hubs, categories, verification criteria, Help FAQs, payment/SMTP credentials, and CMS pages in MySQL with automated user notifications (welcome emails, eKYC updates, enquiry replies, and Terms & Conditions update broadcasts).

---

## Core API Modules

- **Authentication & Sessions** (`/api/auth`)
  - Email/password login, email OTP registration (with stored `termsAccepted` & `termsAcceptedAt`), mobile OTP login, password reset, JWT access/refresh token rotation, and per-device session management.
- **Role-Based Access Control (RBAC)** (`/api/rbac`)
  - Granular page and action permissions (`requireAdminOrPerm`), customizable `RbacRole` definitions, and employee user management (`GET/POST/PUT/DELETE /api/rbac/employees`).
  - See [PERMISSIONS_SEED.md](file:///Users/pruthvirajb/rentz-be/PERMISSIONS_SEED.md) for the complete list of 48 permissions and production MySQL seed script.
- **eKYC & Verification Audit Trail** (`/api/ekyc`, `/api/users`, `/api/rentals`)
  - Supports both **Manual Document & Video Call KYC** and **Cashfree DigiLocker / PAN** verification.
  - Dedicated `ekyc_records` table (`EkycRecord`) preserving archived submissions (`isActive: false`, `archivedAt`) on re-KYC.
  - Multi-round `reviewHistory` audit log storing reviewer ID, name, email, role, decision, notes, criteria results, and timestamp.
- **Marketplace & Operations**
  - **Users** (`/api/users`): Renter & lender management, active toggle, Re-KYC requests, lender KYC review.
  - **Items** (`/api/items`): Official fleet & lender listings, filtering, approval workflow.
  - **Rentals** (`/api/rentals`): Booking lifecycle, 2nd-level admin eKYC review, extensions, return settlement, Razorpay order/payment verification.
  - **Hubs & Categories** (`/api/hubs`, `/api/categories`)
  - **Master Config & Content** (`/api/config`): Bootstrap payload, fee/commission rules, Razorpay/Cashfree/SMTP config, verification criteria, Help FAQs (`/api/config/faqs`), and Website Pages (emails active users when Terms & Conditions are updated).
  - **Enquiries & Uploads** (`/api/enquiries`, `/api/uploads`)

## Tech Stack

- **Runtime & Framework**: Node.js, Express 5, TypeScript
- **ORM & Database**: Prisma 7 (`@prisma/adapter-mariadb`), MySQL
- **Security & Validation**: `jsonwebtoken`, `bcryptjs`, `helmet`, `cors`, `zod`
- **Email**: `nodemailer` (Zoho Mail / SMTP configured via DB or env)

## Getting Started

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Configure environment**
   Create `.env` with your MySQL connection string, JWT secrets, and optional SMTP/frontend URL variables.

3. **Sync database & generate Prisma client**
   ```bash
   npm run prisma:push
   npm run prisma:generate
   ```
   *(Optional)* Seed initial data:
   ```bash
   npm run prisma:seed
   ```

4. **Run development server**
   ```bash
   npm run dev
   ```

## Scripts

- `npm run dev` — Start development server with `tsx watch`
- `npm run build` — Compile TypeScript (`tsc`) to `dist/`
- `npm run start` — Run compiled production server (`node dist/src/server.js`)
- `npm run prisma:generate` — Generate Prisma Client
- `npm run prisma:push` — Push Prisma schema to MySQL
- `npm run prisma:seed` — Seed database via `prisma/seed.ts`
