# RentZ RBAC Permissions — Production Database Seed Guide

This document lists all **48** RBAC permission entries stored in the `rbac_permissions` table (`RbacPermission` model in [schema.prisma](file:///Users/pruthvirajb/rentz-be/prisma/schema.prisma)).

> **Note:** Calling `GET /api/rbac/permissions` as an authenticated admin automatically inserts any missing keys via `ensureDefaultPermissions()`. If your production team prefers seeding the database directly, use the MySQL script below.

## 1. Permission Reference Table

### Page / Navigation Permissions (24)

| `key` | `label` | `pageKey` | `apiPattern` |
| --- | --- | --- | --- |
| `dashboard` | Dashboard Overview (View) | `dashboard` | `/api/rentals` |
| `users-list` | Renters Directory (View) | `users-list` | `/api/users` |
| `users-add` | Add New Renter | `users-add` | `/api/users` |
| `providers-list` | Lenders Directory (View) | `providers-list` | `/api/users` |
| `providers-add` | Add New Lender | `providers-add` | `/api/users` |
| `official-listing` | Product Listing: Official Listing (View/Add) | `official-listing` | `/api/items` |
| `lender-listings` | Product Listing: Lender Listings (View) | `lender-listings` | `/api/items` |
| `orders` | Orders, Agreements & Returns (View) | `orders` | `/api/rentals` |
| `requests-ekyc` | Rental 2nd-Level eKYC Queue (View) | `requests-ekyc` | `/api/rentals` |
| `requests-provider` | Lender Registration KYC (View) | `requests-provider` | `/api/users` |
| `requests-listing` | Product Listing: Listing Approvals (View) | `requests-listing` | `/api/items` |
| `master-hubs` | RentZ Hubs (View) | `master-hubs` | `/api/hubs` |
| `master-categories` | Product Categories (View) | `master-categories` | `/api/categories` |
| `master-docs` | Identity Doc Types (View) | `master-docs` | `/api/config` |
| `master-fees` | Fees & Commission (View) | `master-fees` | `/api/config` |
| `master-razorpay` | Razorpay Payment Setup (View) | `master-razorpay` | `/api/config` |
| `master-cashfree` | Cashfree eKYC & Age Rules (View) | `master-cashfree` | `/api/config` |
| `master-smtp` | Zoho Mail & SMTP Setup (View) | `master-smtp` | `/api/config` |
| `master-pages` | Website Pages Content (View) | `master-pages` | `/api/config` |
| `master-faq` | Help & FAQs (View) | `master-faq` | `/api/config` |
| `master-contact` | Contact Us & Enquiries (View) | `master-contact` | `/api/enquiries` |
| `access-users` | Accesses: Employee Users | `access-users` | `/api/rbac` |
| `access-roles` | Accesses: Roles | `access-roles` | `/api/rbac` |
| `access-permissions` | Accesses: Permissions | `access-permissions` | `/api/rbac` |

### Granular Action Permissions (24)

| `key` | `label` | `pageKey` | `apiPattern` |
| --- | --- | --- | --- |
| `users-status` | Action: Enable/Disable Renter & Request Re-KYC | `users-list` | `/api/users` |
| `users-delete` | Action: Delete Renter Account | `users-list` | `/api/users` |
| `users-ekyc-action` | Action: Review Manual Account eKYC | `requests-ekyc` | `/api/ekyc` |
| `providers-status` | Action: Enable/Disable Lender Account | `providers-list` | `/api/users` |
| `items-create` | Action: Add Official Fleet Item | `official-listing` | `/api/items` |
| `items-edit` | Action: Edit / Change Status of Product Listing | `official-listing` | `/api/items` |
| `items-delete` | Action: Delete Product Listing | `official-listing` | `/api/items` |
| `orders-extend` | Action: Extend Rental Period | `orders` | `/api/rentals` |
| `orders-settle` | Action: Settle Return / Reject Return | `orders` | `/api/rentals` |
| `orders-delete` | Action: Delete Rental Order | `orders` | `/api/rentals` |
| `requests-ekyc-action` | Action: Approve / Need Info / Reject Rental eKYC | `requests-ekyc` | `/api/rentals` |
| `requests-provider-action` | Action: Approve / Reject Lender KYC | `requests-provider` | `/api/users` |
| `requests-listing-action` | Action: Approve / Reject Listing Request | `requests-listing` | `/api/items` |
| `master-hubs-edit` | Action: Add / Edit / Toggle / Delete Hubs | `master-hubs` | `/api/hubs` |
| `master-categories-edit` | Action: Add / Edit / Delete Product Categories | `master-categories` | `/api/categories` |
| `master-docs-edit` | Action: Add / Edit / Delete Identity Doc Types | `master-docs` | `/api/config` |
| `master-fees-edit` | Action: Update Fees & Commission | `master-fees` | `/api/config` |
| `master-razorpay-edit` | Action: Update Razorpay Payment Setup | `master-razorpay` | `/api/config` |
| `master-cashfree-edit` | Action: Update Cashfree eKYC & Verification Criteria | `master-cashfree` | `/api/config` |
| `master-smtp-edit` | Action: Update & Test Zoho Mail / SMTP Setup | `master-smtp` | `/api/config` |
| `master-pages-edit` | Action: Edit Website Pages Content | `master-pages` | `/api/config` |
| `master-faq-edit` | Action: Add / Edit / Delete Help FAQs | `master-faq` | `/api/config` |
| `master-contact-reply` | Action: Change Enquiry Status & Reply via Mail | `master-contact` | `/api/enquiries` |
| `master-contact-delete` | Action: Delete Contact Enquiry | `master-contact` | `/api/enquiries` |

---

## 2. Production MySQL Seed Script (`rbac_permissions`)

```sql
INSERT INTO rbac_permissions (`id`, `key`, `label`, `pageKey`, `apiPattern`, `createdAt`)
VALUES
  (UUID(), 'dashboard', 'Dashboard Overview (View)', 'dashboard', '/api/rentals', NOW()),
  (UUID(), 'users-list', 'Renters Directory (View)', 'users-list', '/api/users', NOW()),
  (UUID(), 'users-add', 'Add New Renter', 'users-add', '/api/users', NOW()),
  (UUID(), 'providers-list', 'Lenders Directory (View)', 'providers-list', '/api/users', NOW()),
  (UUID(), 'providers-add', 'Add New Lender', 'providers-add', '/api/users', NOW()),
  (UUID(), 'official-listing', 'Product Listing: Official Listing (View/Add)', 'official-listing', '/api/items', NOW()),
  (UUID(), 'lender-listings', 'Product Listing: Lender Listings (View)', 'lender-listings', '/api/items', NOW()),
  (UUID(), 'orders', 'Orders, Agreements & Returns (View)', 'orders', '/api/rentals', NOW()),
  (UUID(), 'requests-ekyc', 'Rental 2nd-Level eKYC Queue (View)', 'requests-ekyc', '/api/rentals', NOW()),
  (UUID(), 'requests-provider', 'Lender Registration KYC (View)', 'requests-provider', '/api/users', NOW()),
  (UUID(), 'requests-listing', 'Product Listing: Listing Approvals (View)', 'requests-listing', '/api/items', NOW()),
  (UUID(), 'master-hubs', 'RentZ Hubs (View)', 'master-hubs', '/api/hubs', NOW()),
  (UUID(), 'master-categories', 'Product Categories (View)', 'master-categories', '/api/categories', NOW()),
  (UUID(), 'master-docs', 'Identity Doc Types (View)', 'master-docs', '/api/config', NOW()),
  (UUID(), 'master-fees', 'Fees & Commission (View)', 'master-fees', '/api/config', NOW()),
  (UUID(), 'master-razorpay', 'Razorpay Payment Setup (View)', 'master-razorpay', '/api/config', NOW()),
  (UUID(), 'master-cashfree', 'Cashfree eKYC & Age Rules (View)', 'master-cashfree', '/api/config', NOW()),
  (UUID(), 'master-smtp', 'Zoho Mail & SMTP Setup (View)', 'master-smtp', '/api/config', NOW()),
  (UUID(), 'master-pages', 'Website Pages Content (View)', 'master-pages', '/api/config', NOW()),
  (UUID(), 'master-faq', 'Help & FAQs (View)', 'master-faq', '/api/config', NOW()),
  (UUID(), 'master-contact', 'Contact Us & Enquiries (View)', 'master-contact', '/api/enquiries', NOW()),
  (UUID(), 'access-users', 'Accesses: Employee Users', 'access-users', '/api/rbac', NOW()),
  (UUID(), 'access-roles', 'Accesses: Roles', 'access-roles', '/api/rbac', NOW()),
  (UUID(), 'access-permissions', 'Accesses: Permissions', 'access-permissions', '/api/rbac', NOW()),
  (UUID(), 'users-status', 'Action: Enable/Disable Renter & Request Re-KYC', 'users-list', '/api/users', NOW()),
  (UUID(), 'users-delete', 'Action: Delete Renter Account', 'users-list', '/api/users', NOW()),
  (UUID(), 'users-ekyc-action', 'Action: Review Manual Account eKYC', 'requests-ekyc', '/api/ekyc', NOW()),
  (UUID(), 'providers-status', 'Action: Enable/Disable Lender Account', 'providers-list', '/api/users', NOW()),
  (UUID(), 'items-create', 'Action: Add Official Fleet Item', 'official-listing', '/api/items', NOW()),
  (UUID(), 'items-edit', 'Action: Edit / Change Status of Product Listing', 'official-listing', '/api/items', NOW()),
  (UUID(), 'items-delete', 'Action: Delete Product Listing', 'official-listing', '/api/items', NOW()),
  (UUID(), 'orders-extend', 'Action: Extend Rental Period', 'orders', '/api/rentals', NOW()),
  (UUID(), 'orders-settle', 'Action: Settle Return / Reject Return', 'orders', '/api/rentals', NOW()),
  (UUID(), 'orders-delete', 'Action: Delete Rental Order', 'orders', '/api/rentals', NOW()),
  (UUID(), 'requests-ekyc-action', 'Action: Approve / Need Info / Reject Rental eKYC', 'requests-ekyc', '/api/rentals', NOW()),
  (UUID(), 'requests-provider-action', 'Action: Approve / Reject Lender KYC', 'requests-provider', '/api/users', NOW()),
  (UUID(), 'requests-listing-action', 'Action: Approve / Reject Listing Request', 'requests-listing', '/api/items', NOW()),
  (UUID(), 'master-hubs-edit', 'Action: Add / Edit / Toggle / Delete Hubs', 'master-hubs', '/api/hubs', NOW()),
  (UUID(), 'master-categories-edit', 'Action: Add / Edit / Delete Product Categories', 'master-categories', '/api/categories', NOW()),
  (UUID(), 'master-docs-edit', 'Action: Add / Edit / Delete Identity Doc Types', 'master-docs', '/api/config', NOW()),
  (UUID(), 'master-fees-edit', 'Action: Update Fees & Commission', 'master-fees', '/api/config', NOW()),
  (UUID(), 'master-razorpay-edit', 'Action: Update Razorpay Payment Setup', 'master-razorpay', '/api/config', NOW()),
  (UUID(), 'master-cashfree-edit', 'Action: Update Cashfree eKYC & Verification Criteria', 'master-cashfree', '/api/config', NOW()),
  (UUID(), 'master-smtp-edit', 'Action: Update & Test Zoho Mail / SMTP Setup', 'master-smtp', '/api/config', NOW()),
  (UUID(), 'master-pages-edit', 'Action: Edit Website Pages Content', 'master-pages', '/api/config', NOW()),
  (UUID(), 'master-faq-edit', 'Action: Add / Edit / Delete Help FAQs', 'master-faq', '/api/config', NOW()),
  (UUID(), 'master-contact-reply', 'Action: Change Enquiry Status & Reply via Mail', 'master-contact', '/api/enquiries', NOW()),
  (UUID(), 'master-contact-delete', 'Action: Delete Contact Enquiry', 'master-contact', '/api/enquiries', NOW())
ON DUPLICATE KEY UPDATE
  `label` = VALUES(`label`),
  `pageKey` = VALUES(`pageKey`),
  `apiPattern` = VALUES(`apiPattern`);
```
