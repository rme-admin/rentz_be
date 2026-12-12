# RentZ — End-to-End UAT & Production Launch Test Suite

**Document Purpose:** Master collaborative testing playbook for pre-production sign-off across **Renter**, **Partner (Lender)**, **Employee**, and **Admin** portals.  
**Target Environments:** Frontend (`rentz`) + Backend (`rentz-be`) + MySQL (`rentz`)

---

## 1. Pre-Test Requirements (Team, Systems & Environment)

### 1.1 Team & Roles Required (**5 Testers** — or 4 if Admin tests Hub Manager)
| Tester # | Role / Persona | Account / Portal Used | Primary Responsibilities |
| :--- | :--- | :--- | :--- |
| **Tester 1 (You)** | **Admin** | `/admin/login` | Master Data, Integrations (Maps/SMS/SMTP/Google Auth), eKYC Setup (C & L), RBAC, Soft/Hard Delete, Bulk Excel Import, Final Sign-Off |
| **Tester 2** | **Operations Employee** | `/emp/login` | Role-scoped operations: Customer eKYC verification, Profile Photo capture, Customer Verifications, Orders, Soft Delete visibility check |
| **Tester 3** | **Renter A (Happy Path + Edge Cases)** | `/login` (Desktop + Mobile) | Location detection, Map Pin, Search, Booking, Legal Agreement signing, Payment, Return & Refund |
| **Tester 4** | **Renter B (Negative & Security Cases)** | `/login` (Separate Browser) | Mobile OTP, Unverified/Rejected eKYC, Low-rating/High-value rule trigger, Need More Info resubmission, Rate-limit & Deleted-user login block |
| **Tester 5** | **Partner / Lender** | `/lender/login` | Lender eKYC submission, Pending-state listing lock, Service Radius + Hub linking, Item listing, Order Approval & Return Settlement |

### 1.2 Systems & Devices Required (**5 Browser Sessions across Desktop + Mobile**)
- **3 Desktop/Laptop Systems** (Chrome / Safari / Edge — separate browsers or Incognito profiles so JWT cookies never collide):
  - **System 1**: Admin (`/admin/*`)
  - **System 2**: Employee (`/emp/*`)
  - **System 3**: Partner Portal (`/lender/*`) + Storefront
- **2 Mobile Devices** (1 Android Chrome + 1 iOS Safari):
  - Required to test **GPS auto-detect**, **touch Signature Canvas**, **camera photo capture (`capture="user"`)**, **WhatsApp/Telegram share sheet & OG product thumbnail**, and **responsive dark/light UI**.

### 1.3 Pre-Test Data & Environment Checklist
- [ ] Backend running on `http://localhost:4000` (or staging URL) with `/health` returning `200 OK`.
- [ ] Frontend running on `http://localhost:3000` (or staging URL) pointing to `NEXT_PUBLIC_API_URL`.
- [ ] **3 Hubs seeded (5 km radius)**: `Manipal`, `Udupi`, `Mangalore`.
- [ ] **6 Categories & 12 Items seeded (2 per category)**: `Washing Machines`, `Fridge`, `Bicycle`, `Scientific Calculator`, `Speakers`, `Camera`.
- [ ] **Zoho SMTP** configured & tested (`Send Test Email` succeeds).
- [ ] **SMS Gateway** configured (or console log monitoring active if testing without live DLT).
- [ ] **Razorpay Sandbox** keys configured.
- [ ] **Google Sign-In** Client ID & Secret configured under **Integrations & APIs -> Google Sign-In**.

---

## 2. Pass / Fail / Fallback Criteria & Go-Live Scoring

### 2.1 Defect Severity Definitions
| Severity | Definition | Launch Impact |
| :--- | :--- | :--- |
| **P0 — Blocker** | Data loss, auth bypass, wrong financial/deposit math, crash, or core flow unusable with no fallback. | **Immediate NO-GO** |
| **P1 — Critical** | Major feature broken (e.g., eKYC approval fails, email not sent, RBAC leak). | **NO-GO unless fixed or approved fallback** |
| **P2 — Major** | Non-blocking functional bug or validation gap with a working workaround. | Fix before launch if time permits |
| **P3 — Minor** | UI alignment, typo, theme contrast, or cosmetic polish. | Log for post-launch patch |

### 2.2 Global Pass / Fail / Fallback Criteria
- **PASS**: Observed behavior matches Expected Result, HTTP status is `2xx`, DB state persists across page refresh, and zero console/server errors occur.
- **FAIL**: Wrong calculation, unexpected `4xx`/`5xx`, stale UI requiring hard reload, exposed backend URL/secret, or unauthorized role access.
- **FALLBACK PASS (Acceptable Only for External Dependencies)**:
  - *Maps*: If Google Maps key lacks billing/Places JS, toggling **Active Map Service Provider** to **OpenStreetMap (Leaflet)** or automatic Nominatim fallback works cleanly with zero error overlays.
  - *SMS*: If DLT/SMS provider is pending approval, `[RentZ SMS]` logs cleanly on backend **and** Email notification/OTP delivers to the user's email.
  - *eKYC*: If Cashfree DigiLocker sandbox is unavailable, **Manual Document & Video KYC** mode works end-to-end.
  - *Infinite Scroll*: If `IntersectionObserver` doesn't fire on an older browser, clicking **Load More Equipment** loads the next batch.

### 2.3 Production Readiness Scoring (100-Point Gate)
| Module | Weight | Score (0–Weight) | Gate Requirement |
| :--- | :---: | :---: | :--- |
| M1: Storefront, Location, Search & Pagination | 15 | ___ / 15 | ≥ 13 (No location/filtering bugs) |
| M2: Auth, OTP, Set-Password & Security | 15 | ___ / 15 | **15 / 15** (Zero security/auth failures) |
| M3: Customer eKYC & Profile Photo Capture | 15 | ___ / 15 | ≥ 13 |
| M4: Partner Onboarding, Types & Restrictions | 10 | ___ / 10 | **10 / 10** (Unverified lender lock must pass) |
| M5: Booking, Conditional Verification & Legal Signing | 15 | ___ / 15 | ≥ 14 |
| M6: Return Settlement, Late Fees & Refunds | 10 | ___ / 10 | **10 / 10** (Financial math must be exact) |
| M7: Admin/Emp RBAC, Soft/Hard Delete & Bulk Import | 15 | ___ / 15 | ≥ 13 (RBAC + Hard Delete lock must pass) |
| M8: Sharing, OG Thumbnails, Help, Contact & UI | 5 | ___ / 5 | ≥ 4 |
| **TOTAL SCORE** | **100** | **___ / 100** | **Minimum ≥ 90/100 AND Zero P0/P1 Open** |

---

## 3. End-to-End Test Cases (Step-by-Step)

### Module 1: Storefront, Location Filtering, Search Relevancy & Infinite Scroll
| ID | Test Case | Steps | Expected Result (Pass) | Fail Criteria | Fallback |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-1.1** | Auto-Detect Location (GPS) | Open `/` -> Click location picker -> Click **Detect** (allow GPS). | Resolves current area/city; persists in location bar. | Hangs or shows raw error. | User searches or drops pin on map. |
| **TC-1.2** | Map Pin + In-Modal Search | Open location picker -> **Select on Map** -> Search `"Manipal"` -> Click map to fine-tune pin -> **Confirm Location**. | Map pans to Manipal, pin moves on click, address updates, only Manipal-serviceable items display. | Blank tiles, `"Can't load Google Maps"` popup, or Mangalore-only items appear. | Switch provider to OSM in Admin -> Google Maps. |
| **TC-1.3** | Hub Radius (5 km) Filtering | Set location to **Udupi** -> Check catalog. Set location to **Mangalore** -> Check catalog. | Udupi shows Udupi-linked items only; Mangalore shows Mangalore-linked items only. | Items outside 5 km hub radius appear. | None (Hard Fail). |
| **TC-1.4** | Hub Polygon Drawing | Admin -> **Master Data -> RentZ Hubs** -> Edit Manipal -> Switch to **Draw Polygon** -> Click 4 points around a zone -> Save. Test point inside vs outside polygon on `/`. | Inside-polygon location shows Manipal items; outside-polygon hides them. Map stays behind modal (`z-index`). | Map bleeds over modal or polygon ignored. | Radius Circle mode. |
| **TC-1.5** | Search Relevancy & Recommended First | Admin marks 1 item **★ Recommended**. On `/`, clear search (default sort), then search `"Washing"`. | Recommended item appears first by default; search ranks exact/title matches above description matches. | Random order or irrelevant results first. | None. |
| **TC-1.6** | Infinite Scroll Pagination | Scroll to bottom of `/` catalog (when > 9 items match). | Next batch auto-loads via scroll sentinel (or **Load More Equipment** button). | Page freezes or truncates items permanently. | **Load More** button. |
| **TC-1.7** | Footer Category Links | Scroll to footer -> Click any category (e.g., `Camera`). | Navigates to `/` with `Camera` selected and filtered. | Nothing happens or 404. | Top category bar. |

---

### Module 2: Authentication, Registration, Set-Password & Security
| ID | Test Case | Steps | Expected Result (Pass) | Fail Criteria | Fallback |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-2.1** | Email/Password Sign-Up + Terms | Go to `/login` -> Register with country code phone input, email, password, **Terms checkbox** unchecked, then checked. | Blocked if Terms unchecked; succeeds when checked; cookie consent & terms timestamp saved in DB. | Registers without Terms consent. | None. |
| **TC-2.2** | Specific Error Messages (No Sensitive Leaks) | (a) Register with an already-registered phone number, (b) Register with existing email, (c) Password-login on an OTP/Google-only account, (d) Submit <2 char First Name. | Shows specific non-sensitive errors: `"This phone number is already registered. Please try logging in instead."`, `"An account with this email is already registered..."`, OTP/Google login hint, and `"First Name must be at least 2 characters."`. Zero full phone/email leaked. | Generic `"Validation failed"` / `"Invalid credentials"` or exposes full phone/email. | None (P1). |
| **TC-2.3** | Mobile OTP Login + Resend + Masked Email | Login via **Mobile OTP** (`+91` dropdown) -> Verify masked email notice (`pr***@gmail.com`) -> Test **Resend OTP** -> Submit OTP. | Masked email shown, Resend works after cooldown, logs in cleanly; new mobile users prompted for name/email. | Full email exposed or Resend dead. | Email & Password login. |
| **TC-2.4** | Google Sign-In | Click **Continue with Google** on `/login` (with Google Sign-In enabled in Admin). | OAuth popup completes and signs user in; disabling toggle in Admin blocks Google login. | `500` error or secret exposed in client. | Email/OTP login. |
| **TC-2.5** | Admin-Created User: Email + SMS Set-Password Link | Admin -> **Users -> Add New** -> Create Renter. Check email inbox & backend SMS log -> Open `/set-password?token=...&email=...` -> Set new password -> Login. | Both Email & SMS dispatched with `/set-password` link; setting password works once; reusing link fails; user logs in with new password. | Password link missing, reusable, or login fails. | Admin manually resets password on User detail page. |
| **TC-2.6** | Auth Rate Limiting (Security) | Send 40 rapid requests to `/api/auth/login` or `/send-mobile-otp` within 1 minute. | Returns `429 Too Many Requests` with `Retry-After` header. | Unlimited brute-force allowed. | None (P1 Security). |
| **TC-2.7** | Raw Secrets & Proxy SSRF Check | Inspect Admin SMTP, Razorpay, Cashfree, Google Maps, Google Sign-In, SMS pages in DevTools; test `/api/doc-proxy?src=http://169.254.169.254/latest`. | Passwords/secrets are `""` in DOM/network; `/api/doc-proxy` returns `403 Untrusted document origin`. | Secret visible in HTML `value=` or SSRF returns `200`. | None (P0 Security). |

---

### Module 3: Customer eKYC Setup (C), Manual Verification & Profile Photo
| ID | Test Case | Steps | Expected Result (Pass) | Fail Criteria | Fallback |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-3.1** | Configure `eKYC Setup (C)` | Admin -> **Users -> eKYC Setup (C)** -> Add a document with a text field (pattern `AAAAA9999A`, min/max 10) and a calendar DOB field -> Save. | Saved to DB and immediately rendered on `/ekyc`. | Validation rules ignored on `/ekyc`. | Default Aadhaar/PAN form. |
| **TC-3.2** | Dynamic Validation & DOB Age Gate | On `/ekyc`, enter invalid PAN format (`12345`), DOB < 14 yrs, and valid data + PDF upload -> Submit. | Shows topic-specific error (`Invalid PAN format` / pattern mismatch), stays logged in (no 401 sign-out!), moves to `PENDING_MANUAL_REVIEW`. | Generic `"Validation failed"`, unexpected logout. | None (P0). |
| **TC-3.3** | Pending eKYC Popup on Login | Log in as user with pending eKYC. | Popup reminds user to complete eKYC for smooth rentals. | No reminder or crashes. | Profile eKYC banner. |
| **TC-3.4** | Split-Pane Review + Meeting Invite Email + Profile Photo | Employee -> **Users -> eKYC Verification** -> Click **Start Verification**. Verify: (a) right-side doc frame uses `/api/doc-proxy`, (b) enter **Meeting Link**, **Scheduled Timing**, **Documents Needed**, **Instructions** and click **Send Meeting Invite Email**, (c) capture/upload **User Profile Photo**, (d) test **Need More Info** (file + comment), user resubmits, then **Verify & Approve**. | Documents open side-by-side without raw backend URL; invitation email delivers with timing, documents, instructions, and join link; round history records staff name, role & timestamp; `profilePhotoUrl` saved to user profile; previous eKYC archived (`isActive: false`) on re-KYC. | Raw `localhost:4000` URL exposed, invite email fails, rental orders mixed into this page, or profile photo lost. | Pop-out proxied link. |

---

### Module 4: Partner Onboarding, Dual KYC Modes, Meeting Invite & Listing Lock
| ID | Test Case | Steps | Expected Result (Pass) | Fail Criteria | Fallback |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-4.1** | Configure `eKYC Setup (L)` & Manual Lender KYC | Admin sets **Lender eKYC Mode = Manual Document & Video KYC** and configures **Lenders -> eKYC Setup (L)**. User goes to `/lender/kyc`, fills fields & uploads PDF -> Submit. | Submitted docs & fields appear in **Lenders -> Lender eKYC** split-pane modal. | Missing fields or broken preview. | None. |
| **TC-4.2** | Automatic (Electronic) Lender KYC Mode | Admin toggles **Lender eKYC Mode = Automatic (Cashfree DigiLocker)** in **Lenders -> Lender eKYC**. User opens `/lender/kyc`. | `/lender/kyc` switches to electronic DigiLocker Aadhaar + PAN verification flow instead of manual upload. | Still shows manual form or crashes. | Toggle back to Manual mode. |
| **TC-4.3** | Lender Meeting Invite Email | Admin opens **Inspect Documents** on a pending Lender -> Enters **Meeting Link**, **Timing**, **Documents Needed**, **Instructions** -> Click **Send Meeting Invite Email**. | Email arrives with join link, timing, docs & instructions; link also visible to lender on `/lender/kyc` pending screen. | Invite fails or link missing. | Manual email/phone call. |
| **TC-4.4** | Unverified Lender Listing Lock | Log in to `/lender/dashboard` while `ownerKycStatus === PENDING` -> Try `/lender/new-item` or activating an existing item. | Warning banner shown; `/lender/new-item` blocked; existing items automatically moved to `inactive`; API returns `403`. | Unverified lender can publish/activate items. | None (P0). |
| **TC-4.5** | Approve Lender & Account Types | Admin approves Lender in **Lender eKYC** -> Lender logs in, sets Service Location + 5 km Radius + Linked Hub, and creates an item. Test an `official_hub` lender creating an item too. | External lender item shows **RentZ Verified** (not Official); `official_hub` item gets `isOfficialFleet: true` (**RentZ Official** badge). | Wrong badge or hub link not saved. | None. |

---

### Module 5: Booking, Conditional Customer Verification & Legal Agreement
| ID | Test Case | Steps | Expected Result (Pass) | Fail Criteria | Fallback |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-5.1** | Conditional Customer Verification Rules | Admin -> **Orders -> Customer Verifications** -> Set `Min Item Value = 5000`, `Unverified eKYC = true`. Book a ₹500 deposit item (verified renter) vs ₹12,000 deposit item. | Low-risk order skips Customer Verification and goes straight to `PENDING_APPROVAL`; high-value order enters `PENDING_ADMIN_KYC` under **Orders -> Customer Verifications**. | Every order forced into 2nd-level check or rules ignored. | Set `Require for All Orders`. |
| **TC-5.2** | Customer Verification & Approval Email | Staff approves flagged order in **Orders -> Customer Verifications** -> Lender approves order in Partner Portal. | Order moves to `APPROVED_AWAITING_PAYMENT` and renter receives approval email. | Approval email not sent. | Dashboard status badge. |
| **TC-5.3** | Legal Agreement Placeholders, Photo, GPS & Signature Pad | Admin pastes Word agreement copy with `{{renterName}}`, `{{renterAadhaar}}`, `{{signingLocation}}`, etc. in **Master Data -> Legal Agreement**. Renter opens Agreement Modal -> Draw signature on canvas -> **Agree & Pay**. | All placeholders auto-filled, Profile Photo displayed, GPS Signing Location auto-fetched, canvas signature captured and embedded in PDF; Razorpay payment completes -> `ACTIVE`. | Raw `{{...}}` placeholders visible or canvas signature fails on touch. | Upload signature image file. |
| **TC-5.4** | Draft Order Auto-Save, Resume & Discard | Renter opens booking modal, enters dates, delivery address & ID details, then closes modal midway. Refresh or log out & log back in. Test **Resume Order**, then test **Discard** on another draft. | Draft auto-saves to DB (`Draft saved` indicator). On return/login, **Continue your booking?** modal appears first; **Resume Order** opens `/items/[id]?resumeDraft=1` with all fields pre-filled; **Discard** deletes draft immediately; completing booking clears draft. | Entered details lost or discarded draft reappears. | Manual re-entry. |
| **TC-5.5** | Draft Order Email Reminders & 24h Auto-Clear | Leave a draft order untouched (or backdate `updatedAt` in DB for UAT) and observe scheduler at **15m**, **30m**, **8h**, and **>24h**. | Reminder emails sent once each at 15m, 30m, and 8h with Resume link; draft auto-deleted from DB after 24 hours. | Duplicate emails or expired draft never cleaned. | Manual `DELETE /api/drafts/:id`. |

---

### Module 6: Active Rental, Extensions, Return & Financial Settlement
| ID | Test Case | Steps | Expected Result (Pass) | Fail Criteria | Fallback |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-6.1** | Late Fee & Return Deduction Math | In Admin/Test, simulate `+2` overdue days -> Renter requests return -> Lender/Admin settles return with `₹500` damage deduction. | `latePenalty = 2 * lateFeePerDay`; `refundAmount = safetyDeposit - baseRental - latePenalty - damageDeduction` (clamped `>= 0`). | Negative refund or missing deduction. | None (P0 Financial). |
| **TC-6.2** | Ongoing vs Completed Orders | Check **Orders -> Ongoing & Completed** tabs and header **Orders** shortcut. | Active/Pending/Return orders under **Ongoing Orders**; settled orders under **Completed Orders**; header shortcut jumps straight to Orders. | Orders misplaced or stale after action. | All Orders filter. |

---

### Module 7: Admin/Emp RBAC, Soft/Hard Delete & Bulk Excel/CSV
| ID | Test Case | Steps | Expected Result (Pass) | Fail Criteria | Fallback |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-7.1** | RBAC & Unified "Admin" Branding | Check Admin header & Accesses UI (no `"Super Admin"` text). Log in as Employee with limited role (`users-list`, `users-delete`, **without** `users-hard-delete`). | Employee sees only permitted sidebar menus; header shows Employee Name + Role. | `"Super Admin"` visible or Employee accesses restricted pages. | None (P0). |
| **TC-7.2** | Soft Delete vs Hard Delete | Employee soft-deletes a test user -> Refresh as Employee -> Refresh as Admin. Employee tries `DELETE /api/users/:id?hard=true` via API. Admin restores or hard-deletes from Recycle Bin. | Soft-deleted user cannot log in, is **hidden** from Employee, returns `403` if Employee attempts hard delete, and is visible/restorable/hard-deletable by Admin only. | Lower-permission staff sees soft-deleted user or can hard-delete. | None (P0 Security). |
| **TC-7.3** | Bulk Import Items, Roles & Permissions | Download **Sample Excel Template** in **Official Listing**, add 2 rows, upload `.xlsx`. Export & re-import Roles & Permissions as `.csv` and `.xlsx`. | Items, Roles, and Permissions upsert cleanly and persist after reload. | Parser crash or duplicate key error. | Manual single-item add. |
| **TC-7.4** | Table-First Layout & Inline Full-Section Editors | Open **Official Listing**, **RentZ Hubs**, **Product Categories**, **Identity Documents**, **Accesses (Users, Roles, Permissions)**, **Website Pages**, and **Help & FAQs**. Click **Add New** and **Edit**. | Every list page renders its **table first** with a top **Add New** button; clicking Add/Edit opens an inline full-section view (`← Back` / `Cancel`) instead of stacked forms or popup modals for long content. | Stacked form above table or cramped popup modal for Website Pages/FAQs. | None. |
| **TC-7.5** | Contact Us under Website Pages & Searchable Enquiries | Admin -> **Master Data -> Website Pages** -> Edit `/contact` inline -> View `/contact` map. Submit enquiry -> Admin -> **Master Data -> Enquiries** -> Search, update status (`Pending`/`On Hold`/`Resolved`) & reply via mail. | `/contact` editable under Website Pages; **Enquiries** is a standalone searchable table; reply email reaches customer. | Contact form stuck in Enquiries tab or search broken. | Direct `support@rentz.live` mailto. |
| **TC-7.6** | Official Letterhead Builder & Print Log | Open `/admin/templates/letterhead` -> Add section, table, date, reference ID & signature blocks -> Select `A4` / `Legal` / `Letter` -> Print/Save. | Print record stored in DB (`letterhead_prints`) with reference ID and staff metadata. | Blocks fail to render or print not logged. | Browser print PDF. |

---

### Module 8: Social Sharing, Custom Dialogs & UI Polish
| ID | Test Case | Steps | Expected Result (Pass) | Fail Criteria | Fallback |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-8.1** | Share Modal & Product Thumbnail | Click Share on an item -> Verify single-row icons (WhatsApp SVG, Telegram, X, Native Share) + Copy Link below. Paste URL in WhatsApp/OG debugger. | Single icon row (no text labels), proper WhatsApp icon, OG image shows the **product's image** (via `/api/doc-proxy`), not RentZ logo. | Old stacked text buttons or RentZ logo thumbnail. | Direct link copy. |
| **TC-8.2** | Dark Mode & Input Alignment | Toggle Dark Mode -> Check Cookie banner **Accept** button, `/contact` Phone + Email input heights, CustomSelect dropdowns across portals. | Readable contrast on all buttons; PhoneInput (`38px`) matches Email input height; zero native `<select>` glitches. | Black-on-black text or misaligned inputs. | Light mode. |
| **TC-8.3** | Custom Premium Modals (No Browser Popups) | Trigger Delete Lender, Delete Order, Delete Role, Reject Return, Extend Rental, and validation warnings across Admin/Emp/Partner portals. | All confirmations, prompts, and alerts render in custom RentZ `UiDialogProvider` modals/toasts (`Escape` and backdrop dismiss work) — zero native `localhost:3000 says` browser popups. | Any native `window.confirm` / `alert` / `prompt` appears. | None. |

---

## 4. Collaborative Issue & Defect Log (Fill During Testing)

| Defect ID | Test Case ID | Tester Name | Portal / URL | Severity (P0–P3) | Summary & Steps to Reproduce | Expected vs Actual | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `BUG-001` | | | | | | | Open |
| `BUG-002` | | | | | | | Open |
| `BUG-003` | | | | | | | Open |

---

## 5. Final Go-Live Sign-Off
- **Total Score:** `___ / 100`
- **Open P0 Blockers:** `___` (Must be `0`)
- **Open P1 Criticals:** `___` (Must be `0`)
- **Admin Sign-Off:** ______________________ **Date:** ______________
- **QA / Team Sign-Off:** __________________ **Date:** ______________
