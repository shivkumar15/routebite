# Phase 12 — Cancellation and Failure Recovery

## Goal

Every cancellation/failure ends in a durable visible state. RouteBite must not leave an order, partner, offer, or demo financial outcome stuck indefinitely.

## Customer cancellation

Automatic customer cancellation is allowed only before food pickup:

`DRAFT`, `AWAITING_PAYMENT`, `MATCHING`, `ASSIGNED`, `PARTNER_TO_PICKUP`, `PRICE_CONFIRMATION_REQUIRED` → `CANCELLED`

If payment was already confirmed, the demo ledger represents a full refund. This does not issue or claim a live Razorpay refund.

After `PICKED_UP`, automatic customer cancellation is blocked because food/payment exposure already exists.

## Partner cannot complete

A single partner recovery action classifies the order by purchase boundary.

Before pickup:

`ASSIGNED`, `PARTNER_TO_PICKUP`, `PRICE_CONFIRMATION_REQUIRED` → release partner → `AWAITING_CUSTOMER_REMATCH_DECISION` (with 10-minute decision deadline). Customer chooses `REMATCH` (`MATCHING` while keeping original payment and excluded-partner list) or `CANCEL` (`CANCELLED` + Razorpay refund); timeout auto-cancels and refunds.

The cancelling partner is added to the order recovery exclusion list and filtered before the next offer batch is dispatched.

After pickup:

`PICKED_UP`, `OUT_FOR_DELIVERY`, `DELIVERY_OTP_REQUIRED` → release partner → `ADMIN_REVIEW_REQUIRED`.

No automatic rematch or refund is invented after food pickup.

## Existing explicit recovery paths

- no eligible partner / exhausted offers → `MATCHING_FAILED`
- price approval timeout → `ADMIN_REVIEW_REQUIRED`
- wrong OTP → explicit error + remaining attempts
- expired OTP → customer can rotate a new OTP
- payment failure → payment remains failed/retryable according to payment flow
- maps/routing failure → candidate rejected or matching failure rather than indefinite loading

## Recovery metadata

Order stores the latest recovery event, actor, reason, timestamp, rematch count and partner IDs excluded from retry.

Customer APIs expose safe recovery metadata but never expose the internal excluded-partner list.

## Exit criteria

- customer can cancel before pickup
- customer cannot auto-cancel after pickup
- paid pre-pickup cancellation represents a full demo refund
- partner failure before pickup releases partner and attempts rematch
- the same cancelling partner is not re-offered the same order during recovery
- partner failure after pickup goes to admin review
- partner active-order link is cleared on partner recovery
- no recovery path claims real Razorpay refund/payout/settlement


---

## Updated Cancellation Cutoff & Quote Rejection Flow

- **Cancellation cutoff (`isFoodPurchaseCommitted`)**: Customer free cancellation is allowed only until the partner submits payment proof (`priceAdjustment.paymentProofSubmittedAt` is null and status is not `PICKED_UP` onward).
- **In `PRICE_CONFIRMATION_REQUIRED`**: Customer cancellation is removed; the customer uses **Approve** or **Reject**. Rejecting a quote before purchase releases the partner, closes chat, cancels pending offers, records `PRICE_REJECTED_BY_CUSTOMER`, and moves the order to `AWAITING_CUSTOMER_REMATCH_DECISION` (rematch at original price or cancel and refund, with 10-minute auto-cancel timeout).
- **Post-purchase partner failure**: If a partner cannot complete after submitting payment proof (even before `PICKED_UP`), the order does **not** auto-rematch; it moves to `ADMIN_REVIEW_REQUIRED` with `recovery.foodReimbursementOnHold = true` for operations review.


---

## Approval Lock & `AWAITING_CUSTOMER_TOPUP` Cutoff

- Customer cancellation is blocked with `409 CANCELLATION_AFTER_APPROVAL` as soon as `priceAdjustment.approvedAt` is set (immediately when the customer approves a price increase) or in `AWAITING_CUSTOMER_TOPUP` and all later states.
- `cancellable` and `cancelBlockedReason` are computed in `getCustomerCancellationEligibility` (`backend/src/utils/order-rules.js`) and returned on every customer order response so the UI never guesses.
