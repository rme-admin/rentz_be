# Internal Testing 1 — Plan of Action (`internal_test_1_poa.md`)

This is a short, plain-English action plan for the **21 items** listed in `internal_testing_1.txt`, grouped by priority and recommended implementation order. Please review and let me know what to adjust or clarify before we start coding.

---

## Priority 1 — Critical Bugs & Broken Flows (Do First)

- [x] **1. Fix unexpected sign-out after eKYC request (#11)** *(Completed)*
  - Find why submitting or requesting eKYC/re-KYC triggers a logout or 401 session clear, and fix the token/state handling so the user stays signed in.
- [x] **2. Load fresh data on page/tab navigation across all portals (#10)** *(Completed)*
  - Ensure Admin, Employee, Partner, and Renter pages fetch fresh data from the backend when navigating between pages/tabs instead of showing stale cached state.
- [x] **3. Fix footer category links (#8)** *(Completed)*
  - Make clicking any category in the footer navigate to `/` with that category selected and show the filtered products.
- [x] **4. Fix Contact Us map location (#6)** *(Completed)*
  - Use the business address/coordinates configured in Admin Master Data (`contactConfig.mapQuery`) instead of falling back to a default Bangalore location.
- [x] **5. Remove demo/dummy fields from user & admin flows (#15)** *(Completed)*
  - Remove the "Quick Demo Selfie" button and any other dummy/placeholder entry shortcuts from both user and admin verification screens.
- [x] **6. Send approval email when lender approves a rental (#14)** *(Completed)*
  - Trigger an email notification to the renter when a lender approves their rental request.
- [x] **7. Verify and fix return charge deductions (#18)** *(Completed)*
  - Audit and fix late fees, damage/extra charges, and security deposit refund calculations during rental return settlement.
- [x] **8. Dedicated URL routes for Admin/Employee menus (#7)** *(Completed)*
  - Replace `?tab=...` query URLs (and `#` fragments) under `/admin/dashboard` and `/emp/dashboard` with dedicated page routes/directories such as `/admin/dashboard`, `/admin/users/list`, `/admin/products/list`, `/admin/orders/list`, etc. (and matching `/emp/...` routes).

---

## Priority 2 — Location, Hub Radius & Marketplace Filtering

- [x] **8. Automatic location fetching on user portal (#5)** *(Completed)*
  - Integrate browser geolocation + address autocomplete/geocoding + **Select on Map** modal on the user portal so users can auto-detect or pick their current location.
- [x] **9. Filter marketplace listings by Hub radius (#1)** *(Completed)*
  - Show hub/official listings only when the user's selected location falls within that hub's configured service radius or drawn polygon.
- [x] **10. Lender service location, radius & hub linking (#12)** *(Completed)*
  - Let lenders set their service location and serviceable radius, and link each lender to a specific RentZ Hub (so the hub manager can oversee/coordinate requests). Show lender items only when the user's location falls inside that lender's radius.

---

## Priority 3 — Lender Onboarding, Account Types & Configurable eKYC Setup

- [~] **12. Configurable eKYC Setup for Customers & Lenders (`eKYC Setup (C)` & `eKYC Setup (L)`) (#2)** *(In Progress — Backend APIs & validation helpers done; Frontend Admin & submission UI pending)*
  - Add **`eKYC Setup (C)`** under **Users** and **`eKYC Setup (L)`** under **Lenders**.
  - Admin can configure which documents are requested (e.g., Aadhaar, PAN, GST, etc. with PDF/image upload) and define the required fields for each:
    - **Text fields** with format/validation rules (character length, per-character/pattern datatype such as alphabetic, numeric, or alphanumeric — e.g., 12-digit numeric Aadhaar or `AAAAA9999A` PAN format).
    - **Calendar fields** (e.g., Date of Birth).
  - Users and Lenders see those exact configured fields and validations when submitting eKYC, and Admins/Employees review them using the manual verification flow.
- [~] **13. Two lender account types sharing the Partner Portal (#20)** *(In Progress — Backend `lenderType` & item badge flags done; Frontend UI pending)*
  - Support **Official RentZ Hub** accounts (items go under Official Listing with the RentZ Official badge) and **External Lenders** (no official badge; eligible for a "RentZ Verified" badge after verification). Both operate from the Partner Portal.
- [~] **14. Restrict unverified lenders from listing/activating products (#21)** *(In Progress — Backend item creation/activation blocks & auto-inactivation done; Partner Portal UI banner/locks pending)*
  - Lenders with pending verification can still log in to the Partner Portal, but cannot add/publish new listings, and any existing listings are moved to `inactive` until their verification is approved.

---

## Priority 4 — eKYC, Customer Verification (Orders) & Legal Agreement

- [~] **15. Restructure Users, Lenders & Orders Menus (#19)** *(In Progress — Frontend routes & sidebar restructuring pending)*
  - **Users**: Keep `List`, `Add New`, `eKYC Verification` (strictly user account eKYC requests only — no individual order verification), plus **`eKYC Setup (C)`**.
  - **Lenders**: Keep `List`, `Add New`, rename `Lender Registration` to **`Lender eKYC`**, plus **`eKYC Setup (L)`**.
  - **Orders**: Include **`Ongoing Orders`**, **`Completed Orders`**, and **`Customer Verifications`** (renamed from *2nd-level approval*) tabs/views.
- [~] **16. Conditional Customer Verification rules & video call link (#16)** *(In Progress — Backend rule evaluation & `videoCallLink` support done; Frontend rules & verification UI pending)*
  - Let Admin set rules for which products/users require **Customer Verification** before reaching the lender (e.g., high-value items or users with poor rental history), instead of checking every order.
  - Add an optional video call link field in manual verification, show video-call instructions to staff only when a link is provided, and remove duplicate instructions.
- [~] **17. Side-by-side document viewer without exposing backend URLs (#17)** *(In Progress — `/api/doc-proxy` & `DocumentSplitViewer` component created; Admin/Emp screen integration pending)*
  - Open uploaded KYC documents/files in a right-side split-pane frame inside the Admin/Employee verification screen for side-by-side checking, and proxy/hide raw backend URLs.
- [~] **18. Admin page for Legal Agreement template & fields (#13)** *(In Progress — Backend `legal-agreement` config API done; Frontend Master Data page & booking modal integration pending)*
  - Add a Master Data page in Admin where you can paste the legal agreement copy from your legal advisor and configure the dynamic fields/terms used during rental signing.

---

## Priority 5 — Badges, Shortcuts & Social Sharing

- [ ] **19. Pending review counts in sidebar (#3)** *(Pending)*
  - Display pending review count badges on **eKYC Verification** and **Lender eKYC** in the sidebar, matching the count style on List menus.
- [ ] **20. Orders shortcut in Admin/Employee header (#4)** *(Pending)*
  - Add a quick **Orders** button/shortcut in the top header bar of the Admin/Employee panel.
- [ ] **21. Product thumbnail on shared item links (#9)** *(Pending)*
  - Update dynamic Open Graph/Twitter metadata on `/items/[id]` so sharing an item on WhatsApp/social platforms shows the product's image instead of the RentZ logo.
