import mongoose from 'mongoose';
import { env } from '../config/env.js';
import {
  DIFFERENCE_DISPUTE_WINDOW_HOURS,
  DIFFERENCE_REFUND_METHODS,
  MIN_REFUNDABLE_DIFFERENCE_PAISE,
} from '../constants/delivery.constants.js';
import { ORDER_STATUS } from '../constants/order.constants.js';
import { PAYMENT_PROVIDER, PAYMENT_STATUS } from '../constants/payment.constants.js';
import { Order } from '../models/order.model.js';
import { PartnerEarning } from '../models/partner-earning.model.js';
import { PartnerPayout } from '../models/partner-payout.model.js';
import { Payment } from '../models/payment.model.js';
import { AppError } from '../utils/app-error.js';
import { notify } from './notification.service.js';
import { emitToCustomer } from './realtime.service.js';
import { refundPartialOrderPayment } from './refund.service.js';
import { creditWallet } from './wallet.service.js';

export function formatRupees(paise) {
  return (Number(paise ?? 0) / 100).toFixed(2);
}

/**
 * Compute how much is owed to the customer when actual food cost is lower than estimate.
 * Only the food cost changes; delivery charge and platform fee remain fixed.
 */
export function calculateOwedDifferencePaise({
  amountPaidPaise,
  finalCustomerTotalPaise,
  minRefundablePaise = MIN_REFUNDABLE_DIFFERENCE_PAISE,
}) {
  const paid = Number(amountPaidPaise ?? 0);
  const finalTotal = Number(finalCustomerTotalPaise ?? 0);
  const owedPaise = Math.max(0, paid - finalTotal);

  if (owedPaise === 0) {
    return { owedPaise: 0, refundablePaise: 0, waivedPaise: 0 };
  }

  if (owedPaise < minRefundablePaise) {
    return { owedPaise, refundablePaise: 0, waivedPaise: owedPaise };
  }

  return { owedPaise, refundablePaise: owedPaise, waivedPaise: 0 };
}

export async function getTotalConfirmedPaidPaise(orderId, session = null) {
  const query = Payment.find({
    orderId,
    status: {
      $in: [
        PAYMENT_STATUS.CONFIRMED,
        PAYMENT_STATUS.REFUND_PENDING,
        PAYMENT_STATUS.REFUNDED,
        PAYMENT_STATUS.REFUND_FAILED,
      ],
    },
  }).lean();
  if (session) {
    query.session(session);
  }
  const payments = await query;
  return payments.reduce(
    (sum, payment) => sum + Number(payment.amountPaise ?? 0) + Number(payment.walletAppliedPaise ?? 0),
    0,
  );
}

async function refundPartialWithRetry({
  order,
  amountPaise,
  reason,
  maxAttempts = 3,
  backoffMs = 150,
}) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await refundPartialOrderPayment({
        orderId: order._id,
        amountPaise,
        reason,
      });
    } catch (error) {
      lastError = error;
      if (attempt < maxAttempts && backoffMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, backoffMs * attempt));
      }
    }
  }
  throw lastError;
}

export async function applyDifferenceRefundChoice({
  orderId,
  customerId = null,
  method,
  isSystemAuto = false,
  now = new Date(),
  retryBackoffMs = 150,
}) {
  if (
    ![
      DIFFERENCE_REFUND_METHODS.REFUND_TO_ORIGINAL,
      DIFFERENCE_REFUND_METHODS.WALLET_CREDIT,
      DIFFERENCE_REFUND_METHODS.TIP_PARTNER,
    ].includes(method)
  ) {
    throw new AppError('Invalid refund method choice.', {
      statusCode: 400,
      code: 'INVALID_REFUND_METHOD',
    });
  }

  if (
    method === DIFFERENCE_REFUND_METHODS.TIP_PARTNER &&
    !env.features.enableRiderTipRefundChoice
  ) {
    throw new AppError('Rider tip option is not enabled.', {
      statusCode: 403,
      code: 'TIP_REFUND_DISABLED',
    });
  }

  const precheck = await Order.findById(orderId);
  if (!precheck) {
    throw new AppError('Order not found.', { statusCode: 404, code: 'ORDER_NOT_FOUND' });
  }

  if (customerId && precheck.customerId.toString() !== customerId.toString()) {
    throw new AppError('Forbidden.', { statusCode: 403, code: 'FORBIDDEN' });
  }

  if (
    precheck.priceAdjustment?.refundChoice &&
    precheck.priceAdjustment.refundChoice !== DIFFERENCE_REFUND_METHODS.NONE
  ) {
    return {
      alreadyProcessed: true,
      method: precheck.priceAdjustment.refundChoice,
      amountPaise: precheck.priceAdjustment.refundDuePaise ?? 0,
      order: precheck,
    };
  }

  if (precheck.status !== ORDER_STATUS.COMPLETED) {
    throw new AppError('Refund choice is only available after delivery is completed.', {
      statusCode: 409,
      code: 'ORDER_NOT_COMPLETED',
    });
  }

  const refundDuePaise = Number(precheck.priceAdjustment?.refundDuePaise ?? 0);
  if (refundDuePaise <= 0) {
    throw new AppError('No refundable price difference is due for this order.', {
      statusCode: 409,
      code: 'NO_REFUND_DUE',
    });
  }

  const totalPaidPaise = await getTotalConfirmedPaidPaise(precheck._id);
  const maxAllowedPaise = Math.max(
    0,
    totalPaidPaise - Number(precheck.pricing?.finalCustomerTotalPaise ?? 0),
  );
  const alreadyReturned = Number(precheck.priceAdjustment?.refundedOrCreditedPaise ?? 0);

  if (alreadyReturned + refundDuePaise > maxAllowedPaise) {
    throw new AppError('Refund amount exceeds total paid minus final order total.', {
      statusCode: 409,
      code: 'REFUND_CAP_EXCEEDED',
    });
  }

  const claimed = await Order.findOneAndUpdate(
    {
      _id: precheck._id,
      status: ORDER_STATUS.COMPLETED,
      'priceAdjustment.refundDuePaise': { $gt: 0 },
      'priceAdjustment.refundChoice': DIFFERENCE_REFUND_METHODS.NONE,
    },
    {
      $set: {
        'priceAdjustment.refundChoice': method,
        'priceAdjustment.refundChoiceAt': now,
      },
    },
    { returnDocument: 'after' },
  );

  if (!claimed) {
    const latest = await Order.findById(precheck._id);
    return {
      alreadyProcessed: true,
      method: latest?.priceAdjustment?.refundChoice ?? method,
      amountPaise: latest?.priceAdjustment?.refundDuePaise ?? refundDuePaise,
      order: latest ?? precheck,
    };
  }

  if (method === DIFFERENCE_REFUND_METHODS.WALLET_CREDIT) {
    const session = await mongoose.startSession();
    let balancePaise = 0;
    try {
      await session.withTransaction(async () => {
        const creditResult = await creditWallet({
          userId: claimed.customerId,
          orderId: claimed._id,
          amountPaise: refundDuePaise,
          reason: 'LOWER_FOOD_PRICE_DIFFERENCE',
          session,
          emitEvent: false,
        });
        balancePaise = creditResult.balancePaise;

        await Order.updateOne(
          { _id: claimed._id },
          { $set: { 'priceAdjustment.refundedOrCreditedPaise': refundDuePaise } },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }

    emitToCustomer(claimed.customerId.toString(), 'wallet:credited', {
      orderId: claimed._id.toString(),
      amountPaise: refundDuePaise,
      balancePaise,
      reason: 'LOWER_FOOD_PRICE_DIFFERENCE',
      createdAt: now,
    });

    await notify({
      userId: claimed.customerId.toString(),
      type: 'WALLET_CREDITED',
      orderId: claimed._id,
      title: 'Wallet credited',
      body: `Rs ${formatRupees(refundDuePaise)} from your order price difference has been added to your RouteBite wallet.`,
      sendEmail: true,
    });

    const updatedOrder = await Order.findById(claimed._id);
    return {
      alreadyProcessed: false,
      method,
      amountPaise: refundDuePaise,
      balancePaise,
      order: updatedOrder ?? claimed,
    };
  }

  if (method === DIFFERENCE_REFUND_METHODS.TIP_PARTNER) {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await PartnerEarning.updateOne(
          { orderId: claimed._id },
          {
            $inc: {
              tipPaise: refundDuePaise,
              totalEarningPaise: refundDuePaise,
            },
          },
          { session },
        );
        await PartnerPayout.updateOne(
          { orderId: claimed._id },
          {
            $inc: {
              tipPaise: refundDuePaise,
              totalPaise: refundDuePaise,
            },
          },
          { session },
        );
        await Order.updateOne(
          { _id: claimed._id },
          { $set: { 'priceAdjustment.refundedOrCreditedPaise': refundDuePaise } },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }

    await notify({
      userId: claimed.customerId.toString(),
      type: 'PARTNER_TIP_APPLIED',
      orderId: claimed._id,
      title: 'Tip sent to rider',
      body: `You tipped your delivery partner Rs ${formatRupees(refundDuePaise)} from the food price difference.`,
      sendEmail: false,
    });

    const updatedOrder = await Order.findById(claimed._id);
    return {
      alreadyProcessed: false,
      method,
      amountPaise: refundDuePaise,
      order: updatedOrder ?? claimed,
    };
  }

  // REFUND_TO_ORIGINAL
  const confirmedPayment = await Payment.findOne({
    orderId: claimed._id,
    status: { $in: [PAYMENT_STATUS.CONFIRMED, PAYMENT_STATUS.REFUNDED] },
  }).sort({ createdAt: 1 });

  // If paid 100% by wallet (no Razorpay payment), credit wallet back.
  if (confirmedPayment && confirmedPayment.provider === PAYMENT_PROVIDER.WALLET && !confirmedPayment.providerPaymentId) {
    const { balancePaise } = await creditWallet({
      userId: claimed.customerId,
      orderId: claimed._id,
      amountPaise: refundDuePaise,
      reason: 'LOWER_FOOD_PRICE_WALLET_REFUND',
      emitEvent: true,
    });

    await Order.updateOne(
      { _id: claimed._id },
      { $set: { 'priceAdjustment.refundedOrCreditedPaise': refundDuePaise } },
    );

    await notify({
      userId: claimed.customerId.toString(),
      type: 'WALLET_CREDITED',
      orderId: claimed._id,
      title: 'Wallet refunded',
      body: `Rs ${formatRupees(refundDuePaise)} has been returned to your RouteBite wallet.`,
      sendEmail: true,
    });

    const updatedOrder = await Order.findById(claimed._id);
    return {
      alreadyProcessed: false,
      method,
      amountPaise: refundDuePaise,
      balancePaise,
      order: updatedOrder ?? claimed,
    };
  }

  try {
    const refundResult = await refundPartialWithRetry({
      order: claimed,
      amountPaise: refundDuePaise,
      reason: isSystemAuto
        ? 'Auto-refund after 48h lower-price choice window'
        : 'Customer chose bank/card refund for lower food price',
      backoffMs: retryBackoffMs,
    });

    await Order.updateOne(
      { _id: claimed._id },
      { $set: { 'priceAdjustment.refundedOrCreditedPaise': refundDuePaise } },
    );

    const updatedOrder = await Order.findById(claimed._id);
    return {
      alreadyProcessed: false,
      method,
      amountPaise: refundDuePaise,
      refund: refundResult,
      order: updatedOrder ?? claimed,
    };
  } catch (error) {
    const reason = error?.message || 'Razorpay partial refund failed after retries.';
    if (confirmedPayment) {
      await Payment.updateOne(
        { _id: confirmedPayment._id },
        {
          $set: {
            status: PAYMENT_STATUS.REFUND_FAILED,
            refundFailureReason: String(reason).slice(0, 500),
          },
        },
      );
    }

    await Order.updateOne(
      { _id: claimed._id },
      {
        $set: {
          status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
          'recovery.lastEvent': 'DIFFERENCE_REFUND_FAILED',
          'recovery.lastActor': 'SYSTEM',
          'recovery.reason': `Partial refund of Rs ${formatRupees(refundDuePaise)} failed after retries: ${reason}`,
          'recovery.occurredAt': new Date(),
        },
      },
    );

    await notify({
      userId: claimed.customerId.toString(),
      type: 'REFUND_FAILED',
      orderId: claimed._id,
      title: 'Refund delayed',
      body: `We are still working on your Rs ${formatRupees(refundDuePaise)} refund`,
      sendEmail: true,
    });

    emitToCustomer(claimed.customerId.toString(), 'order:admin-review-required', {
      orderId: claimed._id.toString(),
      status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
      reason: `We are still working on your Rs ${formatRupees(refundDuePaise)} refund`,
    });

    const updatedOrder = await Order.findById(claimed._id);
    return {
      alreadyProcessed: false,
      failed: true,
      method,
      amountPaise: refundDuePaise,
      error: reason,
      order: updatedOrder ?? claimed,
    };
  }
}

export async function expireDueDifferenceRefundChoices({ now = new Date() } = {}) {
  const dueOrders = await Order.find({
    status: ORDER_STATUS.COMPLETED,
    'priceAdjustment.refundDuePaise': { $gt: 0 },
    'priceAdjustment.refundChoice': DIFFERENCE_REFUND_METHODS.NONE,
    'priceAdjustment.refundChoiceExpiresAt': { $lte: now },
  }).lean();

  const results = [];
  for (const order of dueOrders) {
    try {
      const result = await applyDifferenceRefundChoice({
        orderId: order._id,
        method: DIFFERENCE_REFUND_METHODS.REFUND_TO_ORIGINAL,
        isSystemAuto: true,
        now,
      });
      results.push({ orderId: order._id.toString(), ok: true, result });
    } catch (error) {
      results.push({ orderId: order._id.toString(), ok: false, error: error?.message });
    }
  }

  return results;
}

export async function disputeCompletedOrderAmount({
  orderId,
  customerId,
  reason,
  now = new Date(),
}) {
  const order = await Order.findById(orderId);
  if (!order) {
    throw new AppError('Order not found.', { statusCode: 404, code: 'ORDER_NOT_FOUND' });
  }

  if (order.customerId.toString() !== customerId.toString()) {
    throw new AppError('Forbidden.', { statusCode: 403, code: 'FORBIDDEN' });
  }

  if (order.priceAdjustment?.disputedAt) {
    return { alreadyDisputed: true, order };
  }

  if (order.status !== ORDER_STATUS.COMPLETED) {
    throw new AppError('Only completed orders can be disputed.', {
      statusCode: 409,
      code: 'ORDER_NOT_COMPLETED',
    });
  }

  const completedAt = order.timeline?.completedAt ?? order.updatedAt ?? order.createdAt;
  const disputeDeadline = new Date(
    new Date(completedAt).getTime() + DIFFERENCE_DISPUTE_WINDOW_HOURS * 60 * 60 * 1000,
  );
  if (now > disputeDeadline) {
    throw new AppError('The 24-hour dispute window for this order has expired.', {
      statusCode: 409,
      code: 'DISPUTE_WINDOW_EXPIRED',
    });
  }

  const cleanReason = String(reason || 'Customer disputed the reported food amount').trim().slice(0, 400);

  const updated = await Order.findOneAndUpdate(
    {
      _id: order._id,
      status: ORDER_STATUS.COMPLETED,
    },
    {
      $set: {
        status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
        'priceAdjustment.disputedAt': now,
        'priceAdjustment.disputeReason': cleanReason,
        'recovery.lastEvent': 'CUSTOMER_PRICE_DISPUTE',
        'recovery.lastActor': 'CUSTOMER',
        'recovery.reason': cleanReason,
        'recovery.occurredAt': now,
      },
    },
    { returnDocument: 'after' },
  );

  await notify({
    userId: order.customerId.toString(),
    type: 'PRICE_DISPUTE_OPENED',
    orderId: order._id,
    title: 'Dispute submitted',
    body: 'Your amount dispute has been flagged for admin review.',
    sendEmail: false,
  });

  emitToCustomer(order.customerId.toString(), 'order:admin-review-required', {
    orderId: order._id.toString(),
    status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
    reason: cleanReason,
  });

  return { alreadyDisputed: false, order: updated ?? order };
}
