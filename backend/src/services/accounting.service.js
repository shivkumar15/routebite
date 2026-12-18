import {
  DEMO_LEDGER_OUTCOME,
  DEMO_REFUND_STATUS,
  DEMO_SETTLEMENT_STATUS,
} from '../constants/accounting.constants.js';
import { ORDER_STATUS } from '../constants/order.constants.js';
import { PAYMENT_STATUS } from '../constants/payment.constants.js';
import { Order } from '../models/order.model.js';
import { PartnerEarning } from '../models/partner-earning.model.js';
import { PartnerPayout } from '../models/partner-payout.model.js';
import { Payment } from '../models/payment.model.js';
import { AppError } from '../utils/app-error.js';
import { isFoodPurchaseCommitted } from '../utils/order-rules.js';

function integerPaise(value) {
  const amount = Number(value ?? 0);
  return Number.isSafeInteger(amount) ? amount : 0;
}

function resolveOutcome(orderStatus) {
  if (orderStatus === ORDER_STATUS.COMPLETED) return DEMO_LEDGER_OUTCOME.COMPLETED;
  if (orderStatus === ORDER_STATUS.MATCHING_FAILED) return DEMO_LEDGER_OUTCOME.MATCHING_FAILED;
  if (orderStatus === ORDER_STATUS.CANCELLED) return DEMO_LEDGER_OUTCOME.CANCELLED;
  if (orderStatus === ORDER_STATUS.ADMIN_REVIEW_REQUIRED) {
    return DEMO_LEDGER_OUTCOME.ADMIN_REVIEW_REQUIRED;
  }
  return DEMO_LEDGER_OUTCOME.IN_PROGRESS;
}

export function buildDemoLedgerProjection({ order, payment = null, earning = null }) {
  const outcome = resolveOutcome(order.status);
  const completed = outcome === DEMO_LEDGER_OUTCOME.COMPLETED;
  const matchingFailed = outcome === DEMO_LEDGER_OUTCOME.MATCHING_FAILED;
  const cancelled = outcome === DEMO_LEDGER_OUTCOME.CANCELLED;
  const reviewRequired = outcome === DEMO_LEDGER_OUTCOME.ADMIN_REVIEW_REQUIRED;
  const fullyReversed = matchingFailed || cancelled;

  const testPaymentPaise =
    integerPaise(payment?.amountPaise) + integerPaise(payment?.walletAppliedPaise);
  const estimatedTotalPaise = integerPaise(order.pricing?.estimatedCustomerTotalPaise);
  const finalTotalPaise = integerPaise(
    order.pricing?.finalCustomerTotalPaise ?? estimatedTotalPaise,
  );
  const actualFoodCostPaise = integerPaise(
    order.priceAdjustment?.amountPaidPaise ??
      order.priceAdjustment?.actualFoodCostPaise ??
      order.pricing?.estimatedFoodCostPaise,
  );

  const partnerBaseEarningPaise = completed
    ? integerPaise(earning?.baseEarningPaise)
    : 0;
  const partnerIncentivePaise = completed
    ? integerPaise(earning?.incentivePaise)
    : 0;
  const partnerTipPaise = completed ? integerPaise(earning?.tipPaise) : 0;
  const partnerTotalEarningPaise = completed
    ? integerPaise(
        earning?.totalEarningPaise ??
          partnerBaseEarningPaise + partnerIncentivePaise + partnerTipPaise,
      )
    : 0;

  const purchaseCommitted = isFoodPurchaseCommitted(order);
  const currentDemoTotalPaise = fullyReversed ? 0 : finalTotalPaise;
  const customerAdjustmentPaise = fullyReversed
    ? -testPaymentPaise
    : completed
      ? finalTotalPaise - testPaymentPaise
      : 0;

  const demoRefundPaise =
    fullyReversed && !purchaseCommitted
      ? testPaymentPaise
      : completed
        ? Math.max(0, testPaymentPaise - finalTotalPaise)
        : 0;
  const demoAdditionalChargePaise = completed
    ? Math.max(0, finalTotalPaise - testPaymentPaise)
    : 0;

  const hasRealRefund = [
    PAYMENT_STATUS.REFUND_PENDING,
    PAYMENT_STATUS.REFUNDED,
    PAYMENT_STATUS.REFUND_FAILED,
  ].includes(payment?.status);

  let refundStatus = DEMO_REFUND_STATUS.NONE;
  let refundReason = null;
  let refundAmountPaise = demoRefundPaise;

  const refundChoice = order.priceAdjustment?.refundChoice ?? 'NONE';
  const refundedOrCreditedPaise = integerPaise(order.priceAdjustment?.refundedOrCreditedPaise);
  const waivedDifferencePaise = integerPaise(order.priceAdjustment?.waivedDifferencePaise);

  if (hasRealRefund) {
    refundStatus = payment.status;
    refundAmountPaise = integerPaise(
      payment.refundedAmountPaise || payment.amountPaise,
    );
    if (payment.status === PAYMENT_STATUS.REFUNDED) {
      refundReason = 'Refund processed via Razorpay.';
    } else if (payment.status === PAYMENT_STATUS.REFUND_PENDING) {
      refundReason = 'Refund has been initiated with Razorpay and is pending confirmation.';
    } else {
      refundReason = payment.refundFailureReason ?? 'Refund failed and requires admin review.';
    }
  } else if (refundChoice === 'WALLET_CREDIT' && refundedOrCreditedPaise > 0) {
    refundStatus = 'WALLET_CREDITED';
    refundAmountPaise = refundedOrCreditedPaise;
    refundReason = 'Lower food price difference credited to customer RouteBite wallet.';
  } else if (refundChoice === 'TIP_PARTNER' && refundedOrCreditedPaise > 0) {
    refundStatus = 'TIPPED_TO_PARTNER';
    refundAmountPaise = refundedOrCreditedPaise;
    refundReason = 'Customer explicitly chose to tip the delivery partner with the price difference.';
  } else if (waivedDifferencePaise > 0) {
    refundStatus = 'WAIVED_ROUNDING_DIFFERENCE';
    refundAmountPaise = 0;
    refundReason = `Rs ${(waivedDifferencePaise / 100).toFixed(2)} rounding difference, not refunded.`;
  } else if (matchingFailed && testPaymentPaise > 0) {
    refundStatus = DEMO_REFUND_STATUS.MATCHING_FAILURE_REPRESENTED;
    refundReason = 'No delivery partner completed matching, so the full test payment is represented as refundable.';
  } else if (cancelled && testPaymentPaise > 0) {
    refundStatus = DEMO_REFUND_STATUS.CANCELLATION_REPRESENTED;
    refundReason = 'The request was cancelled before food pickup, so the full confirmed test payment is represented as refundable.';
  } else if (reviewRequired) {
    refundStatus = DEMO_REFUND_STATUS.REVIEW_PENDING;
    refundReason = 'The order has financial or fulfilment exposure that requires operations review before any refund or settlement outcome is represented.';
  } else if (completed && demoRefundPaise > 0) {
    refundStatus = DEMO_REFUND_STATUS.ADJUSTMENT_REPRESENTED;
    refundReason = 'The final demo total is lower than the original Razorpay test payment.';
  }

  return {
    mode: 'DEMO_ONLY',
    currency: payment?.currency ?? 'INR',
    orderId: order._id?.toString?.() ?? order.id ?? null,
    orderStatus: order.status,
    outcome,
    providerPayment: {
      provider: payment?.provider ?? null,
      mode: payment?.mode ?? null,
      status: payment?.status ?? null,
      amountPaise: testPaymentPaise,
      confirmedAt: payment?.confirmedAt ?? null,
    },
    customer: {
      testPaymentPaise,
      estimatedTotalPaise,
      currentDemoTotalPaise,
      adjustmentPaise: customerAdjustmentPaise,
      demoRefundPaise,
      demoAdditionalChargePaise,
    },
    food: {
      reimbursementPaise: completed ? actualFoodCostPaise : 0,
      actualFoodCostPaise: completed ? actualFoodCostPaise : null,
    },
    partner: {
      baseEarningPaise: partnerBaseEarningPaise,
      incentivePaise: partnerIncentivePaise,
      tipPaise: partnerTipPaise,
      totalEarningPaise: partnerTotalEarningPaise,
    },
    platform: {
      feePaise: completed ? integerPaise(order.pricing?.platformFeePaise) : 0,
      subsidyPaise: partnerIncentivePaise,
    },
    refund: {
      status: refundStatus,
      amountPaise: refundAmountPaise,
      reason: refundReason,
      choice: refundChoice,
      waivedDifferencePaise,
      providerRefundId: payment?.providerRefundId ?? null,
      refundRequestedAt: payment?.refundRequestedAt ?? null,
      refundedAt: payment?.refundedAt ?? null,
      failureReason: payment?.refundFailureReason ?? null,
    },
    settlement: {
      status: completed
        ? DEMO_SETTLEMENT_STATUS.REPRESENTED
        : reviewRequired
          ? DEMO_SETTLEMENT_STATUS.REVIEW_REQUIRED
          : DEMO_SETTLEMENT_STATUS.NOT_APPLICABLE,
    },
    recovery: {
      event: order.recovery?.lastEvent ?? 'NONE',
      actor: order.recovery?.lastActor ?? null,
      reason: order.recovery?.reason ?? null,
      occurredAt: order.recovery?.occurredAt ?? null,
      rematchCount: order.recovery?.rematchCount ?? 0,
    },
    note:
      'Internal prototype accounting only. Razorpay Test Mode and this ledger do not represent real settlement, payout, extra charge, or refund movement.',
  };
}

export async function getCustomerDemoLedger({ customerId, orderId }) {
  const order = await Order.findOne({ _id: orderId, customerId });
  if (!order) {
    throw new AppError('Order not found.', {
      statusCode: 404,
      code: 'ORDER_NOT_FOUND',
    });
  }

  const [payments, earning] = await Promise.all([
    Payment.find({
      orderId: order._id,
      customerId,
      status: {
        $in: [
          PAYMENT_STATUS.CONFIRMED,
          PAYMENT_STATUS.REFUND_PENDING,
          PAYMENT_STATUS.REFUNDED,
          PAYMENT_STATUS.REFUND_FAILED,
        ],
      },
    }).sort({ createdAt: 1 }),
    PartnerEarning.findOne({ orderId: order._id }),
  ]);

  let payment = null;
  if (payments.length === 1) {
    payment = payments[0];
  } else if (payments.length > 1) {
    const primary = payments[0];
    const totalAmountPaise = payments.reduce((sum, p) => sum + integerPaise(p.amountPaise), 0);
    const refundedItems = payments.filter((p) =>
      [PAYMENT_STATUS.REFUNDED, PAYMENT_STATUS.REFUND_PENDING, PAYMENT_STATUS.REFUND_FAILED].includes(p.status),
    );
    const totalRefundedPaise = refundedItems.reduce(
      (sum, p) => sum + integerPaise(p.refundedAmountPaise || p.amountPaise),
      0,
    );
    const allRefunded = refundedItems.length === payments.length && payments.every((p) => p.status === PAYMENT_STATUS.REFUNDED);
    const anyFailed = payments.some((p) => p.status === PAYMENT_STATUS.REFUND_FAILED);
    const anyPending = payments.some((p) => p.status === PAYMENT_STATUS.REFUND_PENDING);

    let aggregateStatus = primary.status;
    if (anyFailed) aggregateStatus = PAYMENT_STATUS.REFUND_FAILED;
    else if (anyPending) aggregateStatus = PAYMENT_STATUS.REFUND_PENDING;
    else if (allRefunded || refundedItems.length > 0) aggregateStatus = PAYMENT_STATUS.REFUNDED;

    const refundIds = payments.map((p) => p.providerRefundId).filter(Boolean);
    payment = {
      ...(primary.toObject ? primary.toObject() : primary),
      amountPaise: totalAmountPaise,
      refundedAmountPaise: totalRefundedPaise,
      status: aggregateStatus,
      providerRefundId: refundIds.join(', ') || null,
    };
  }

  return buildDemoLedgerProjection({ order, payment, earning });
}

export function summarizePartnerEarnings(earnings) {
  return earnings.reduce(
    (summary, earning) => {
      summary.baseEarningPaise += integerPaise(earning.baseEarningPaise);
      summary.incentivePaise += integerPaise(earning.incentivePaise);
      summary.totalEarningPaise += integerPaise(earning.totalEarningPaise);
      summary.completedEarningCount += 1;
      return summary;
    },
    {
      baseEarningPaise: 0,
      incentivePaise: 0,
      totalEarningPaise: 0,
      completedEarningCount: 0,
    },
  );
}

export async function getPartnerEarnings(partnerId) {
  const [earnings, payouts] = await Promise.all([
    PartnerEarning.find({ partnerId }).sort({ earnedAt: -1 }),
    PartnerPayout.find({ partnerId }).sort({ createdAt: -1 }).lean(),
  ]);
  const payoutByOrderId = new Map(payouts.map((p) => [p.orderId.toString(), p]));
  const orderIds = Array.from(
    new Set([
      ...earnings.map((e) => e.orderId.toString()),
      ...payouts.map((p) => p.orderId.toString()),
    ]),
  );
  const orders = orderIds.length
    ? await Order.find({ _id: { $in: orderIds } }).select(
        'vendorDisplayName status completedAt dropText',
      )
    : [];
  const orderById = new Map(orders.map((order) => [order._id.toString(), order]));

  const summary = summarizePartnerEarnings(earnings);
  summary.foodReimbursementPaise = payouts.reduce(
    (sum, p) => sum + integerPaise(p.foodReimbursementPaise),
    0,
  );
  summary.tipPaise = payouts.reduce((sum, p) => sum + integerPaise(p.tipPaise), 0);

  return {
    summary,
    earnings: earnings.map((earning) => {
      const order = orderById.get(earning.orderId.toString());
      const payout = payoutByOrderId.get(earning.orderId.toString());
      return {
        id: earning._id.toString(),
        orderId: earning.orderId.toString(),
        vendorDisplayName: order?.vendorDisplayName ?? 'Completed RouteBite order',
        dropLabel: order?.dropText ?? null,
        orderStatus: order?.status ?? null,
        baseEarningPaise: payout?.deliveryEarningPaise ?? earning.baseEarningPaise,
        incentivePaise: payout?.incentivePaise ?? earning.incentivePaise,
        tipPaise: payout?.tipPaise ?? earning.tipPaise ?? 0,
        foodReimbursementPaise: payout?.foodReimbursementPaise ?? 0,
        payoutStatus: payout?.status ?? null,
        totalEarningPaise:
          payout != null
            ? integerPaise(payout.deliveryEarningPaise) +
              integerPaise(payout.incentivePaise) +
              integerPaise(payout.tipPaise) +
              integerPaise(payout.adjustmentPaise)
            : earning.totalEarningPaise,
        earnedAt: earning.earnedAt,
      };
    }),
    note:
      'Delivery earnings and food reimbursements are tracked separately. Food money returned to you is never counted as income.',
  };
}
