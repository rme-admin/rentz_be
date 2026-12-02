# RentZ Verification & Rental Flow — Review & Recommended Improvements

This document reviews the proposed flow in [`verfication-flow.md`](./verfication-flow.md), answers what is required from your end for Cashfree Aadhaar/eKYC, highlights where users may feel friction, and outlines a streamlined, production-ready improvement plan.

---

## 1. What Is Required From Your End for Aadhaar Authentication (Cashfree)

You do **not** need to build your own Aadhaar/DigiLocker login screen. Cashfree's **Verification Suite (Secure ID)** provides a hosted DigiLocker consent interface.

### Requirements on Your Side
1. **Cashfree Merchant Account & Verification Suite Activation**
   - Enable **Verification APIs (DigiLocker, PAN, Bank Account)** in your Cashfree dashboard.
   - Complete Cashfree's KYC/compliance approval for **DigiLocker / Aadhaar** (they typically require business PAN, incorporation/Udyam/GST proof, bank account, and a short description of your rental KYC use case).
2. **API Credentials**
   - Generate **Client ID** and **Client Secret** (Sandbox for testing, Production for live) and save them in **Admin Panel → Master Data → Cashfree eKYC & Age Rules**.
3. **Callback / Redirect URL**
   - Ensure your frontend URL (e.g. `https://rentz.live/ekyc` or `https://rentz.live/profile/eKYC`) is configured/allowed as the `redirect_url`.

### How Cashfree DigiLocker Works in Practice
1. Your backend calls `POST /verification/digilocker` and receives a Cashfree-hosted `url`.
2. User is redirected to Cashfree's DigiLocker UI, logs into DigiLocker, and grants consent.
3. Cashfree redirects the user back to your site with `verification_id`.
4. Your backend calls `GET /verification/digilocker` + `GET /verification/digilocker/document/AADHAAR` to securely pull **verified Name, DOB, Masked Aadhaar, Gender, Address, and Aadhaar Photo**.

---

## 2. Selfie & Liveness API Recommendation

Right now, Step 6 captures a selfie manually and an admin compares it visually.
- **Upgrade Option**: Cashfree Verification Suite includes **Face Liveness** and **Face Match** APIs.
- **How it helps**:
  - **Liveness** ensures a real person is in front of the camera (not a photo of a photo).
  - **Face Match** automatically compares the live selfie against the **DigiLocker Aadhaar photo** and gives a match percentage (e.g., `94%`).
  - Admins only need to manually inspect edge cases or high-value items instead of every single booking.

---

## 3. Where the Current Flow Feels Lengthy (UX Friction Points)

### Friction 1: Two Separate KYC Interruptions During Booking
- **Current flow**: User clicks Rent → interrupted for Aadhaar → comes back, fills out plan, dates, ID card number, PDF upload, selfie → interrupted *again* at Step 7 for PAN verification if item > ₹5,000 → needs a 30-min draft.
- **Why it hurts conversion**: Being kicked out of a checkout form twice feels tedious and causes drop-offs.
- **Recommended Fix**:
  - Check **both** Aadhaar eKYC **and** PAN eKYC (when item value > ₹5,000) **upfront as soon as the user clicks "Rent Now"**, *before* opening the rental request form.
  - Show a single unified checklist modal/page:
    - Step 1: DigiLocker Aadhaar eKYC (Mandatory)
    - Step 2: PAN Verification (Required for items > ₹5,000 & age 18+)
  - Once complete, redirect straight back to the rental form—zero mid-form interruptions and no complex draft state needed.

### Friction 2: Re-uploading ID Proof PDF + Typing ID Number on Every Booking
- **Current flow**: Every time the user rents, they must type an ID number and upload a PDF, even though they already verified via DigiLocker.
- **Recommended Fix**:
  - For **standard/repeat bookings**: Reuse the verified DigiLocker Aadhaar/PAN already stored on the user's account, and only ask for a **quick live selfie** (10 seconds).
  - Only ask for an extra ID PDF upload when the item specifically requires a **secondary document** (e.g., Driving License for vehicles/bikes) or when an admin flags the account for re-verification.

### Friction 3: Two Manual Waiting Gates (Admin → Lender)
- **Current flow**: User submits → waits for Admin eKYC → waits for Lender approval → then signs & pays.
- **Recommended Fix**:
  - **Fast-Track Verified Repeat Users**: For low-value items (≤ ₹5,000) where the user has a valid DigiLocker eKYC, `Face Match >= 90%`, and 0 overdue history, allow **auto-passing Admin eKYC** straight to Lender Approval (or let Admin audit post-facto).
  - **Live Status Tracker**: Show a clear 3-step timeline in `My Rentals`:
    1. `Operations eKYC Check`
    2. `Lender Confirmation`
    3. `Sign Agreement & Pay Deposit`

### Friction 4: Video KYC Tooling (Step 8)
- **Current flow**: Uses Google Meet externally for high-value items (~5 mins), with a plan to build an internal portal later.
- **Recommended Fix**:
  - **Phase 1 (Launch)**: Keep Google Meet / WhatsApp Video link generated/pasted by the admin in the `Need More Info / Video Call` note, while the admin records the verification checkboxes + notes in the RentZ Admin Panel.
  - **Phase 2 (Scale)**: Embed **LiveKit / Daily.co / 100ms** (WebRTC) inside `/admin/dashboard` and `/dashboard/my-rentals` so the agent can click **"Capture Snapshot"** directly onto the rental record during the call.

---

## 4. Logic & Edge-Case Improvements

1. **Profile Basics, Password Update & Account Deletion (Lines 3–5)**
   - **First/Last Name vs Govt ID**: Warn users clearly during onboarding that their name should match their Aadhaar/PAN, and **auto-sync** `verifiedName` from DigiLocker once eKYC completes so minor spelling differences don't cause false rejections.
   - **Account Deletion**: Keep *"Request Account Deletion"* inside **Profile → Account Settings** (and document the steps in **Terms & Conditions**). **Block deletion** automatically if the user has any `ACTIVE`, `RETURN_REQUESTED`, `OVERDUE`, or `APPROVED_AWAITING_PAYMENT` rentals or unsettled deposits.

2. **eKYC Expiry & Re-Verification Trigger (Line 9)**
   - Store `ekycVerifiedAt` and `ekycExpiresAt` (1 year from verification) plus an admin flag `forceReverify: boolean`.
   - When the user clicks **Rent Now**, if `now > ekycExpiresAt` or `forceReverify === true`, prompt them to re-verify via Cashfree DigiLocker before opening the booking form.

3. **Monthly Duration Calculation (Step 3)**
   - Calendar month logic (`Jan 15` → `Feb 15` = 31 days; `Feb 15` → `Mar 15` = 28/29 days) is intuitive. Display the exact computed **Start Date, End Date, and Total Days** live in the form before submission so there is no surprise.

4. **Advance Deposit vs Rent Deduction on Return (Step 10 & 13)**
   - Since no rent is collected upfront and rent is deducted from the advance deposit on return:
     - Make sure the **Agreement & Payment screen** clearly states: *"You are paying ₹X refundable security deposit now. Total rental charges and any applicable late/damage fees will be deducted upon return."*
     - **Edge case**: What if `total_rent + late_fee > advance_deposit` (e.g., long overdue)? Add a **"Pay Remaining Balance"** step before the rental can be marked `COMPLETED`.
   - **Late Fee Formula Clarification (Step 13)**:
     - Clarify whether `interest_rate` is a **daily multiplier** or a **percentage surcharge**:
       - Recommended unambiguous formula:
         - `base_rent = total_number_of_days * daily_rental_amount`
         - `extra_rent_with_penalty = number_of_extra_days * daily_rental_amount * (1 + late_interest_percent / 100)`
         - `total_payable = base_rent + extra_rent_with_penalty`
     - When `status === OVERDUE`, automatically block new bookings across both backend (`POST /api/rentals`) and frontend.

5. **Return Flow & Location Mismatch (Steps 14–15)**
   - **Collection Hub Return**: Free, user brings item to the hub; hub/admin marks inspected & settles deposit.
   - **Home Pickup Return**: Same fee as delivery fee, locked to the **original delivery address**.
   - **If Admin Rejects Return Request** (e.g., user moved to a different location): Revert status back to `ACTIVE` (or `OVERDUE` if past deadline) with the admin's rejection note, and allow the user to either **re-submit with the original delivery address** or **switch to Return at Collection Hub (₹0 fee)**.

---

## 5. Summary of Recommended Optimized Flow

1. **Sign Up / Login**: Email + Password (with Email OTP) or Google Sign-In → 1-screen Basic Profile (`Name`, `Gender`, `+91 Phone`).
2. **Browse Freely**: Full catalog access immediately.
3. **Click "Rent Now" on an Item**:
   - **Gate Check (Upfront)**:
     - Is DigiLocker Aadhaar eKYC valid (not missing, not expired > 1 year, not admin-flagged)? If no → `/ekyc` (Cashfree DigiLocker).
     - Is item deposit > ₹5,000? If yes → check Age ≥ 18 and PAN verified. If PAN missing → `/ekyc` (Cashfree PAN).
     - Does user have any `OVERDUE` rentals? If yes → block until settled.
   - **Single-Screen Booking Form**:
     - Choose Plan (`Daily / Weekly / Monthly`) + Quantity/Duration + Start Date (auto-shows End Date).
     - Capture **Live Selfie** (and upload secondary ID PDF *only* if required by item category).
4. **Verification & Approval**:
   - **Low-Value Item**: Quick Admin check (or auto-pass if repeat user + Face Match ≥ 90%) → Lender Approval.
   - **High-Value Item**: Admin eKYC + 5-min Video KYC (Google Meet now, in-app WebRTC later) → Lender Approval.
5. **Agreement & Deposit**: User signs digital agreement & pays security deposit → Home Delivery or Hub Pickup.
6. **Extension / Overdue / Return**:
   - Extension only via Support/Admin ≥ 36 hours before deadline.
   - Past deadline → `OVERDUE` (blocks new rentals, accrues late fee).
   - Return → Hub (free) or Home Pickup (same delivery fee & original address) → Damage inspection → Deduct rent/fees from deposit & refund balance (or collect balance if exceeded).
