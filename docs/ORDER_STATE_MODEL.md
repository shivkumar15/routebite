# RouteBite — Canonical Order State Model

> **Status:** CONFIRMED FOR PROTOTYPE
>
> This document is the canonical source of truth for order-state semantics from Phase 4 onward. Where older sections of `DATABASE_DESIGN.md`, `PRODUCT_REQUIREMENTS.md`, `PAYMENT_FLOW.md`, or `IMPLEMENTATION_PLAN.md` conflict with this document, this document wins until those older sections are cleaned up.

## Core rule

Order state and payment state are separate concepts.

- `order.status` describes fulfillment/business progress.
- payment status lives in the payment model introduced in the payment phase.
- provider/test-payment events may appear in the order timeline, but they are not order statuses.

## Canonical order statuses

```text
DRAFT
AWAITING_PAYMENT
MATCHING
ASSIGNED
PARTNER_TO_PICKUP
PRICE_CONFIRMATION_REQUIRED
AWAITING_CUSTOMER_TOPUP
AWAITING_CUSTOMER_REMATCH_DECISION
PICKED_UP
OUT_FOR_DELIVERY
DELIVERY_OTP_REQUIRED
DELIVERED
COMPLETED
MATCHING_FAILED
CANCELLED
FAILED
ADMIN_REVIEW_REQUIRED
```

### Phase 4

New customer orders begin only as:

```text
DRAFT
```

Phase 4 does not move an order into payment or matching states.

### Phase 5 payment handoff

When checkout/payment begins, the order may move:

```text
DRAFT -> AWAITING_PAYMENT
```

Payment itself is tracked separately using payment states such as:

```text
CREATED
PAYMENT_PENDING
PAYMENT_CONFIRMED
PAYMENT_FAILED
REFUND_PENDING
REFUNDED
REFUND_FAILED
DEMO_REFUND_PENDING
DEMO_REFUNDED
DEMO_SETTLEMENT_PENDING
DEMO_SETTLED
```

Matching may begin only after authoritative backend payment confirmation:

```text
payment.status = PAYMENT_CONFIRMED
order.status = MATCHING
```

## Explicitly not order statuses

The following must not be stored in `order.status`:

```text
PAYMENT_PENDING
TEST_PAYMENT_SUCCESS
PAYMENT_FAILED
PAYMENT_CONFIRMED
```

`TEST_PAYMENT_SUCCESS` may be recorded as a timeline/event label if useful, but never as the order's durable fulfillment state.

## Phase 4 editability rule

A customer may create or edit only their own order while:

```text
order.status = DRAFT
```

No generic API may accept an arbitrary `status` field from a customer.

## Location rule

Pickup and drop points are stored internally as GeoJSON:

```js
{
  type: 'Point',
  coordinates: [longitude, latitude]
}
```

The user-facing product should eventually use search/map-pin selection; latitude and longitude are implementation details rather than expected user knowledge.

## Money rule

All authoritative money values use integer paise.

```text
₹200.00 -> 20000
```

Floating-point rupee values are not authoritative storage.


---

## Lower-Price Adjustment & Post-Completion States

- When `reportActualFoodPrice` records `actualFoodCostPaise < estimatedFoodCostPaise`, `priceAdjustment.status` becomes `AUTO_DECREASED` and `pricing.finalCustomerTotalPaise` is lowered, while the order stays in `PARTNER_TO_PICKUP`.
- Only upon `COMPLETED` (after delivery OTP verification) does `priceAdjustment.refundDuePaise` or `priceAdjustment.waivedDifferencePaise` become active.
- If the customer submits a dispute (`POST /api/v1/orders/:orderId/difference-dispute`) within 24 hours of completion, or if a Razorpay partial refund fails after retries, the order transitions from `COMPLETED` to `ADMIN_REVIEW_REQUIRED` for operations review.


---

## Quote -> Payment Proof -> Pickup Order & Cancellation Cutoff

1. **Partner arrives at shop (`PARTNER_TO_PICKUP`)**:
   - Step 1: Partner submits a **price quote** (`POST /api/v1/partner/active-order/price-quote`, with bill/menu photo required when different from estimate). Partner has **not** paid yet.
   - Step 2 (if quote > estimate): Order enters `PRICE_CONFIRMATION_REQUIRED`. Partner must **not** pay until customer approves (and top-up payment confirms). Customer cannot use `/cancel` here — they choose **Approve** or **Reject** (free exit: releases partner, records `PRICE_REJECTED_BY_CUSTOMER`, enters `AWAITING_CUSTOMER_REMATCH_DECISION`).
   - Step 3 (quote equal/lower, or higher approved): Partner pays the shop and submits **payment proof** (`POST /api/v1/partner/active-order/payment-proof` with `PAYMENT_PROOF` screenshot and `amountPaidPaise <= approvedQuotePaise`). This sets `priceAdjustment.paymentProofSubmittedAt` and `foodPurchaseCommitted = true`.
   - Step 4: Partner calls **confirm pickup** (`POST /api/v1/partner/active-order/confirm-pickup`), which refuses (`409 PAYMENT_PROOF_REQUIRED`) if payment proof has not been submitted.

### Customer Cancellation Cutoff Table

| State / Condition | Customer Cancel Allowed? | Behavior |
|---|---|---|
| `DRAFT`, `AWAITING_PAYMENT`, `MATCHING`, `ASSIGNED`, `AWAITING_CUSTOMER_REMATCH_DECISION` | Yes | Free cancellation + full refund |
| `PARTNER_TO_PICKUP` (before `paymentProofSubmittedAt`) | Yes | Free cancellation + full refund |
| `PRICE_CONFIRMATION_REQUIRED` | No (use Reject) | Customer chooses Approve or Reject (free exit) |
| `PARTNER_TO_PICKUP` (after `paymentProofSubmittedAt`) | No (`409 CANCELLATION_AFTER_PURCHASE_REQUIRES_REVIEW`) | Food bought; customer can tap **Need help?** for support review |
| `PICKED_UP`, `OUT_FOR_DELIVERY`, `DELIVERY_OTP_REQUIRED`, `DELIVERED`, `COMPLETED` | No (`409`) | Food bought / in transit; admin review only |
