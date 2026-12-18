import { ORDER_STATUS } from '../constants/order.constants.js';
import {
  PAYMENT_KIND,
  PAYMENT_PROVIDER,
  PAYMENT_STATUS,
} from '../constants/payment.constants.js';
import { Order } from '../models/order.model.js';
import { Payment } from '../models/payment.model.js';
import { User } from '../models/user.model.js';
import { AppError } from '../utils/app-error.js';
import { sendOrderRefundEmail } from './email.service.js';
import { notify } from './notification.service.js';
import { createRazorpayRefund, fetchRazorpayRefund } from './razorpay.service.js';
import { emitToCustomer } from './realtime.service.js';
import { creditWallet } from './wallet.service.js';

const REFUNDABLE_ORDER_STATUSES = new Set([
  ORDER_STATUS.CANCELLED,
  ORDER_STATUS.MATCHING_FAILED,
]);

async function sendRefundCustomerNotification({ order, payment }) {
  const amountPaise = payment.refundedAmountPaise ?? payment.amountPaise;
  emitToCustomer(order.customerId.toString(), 'payment:refunded', {
    orderId: order._id.toString(),
    paymentId: payment._id.toString(),
    providerRefundId: payment.providerRefundId ?? null,
    amountPaise,
    refundedAt: payment.refundedAt ?? new Date(),
  });

  await notify({
    userId: order.customerId.toString(),
    type: 'REFUND_PROCESSED',
    orderId: order._id,
    title: 'Refund processed',
    body: `Your payment of Rs ${(Number(amountPaise ?? 0) / 100).toFixed(2)} has been refunded; it can take 5 to 7 working days to show in your account.`,
    sendEmail: false,
  });

  try {
    const customer = await User.findById(order.customerId).select('email').lean();
    if (customer?.email) {
      await sendOrderRefundEmail({
        email: customer.email,
        orderId: order._id.toString(),
        amountPaise: payment.refundedAmountPaise ?? payment.amountPaise,
      });
    }
  } catch (error) {
    console.warn('Refund email notification failed:', error?.message);
  }
}

export async function refundSingleConfirmedPayment({
  order,
  paymentFilter = {},
  reason = 'Order cancelled',
  now = new Date(),
}) {
  const claimedPayment = await Payment.findOneAndUpdate(
    {
      orderId: order._id,
      status: PAYMENT_STATUS.CONFIRMED,
      providerPaymentId: { $type: 'string' },
      ...paymentFilter,
    },
    {
      $set: {
        status: PAYMENT_STATUS.REFUND_PENDING,
        refundRequestedAt: now,
        refundFailureReason: null,
      },
    },
    { returnDocument: 'after' },
  );

  if (!claimedPayment) {
    const existing = await Payment.findOne({
      orderId: order._id,
      status: {
        $in: [
          PAYMENT_STATUS.REFUND_PENDING,
          PAYMENT_STATUS.REFUNDED,
          PAYMENT_STATUS.REFUND_FAILED,
        ],
      },
      ...paymentFilter,
    }).sort({ createdAt: -1 });

    return {
      refunded: false,
      alreadyProcessed: Boolean(existing),
      payment: existing ?? null,
    };
  }

  emitToCustomer(order.customerId.toString(), 'payment:refund-initiated', {
    orderId: order._id.toString(),
    paymentId: claimedPayment._id.toString(),
    amountPaise: claimedPayment.amountPaise,
    reason,
  });

  await notify({
    userId: order.customerId.toString(),
    type: 'REFUND_INITIATED',
    orderId: order._id,
    title: 'Refund initiated',
    body: `A refund of Rs ${(Number(claimedPayment.amountPaise ?? 0) / 100).toFixed(2)} has been initiated for your order.`,
    sendEmail: false,
  });

  try {
    const refund = await createRazorpayRefund({
      providerPaymentId: claimedPayment.providerPaymentId,
      amountPaise: claimedPayment.amountPaise,
      orderId: order._id.toString(),
      reason,
    });

    const isProcessed = refund.status === 'processed' || !refund.status;
    const completedAt = new Date();
    const updatedPayment = await Payment.findOneAndUpdate(
      { _id: claimedPayment._id, status: PAYMENT_STATUS.REFUND_PENDING },
      {
        $set: {
          status: isProcessed
            ? PAYMENT_STATUS.REFUNDED
            : PAYMENT_STATUS.REFUND_PENDING,
          providerRefundId: refund.id,
          refundedAmountPaise: refund.amountPaise ?? claimedPayment.amountPaise,
          refundedAt: isProcessed ? completedAt : null,
          refundFailureReason: null,
        },
      },
      { returnDocument: 'after' },
    );

    const finalPayment = updatedPayment ?? claimedPayment;
    if (finalPayment.status === PAYMENT_STATUS.REFUNDED) {
      await sendRefundCustomerNotification({ order, payment: finalPayment });
    }

    return {
      refunded: finalPayment.status === PAYMENT_STATUS.REFUNDED,
      pending: finalPayment.status === PAYMENT_STATUS.REFUND_PENDING,
      alreadyProcessed: false,
      payment: finalPayment,
    };
  } catch (error) {
    const failureMessage = error?.message || 'Razorpay refund failed.';
    const failedPayment = await Payment.findOneAndUpdate(
      { _id: claimedPayment._id, status: PAYMENT_STATUS.REFUND_PENDING },
      {
        $set: {
          status: PAYMENT_STATUS.REFUND_FAILED,
          refundFailureReason: String(failureMessage).slice(0, 500),
        },
      },
      { returnDocument: 'after' },
    );

    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
          'recovery.lastEvent': 'REFUND_FAILED',
          'recovery.lastActor': 'SYSTEM',
          'recovery.reason': `Automatic refund failed and requires admin attention: ${failureMessage}`,
          'recovery.occurredAt': new Date(),
        },
      },
    );

    emitToCustomer(order.customerId.toString(), 'order:admin-review-required', {
      orderId: order._id.toString(),
      status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
      reason: 'Refund could not be completed automatically and is under admin review.',
    });

    return {
      refunded: false,
      failed: true,
      error: failureMessage,
      payment: failedPayment ?? claimedPayment,
    };
  }
}

export async function refundOrderPayment(orderId, reason = 'Order cancelled') {
  const order = await Order.findById(orderId);
  if (!order) {
    return { refunded: false, skipped: true, reason: 'ORDER_NOT_FOUND' };
  }

  const allowAdminReview = Boolean(
    typeof reason === 'object' && reason?.allowAdminReview,
  );
  const normalizedReason =
    typeof reason === 'string'
      ? reason
      : (reason?.reason ?? 'Order cancelled');

  if (
    !REFUNDABLE_ORDER_STATUSES.has(order.status) &&
    !(allowAdminReview && order.status === ORDER_STATUS.ADMIN_REVIEW_REQUIRED)
  ) {
    return { refunded: false, skipped: true, reason: 'ORDER_NOT_REFUNDABLE' };
  }

  const confirmedPayments = await Payment.find({
    orderId: order._id,
    status: PAYMENT_STATUS.CONFIRMED,
  }).sort({ createdAt: 1 });

  if (!confirmedPayments.length) {
    const existing = await Payment.findOne({
      orderId: order._id,
      status: {
        $in: [
          PAYMENT_STATUS.REFUND_PENDING,
          PAYMENT_STATUS.REFUNDED,
          PAYMENT_STATUS.REFUND_FAILED,
        ],
      },
    }).sort({ createdAt: -1 });

    return {
      refunded: false,
      alreadyProcessed: Boolean(existing),
      skipped: !existing,
      payment: existing ?? null,
    };
  }

  const results = [];
  for (const payment of confirmedPayments) {
    if (Number(payment.walletAppliedPaise ?? 0) > 0) {
      await creditWallet({
        userId: order.customerId,
        orderId: order._id,
        amountPaise: payment.walletAppliedPaise,
        reason: `ORDER_CANCEL_WALLET_REFUND_${payment._id.toString()}`,
        emitEvent: true,
      });
    }

    if (payment.provider === PAYMENT_PROVIDER.WALLET && !payment.providerPaymentId) {
      const updatedWalletPayment = await Payment.findOneAndUpdate(
        { _id: payment._id, status: PAYMENT_STATUS.CONFIRMED },
        {
          $set: {
            status: PAYMENT_STATUS.REFUNDED,
            refundedAmountPaise: payment.walletAppliedPaise ?? 0,
            refundRequestedAt: new Date(),
            refundedAt: new Date(),
          },
        },
        { returnDocument: 'after' },
      );
      results.push({
        refunded: true,
        alreadyProcessed: false,
        payment: updatedWalletPayment ?? payment,
      });
      continue;
    }

    if (payment.providerPaymentId) {
      results.push(
        await refundSingleConfirmedPayment({
          order,
          paymentFilter: { _id: payment._id },
          reason: normalizedReason,
        }),
      );
    }
  }

  return {
    refunded: results.some((item) => item.refunded),
    failed: results.some((item) => item.failed),
    alreadyProcessed: results.every((item) => item.alreadyProcessed),
    results,
    payment: results[0]?.payment ?? null,
  };
}

export async function refundTopupPaymentsForOrder(
  orderId,
  reason = 'Partner could not complete delivery; refunding price-increase top-up.',
) {
  const order = await Order.findById(orderId);
  if (!order) {
    return { refunded: false, skipped: true, reason: 'ORDER_NOT_FOUND' };
  }

  const confirmedTopups = await Payment.find({
    orderId: order._id,
    kind: PAYMENT_KIND.TOPUP,
    status: PAYMENT_STATUS.CONFIRMED,
    providerPaymentId: { $type: 'string' },
  }).sort({ createdAt: 1 });

  if (!confirmedTopups.length) {
    return { refunded: false, skipped: true, results: [] };
  }

  const results = [];
  for (const payment of confirmedTopups) {
    results.push(
      await refundSingleConfirmedPayment({
        order,
        paymentFilter: { _id: payment._id, kind: PAYMENT_KIND.TOPUP },
        reason,
      }),
    );
  }

  return {
    refunded: results.some((item) => item.refunded),
    failed: results.some((item) => item.failed),
    results,
  };
}

export async function refundPartialOrderPayment({
  orderId,
  amountPaise,
  reason = 'Admin partial refund',
}) {
  const order = await Order.findById(orderId);
  if (!order) {
    throw new AppError('Order not found.', { statusCode: 404, code: 'ORDER_NOT_FOUND' });
  }

  const confirmedPayment = await Payment.findOne({
    orderId: order._id,
    status: PAYMENT_STATUS.CONFIRMED,
    providerPaymentId: { $type: 'string' },
  }).sort({ createdAt: 1 });

  if (!confirmedPayment) {
    throw new AppError('No confirmed payment found to refund.', {
      statusCode: 409,
      code: 'PAYMENT_NOT_REFUNDABLE',
    });
  }

  const refundAmount = Number(amountPaise);
  const alreadyRefunded = Number(confirmedPayment.refundedAmountPaise ?? 0);
  if (
    !Number.isSafeInteger(refundAmount) ||
    refundAmount <= 0 ||
    alreadyRefunded + refundAmount > confirmedPayment.amountPaise
  ) {
    throw new AppError('Invalid partial refund amount.', {
      statusCode: 400,
      code: 'INVALID_REFUND_AMOUNT',
    });
  }

  const refund = await createRazorpayRefund({
    providerPaymentId: confirmedPayment.providerPaymentId,
    amountPaise: refundAmount,
    orderId: order._id.toString(),
    reason,
  });

  const totalRefundedPaise = alreadyRefunded + Number(refund.amountPaise ?? refundAmount);
  const updated = await Payment.findOneAndUpdate(
    { _id: confirmedPayment._id },
    {
      $set: {
        status: PAYMENT_STATUS.REFUNDED,
        providerRefundId: refund.id,
        refundedAmountPaise: totalRefundedPaise,
        refundRequestedAt: new Date(),
        refundedAt: new Date(),
        refundFailureReason: null,
      },
    },
    { returnDocument: 'after' },
  );

  await sendRefundCustomerNotification({ order, payment: updated ?? confirmedPayment });
  return { refunded: true, payment: updated ?? confirmedPayment };
}

export async function syncSinglePendingRefund(payment) {
  if (
    !payment ||
    payment.status !== PAYMENT_STATUS.REFUND_PENDING ||
    !payment.providerRefundId
  ) {
    return payment;
  }

  try {
    const remote = await fetchRazorpayRefund(payment.providerRefundId);
    if (remote.status === 'processed') {
      const updated = await Payment.findOneAndUpdate(
        { _id: payment._id, status: PAYMENT_STATUS.REFUND_PENDING },
        {
          $set: {
            status: PAYMENT_STATUS.REFUNDED,
            refundedAmountPaise: remote.amountPaise || payment.amountPaise,
            refundedAt: new Date(),
            refundFailureReason: null,
          },
        },
        { returnDocument: 'after' },
      );

      if (updated) {
        const order = await Order.findById(updated.orderId);
        if (order) {
          await sendRefundCustomerNotification({ order, payment: updated });
        }
        return updated;
      }
    } else if (remote.status === 'failed') {
      const reason = remote.failureReason || 'Razorpay reported refund failure.';
      const failed = await Payment.findOneAndUpdate(
        { _id: payment._id, status: PAYMENT_STATUS.REFUND_PENDING },
        {
          $set: {
            status: PAYMENT_STATUS.REFUND_FAILED,
            refundFailureReason: String(reason).slice(0, 500),
          },
        },
        { returnDocument: 'after' },
      );
      return failed ?? payment;
    }
  } catch (error) {
    console.warn('Could not sync pending Razorpay refund:', error?.message);
  }

  return payment;
}

export async function syncPendingRefunds(limit = 20) {
  const pending = await Payment.find({
    status: PAYMENT_STATUS.REFUND_PENDING,
    providerRefundId: { $type: 'string' },
  })
    .sort({ refundRequestedAt: 1 })
    .limit(limit);

  let synced = 0;
  for (const payment of pending) {
    const result = await syncSinglePendingRefund(payment);
    if (result?.status !== PAYMENT_STATUS.REFUND_PENDING) {
      synced += 1;
    }
  }

  return synced;
}

export { sendRefundCustomerNotification };
