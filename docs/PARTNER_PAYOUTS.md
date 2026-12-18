# Partner Bank Details & Itemised Payouts

RouteBite separates **food money reimbursed to the partner** from **delivery earnings** everywhere in the data model, APIs, CSV exports, and UI.

## 1. Bank Details & Security

- Stored on `Partner.bankDetails`: `accountHolderName`, `encryptedAccountNumber` (AES-256-GCM using `PAYOUT_ENCRYPTION_KEY`), `last4`, `ifsc`, `bankName`, `verificationStatus` (`UNVERIFIED | PENDING | VERIFIED | FAILED`), `verifiedAt`, `failureReason`, `nameMismatchFlagged`, and `changeHistory`.
- **Never exposed**: Full account numbers are never returned by any API (not even to admin), never logged, never included in error messages, and cleared from React state immediately on submit. Only `XXXXXX1234` (`last4`) is shown.
- **Validation**:
  - `ifsc`: uppercase `^[A-Z]{4}0[A-Z0-9]{6}$`
  - `accountNumber`: digits only, 9–18 characters (with matching `confirmAccountNumber`)
  - `accountHolderName`: 2–80 characters (names differing from the partner's verified application name are flagged for admin review, not blocked)
- **Changing bank details**: Requires the partner's current password + an email OTP (`POST /api/v1/partner/bank-details/change-otp`), resets `verificationStatus` to `PENDING`, blocks payouts until re-verified, records an audit entry, and emails the partner.
- **Verification provider**: Test mode verifies well-formed details automatically (`999999999000` is reserved to simulate `FAILED`). A Razorpay penny-drop integration point is marked in `partner-bank.service.js`.

## 2. Itemised Payout Ledger (`PartnerPayout`)

One `PartnerPayout` document per order (`orderId` unique index):

| Line | Meaning |
| --- | --- |
| `foodReimbursementPaise` | Exact amount paid at the shop (`priceAdjustment.amountPaidPaise ?? actualFoodCostPaise`), never the quote ceiling |
| `deliveryEarningPaise` | Partner base delivery earning |
| `incentivePaise` | Platform-funded delivery incentive |
| `tipPaise` | Customer tip (synced if chosen after completion) |
| `adjustmentPaise` | Signed admin adjustment (`adjustmentReason` required) |
| `totalPaise` | Server-enforced sum of all 5 lines (integer paise only) |

### Statuses

- `PENDING`: Waiting for scheduled payout execution or bank verification.
- `PROCESSING`: Transfer initiated with the payout provider (`providerPayoutId` unique).
- `PAID`: Transfer completed with `utr` and `paidAt`; partner notified in-app and by email.
- `ON_HOLD`: Order stopped after the partner paid the shop (e.g. `ADMIN_REVIEW_REQUIRED`, top-up window expiry, post-proof refusal). Admin can release or adjust with a required reason and audit entry.
- `FAILED`: Provider transfer failed; retried with backoff (`PAYOUT_RETRY_BASE_DELAY_MS`, `PAYOUT_MAX_RETRIES`), then partner notified and admin alerted.

## 3. Transparency APIs & UI

- Partner endpoints (rate-limited, owner-scoped):
  - `GET /api/v1/partner/payouts` (paginated, filterable by `status`, `from`, `to`)
  - `GET /api/v1/partner/payouts/summary` (today, this week, this month, all-time split into food reimbursed vs earnings vs incentives vs tips, plus pending/on-hold/paid totals)
  - `GET /api/v1/partner/payouts/statement.csv` (server-generated CSV matching the screen)
  - `GET /api/v1/partner/payouts/:orderId` (full itemised breakdown + payment proof URL + masked bank)
  - `POST /api/v1/partner/payouts/:orderId/dispute` (`"Something looks wrong"` dispute)
- Admin endpoints:
  - `GET /api/v1/admin/payouts` (filterable by `status`, totals, masked bank only)
  - `POST /api/v1/admin/payouts/:orderId/release`
  - `POST /api/v1/admin/payouts/:orderId/adjust`
  - `POST /api/v1/admin/payouts/:orderId/retry`

## 4. Before Going Live (Legal & Compliance Checklist)

Before switching from simulated/test mode to live payouts in production, complete the following outside the codebase:
1. **Partner KYC**: Complete full identity, PAN, and bank-account penny-drop verification for every delivery partner.
2. **Tax deduction (TDS) & invoicing**: Implement applicable TDS withholding (e.g. Section 194O / 194C in India), GST handling on platform fees, and compliant monthly payout statements/invoices.
3. **Payment-aggregator & RBI payout rules**: Ensure settlement and nodal/escrow account flows comply with Reserve Bank of India (RBI) Payment Aggregator / Payment Gateway guidelines for marketplace payouts.
4. **Live payout provider**: Plug in a production payout provider (such as **RazorpayX Payouts**) at the marked provider abstraction in `backend/src/services/payout.service.js` and `backend/src/services/partner-bank.service.js`, with live webhook signature verification.
