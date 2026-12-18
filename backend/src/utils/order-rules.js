import { PRICE_ADJUSTMENT_STATUS, TOPUP_STATUS } from '../constants/delivery.constants.js';
import { ORDER_STATUS } from '../constants/order.constants.js';
import { CUSTOMER_CANCELLABLE_ORDER_STATUSES } from '../constants/recovery.constants.js';

export const POST_PURCHASE_ORDER_STATUSES = Object.freeze([
  ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
  ORDER_STATUS.PICKED_UP,
  ORDER_STATUS.OUT_FOR_DELIVERY,
  ORDER_STATUS.DELIVERY_OTP_REQUIRED,
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.COMPLETED,
]);

/**
 * Single source of truth for whether the order has passed the cancellation cutoff
 * (customer approved a higher price, partner uploaded payment proof, or post-purchase).
 */
export function isFoodPurchaseCommitted(order) {
  if (!order) return false;
  if (order.priceAdjustment?.paymentProofSubmittedAt) return true;
  if (order.priceAdjustment?.foodPurchaseCommitted) return true;
  return POST_PURCHASE_ORDER_STATUSES.includes(order.status);
}

/**
 * Single source of truth for customer cancellation eligibility and blocked reason,
 * used by both server cancellation enforcement and API responses for the UI.
 */
export function getCustomerCancellationEligibility(order) {
  if (!order) {
    return {
      cancellable: false,
      cancelBlockedReason: 'Order not found.',
    };
  }

  if (order.priceAdjustment?.approvedAt && !order.priceAdjustment?.paymentProofSubmittedAt) {
    return {
      cancellable: false,
      cancelBlockedReason:
        'After you approve a price increase, this order can no longer be cancelled.',
    };
  }

  if (isFoodPurchaseCommitted(order)) {
    return {
      cancellable: false,
      cancelBlockedReason:
        'Your rider has already bought your food. This order can no longer be cancelled.',
    };
  }

  if (order.status === ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED) {
    return {
      cancellable: false,
      cancelBlockedReason:
        'Please approve or reject the new price quote instead of cancelling.',
    };
  }

  if (!CUSTOMER_CANCELLABLE_ORDER_STATUSES.includes(order.status)) {
    return {
      cancellable: false,
      cancelBlockedReason: 'This order cannot be cancelled from its current state.',
    };
  }

  return {
    cancellable: true,
    cancelBlockedReason: null,
  };
}

/**
 * Backward-compatible normalization for in-flight orders created before
 * the quote vs. payment-proof / top-up split.
 */
export function migrateInFlightOrderPriceAdjustment(order) {
  if (!order?.priceAdjustment) return order;
  const adj = order.priceAdjustment;
  if (adj.reportedAt && !adj.quotedAt) {
    adj.quotePaise = adj.actualFoodCostPaise ?? null;
    adj.quotedAt = adj.reportedAt;
    adj.quoteAssetId = adj.receiptAssetId ?? null;
  }
  if (adj.status === PRICE_ADJUSTMENT_STATUS.APPROVED && !adj.approvedAt) {
    adj.approvedAt = adj.resolvedAt ?? new Date();
  }
  if (adj.differenceToPayPaise == null && adj.differencePaise != null && adj.differencePaise > 0) {
    adj.differenceToPayPaise = adj.differencePaise;
  }
  if (!adj.topupStatus) {
    adj.topupStatus = TOPUP_STATUS.NONE;
  }
  if (adj.finalChargedPaise == null && order.pricing?.finalCustomerTotalPaise != null) {
    adj.finalChargedPaise = order.pricing.finalCustomerTotalPaise;
  }
  if (POST_PURCHASE_ORDER_STATUSES.includes(order.status) && !adj.foodPurchaseCommitted) {
    adj.foodPurchaseCommitted = true;
  }
  return order;
}
