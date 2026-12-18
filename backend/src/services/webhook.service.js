import mongoose from 'mongoose';
import { ORDER_STATUS } from '../constants/order.constants.js';
import { PRICE_ADJUSTMENT_STATUS, TOPUP_STATUS } from '../constants/delivery.constants.js';
import { PAYMENT_KIND, PAYMENT_STATUS } from '../constants/payment.constants.js';
import { Order } from '../models/order.model.js';
import { Payment } from '../models/payment.model.js';
import { User } from '../models/user.model.js';
import {
  WEBHOOK_PROCESSING_STATUS,
  WebhookEvent,
} from '../models/webhook-event.model.js';
import { startOrDeferMatching } from './matching-orchestration.service.js';
import { failTopupAndRejectPrice } from './payment.service.js';
import { verifyRazorpayWebhookSignature } from './razorpay.service.js';
import { emitToCustomer, emitToPartner } from './realtime.service.js';
import { sendRefundCustomerNotification } from './refund.service.js';
import { AppError } from '../utils/app-error.js';

async function finishEvent(eventId, status, extra = {}) {
  await WebhookEvent.updateOne(
    { eventId },
    {
      $set: {
        processingStatus: status,
        processedAt: new Date(),
        ...extra,
      },
    },
  );
}

async function confirmCapturedPayment({ payment, providerPaymentId }) {
  const session = await mongoose.startSession();
  let orderId = payment.orderId;
  let isTopup = payment.kind === PAYMENT_KIND.TOPUP;
  let approvedPartnerId = null;
  let approvedCustomerId = null;
  let approvedActualFoodCostPaise = null;

  try {
    await session.withTransaction(async () => {
      const currentPayment = await Payment.findById(payment._id).session(session);
      if (!currentPayment) return;
      orderId = currentPayment.orderId;
      isTopup = currentPayment.kind === PAYMENT_KIND.TOPUP;

      if (currentPayment.status !== PAYMENT_STATUS.CONFIRMED) {
        await Payment.updateOne(
          { _id: currentPayment._id },
          {
            $set: {
              status: PAYMENT_STATUS.CONFIRMED,
              activeAttempt: false,
              providerPaymentId,
              confirmedAt: currentPayment.confirmedAt ?? new Date(),
              failureReason: null,
              failedAt: null,
            },
          },
          { session, runValidators: true },
        );
      }

      const order = await Order.findById(currentPayment.orderId).session(session);
      if (!order) return;

      if (isTopup) {
        const now = new Date();
        if (order.status === ORDER_STATUS.AWAITING_CUSTOMER_TOPUP) {
          const finalTotalPaise =
            Number(order.priceAdjustment?.amountPaidPaise ?? order.priceAdjustment?.actualFoodCostPaise ?? 0) +
            Number(order.pricing?.customerDeliveryChargePaise ?? 0) +
            Number(order.pricing?.platformFeePaise ?? 0);

          const moved = await Order.findOneAndUpdate(
            { _id: order._id, status: ORDER_STATUS.AWAITING_CUSTOMER_TOPUP },
            {
              $set: {
                status: ORDER_STATUS.PARTNER_TO_PICKUP,
                'priceAdjustment.topupStatus': TOPUP_STATUS.PAID,
                'priceAdjustment.resolvedAt': now,
                'priceAdjustment.finalChargedPaise': finalTotalPaise,
                'pricing.finalCustomerTotalPaise': finalTotalPaise,
              },
            },
            { returnDocument: 'after', session },
          );
          if (moved) {
            await User.updateOne(
              { _id: moved.customerId },
              { $set: { orderingBlockedReason: null } },
              { session },
            );
            approvedPartnerId = moved.assignedPartnerId?.toString() ?? null;
            approvedCustomerId = moved.customerId?.toString() ?? null;
            approvedActualFoodCostPaise = moved.priceAdjustment?.actualFoodCostPaise ?? null;
          }
        } else if (order.status === ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED) {
          const finalTotalPaise =
            Number(order.priceAdjustment?.actualFoodCostPaise ?? 0) +
            Number(order.pricing?.customerDeliveryChargePaise ?? 0) +
            Number(order.pricing?.platformFeePaise ?? 0);

          const moved = await Order.findOneAndUpdate(
            { _id: order._id, status: ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED },
            {
              $set: {
                status: ORDER_STATUS.PARTNER_TO_PICKUP,
                'priceAdjustment.status': PRICE_ADJUSTMENT_STATUS.APPROVED,
                'priceAdjustment.topupStatus': TOPUP_STATUS.PAID,
                'priceAdjustment.approvedAt': order.priceAdjustment?.approvedAt ?? now,
                'priceAdjustment.resolvedAt': now,
                'pricing.finalCustomerTotalPaise': finalTotalPaise,
              },
            },
            { returnDocument: 'after', session },
          );
          if (moved) {
            approvedPartnerId = moved.assignedPartnerId?.toString() ?? null;
            approvedCustomerId = moved.customerId?.toString() ?? null;
            approvedActualFoodCostPaise = moved.priceAdjustment?.actualFoodCostPaise ?? null;
          }
        }
        return;
      }

      if (order.status === ORDER_STATUS.AWAITING_PAYMENT) {
        await Order.updateOne(
          { _id: order._id, status: ORDER_STATUS.AWAITING_PAYMENT },
          { $set: { status: ORDER_STATUS.MATCHING } },
          { session },
        );
      }
    });
  } finally {
    await session.endSession();
  }

  if (isTopup) {
    if (approvedPartnerId) {
      emitToPartner(approvedPartnerId, 'price:approved', {
        orderId: orderId.toString(),
        status: ORDER_STATUS.PARTNER_TO_PICKUP,
        actualFoodCostPaise: approvedActualFoodCostPaise,
      });
      emitToPartner(approvedPartnerId, 'topup:paid', {
        orderId: orderId.toString(),
        status: ORDER_STATUS.PARTNER_TO_PICKUP,
        actualFoodCostPaise: approvedActualFoodCostPaise,
        message: 'Customer has paid. You can pick up the food and start delivery.',
      });
    }
    if (approvedCustomerId) {
      emitToCustomer(approvedCustomerId, 'price:resolved', {
        orderId: orderId.toString(),
        status: ORDER_STATUS.PARTNER_TO_PICKUP,
        priceAdjustmentStatus: PRICE_ADJUSTMENT_STATUS.APPROVED,
        actualFoodCostPaise: approvedActualFoodCostPaise,
      });
    }
    return;
  }

  const currentOrder = await Order.findById(orderId).select('status');
  if (currentOrder?.status === ORDER_STATUS.MATCHING) {
    try {
      await startOrDeferMatching(orderId);
    } catch (error) {
      console.error('Webhook-confirmed payment could not start matching', {
        orderId: orderId.toString(),
        message: error.message,
      });
    }
  }
}

export async function handleRazorpayWebhook({ rawBody, signature, eventId }) {
  if (!Buffer.isBuffer(rawBody)) {
    throw new AppError('Razorpay webhook requires a raw request body.', {
      statusCode: 400,
      code: 'RAZORPAY_WEBHOOK_RAW_BODY_REQUIRED',
    });
  }

  if (!eventId) {
    throw new AppError('Razorpay event ID header is required.', {
      statusCode: 400,
      code: 'RAZORPAY_EVENT_ID_REQUIRED',
    });
  }

  if (!verifyRazorpayWebhookSignature({ rawBody, signature })) {
    throw new AppError('Invalid Razorpay webhook signature.', {
      statusCode: 400,
      code: 'RAZORPAY_WEBHOOK_SIGNATURE_INVALID',
    });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new AppError('Razorpay webhook payload is not valid JSON.', {
      statusCode: 400,
      code: 'RAZORPAY_WEBHOOK_INVALID_JSON',
    });
  }

  try {
    await WebhookEvent.create({
      provider: 'RAZORPAY',
      eventId,
      eventType: payload.event ?? 'unknown',
    });
  } catch (error) {
    if (error?.code === 11000) {
      return { duplicate: true, processed: true };
    }
    throw error;
  }

  if (payload.event === 'refund.processed' || payload.event === 'refund.failed') {
    const refundEntity = payload.payload?.refund?.entity;
    const providerPaymentId = refundEntity?.payment_id;
    const providerRefundId = refundEntity?.id;

    if (!providerPaymentId || !providerRefundId) {
      await finishEvent(eventId, WEBHOOK_PROCESSING_STATUS.IGNORED);
      return { duplicate: false, processed: false, ignored: true };
    }

    await WebhookEvent.updateOne(
      { eventId },
      { $set: { providerPaymentId } },
    );

    const payment = await Payment.findOne({ providerPaymentId });
    if (!payment) {
      await finishEvent(eventId, WEBHOOK_PROCESSING_STATUS.IGNORED);
      return { duplicate: false, processed: false, ignored: true };
    }

    if (payload.event === 'refund.processed') {
      const updated = await Payment.findOneAndUpdate(
        {
          _id: payment._id,
          status: { $ne: PAYMENT_STATUS.REFUNDED },
        },
        {
          $set: {
            status: PAYMENT_STATUS.REFUNDED,
            providerRefundId,
            refundedAmountPaise: Number(refundEntity.amount ?? payment.amountPaise),
            refundedAt: payment.refundedAt ?? new Date(),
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
      }

      await finishEvent(eventId, WEBHOOK_PROCESSING_STATUS.PROCESSED);
      return { duplicate: false, processed: true };
    }

    const failureReason =
      refundEntity.error_description ??
      refundEntity.failure_reason ??
      'Razorpay reported refund failure.';

    await Payment.updateOne(
      {
        _id: payment._id,
        status: { $ne: PAYMENT_STATUS.REFUNDED },
      },
      {
        $set: {
          status: PAYMENT_STATUS.REFUND_FAILED,
          providerRefundId,
          refundFailureReason: String(failureReason).slice(0, 500),
        },
      },
    );

    const order = await Order.findById(payment.orderId);
    if (order) {
      await Order.updateOne(
        { _id: order._id },
        {
          $set: {
            status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
            'recovery.lastEvent': 'REFUND_FAILED',
            'recovery.lastActor': 'SYSTEM',
            'recovery.reason': `Automatic refund failed and requires admin attention: ${failureReason}`,
            'recovery.occurredAt': new Date(),
          },
        },
      );
      emitToCustomer(order.customerId.toString(), 'order:admin-review-required', {
        orderId: order._id.toString(),
        status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
        reason: 'Refund could not be completed automatically and is under admin review.',
      });
    }

    await finishEvent(eventId, WEBHOOK_PROCESSING_STATUS.PROCESSED);
    return { duplicate: false, processed: true };
  }

  const paymentEntity = payload.payload?.payment?.entity;
  if (!paymentEntity?.order_id || !paymentEntity?.id) {
    await finishEvent(eventId, WEBHOOK_PROCESSING_STATUS.IGNORED);
    return { duplicate: false, processed: false, ignored: true };
  }

  const providerOrderId = paymentEntity.order_id;
  const providerPaymentId = paymentEntity.id;

  await WebhookEvent.updateOne(
    { eventId },
    { $set: { providerOrderId, providerPaymentId } },
  );

  const payment = await Payment.findOne({ providerOrderId });
  if (!payment) {
    await finishEvent(eventId, WEBHOOK_PROCESSING_STATUS.IGNORED);
    return { duplicate: false, processed: false, ignored: true };
  }

  if (Number(paymentEntity.amount) !== payment.amountPaise) {
    await finishEvent(eventId, WEBHOOK_PROCESSING_STATUS.FAILED, {
      errorMessage: 'Provider amount did not match RouteBite payment amount.',
    });
    return { duplicate: false, processed: false, amountMismatch: true };
  }

  if (payload.event === 'payment.captured') {
    await confirmCapturedPayment({ payment, providerPaymentId });
    await finishEvent(eventId, WEBHOOK_PROCESSING_STATUS.PROCESSED);
    return { duplicate: false, processed: true };
  }

  if (payload.event === 'payment.failed') {
    if (payment.status !== PAYMENT_STATUS.CONFIRMED) {
      if (payment.kind === PAYMENT_KIND.TOPUP) {
        await failTopupAndRejectPrice({
          customerId: payment.customerId,
          orderId: payment.orderId,
          providerOrderId: payment.providerOrderId,
          reason: paymentEntity.error_description ?? 'Razorpay reported top-up payment failure.',
        });
      } else {
        await Payment.updateOne(
          { _id: payment._id, status: { $ne: PAYMENT_STATUS.CONFIRMED } },
          {
            $set: {
              status: PAYMENT_STATUS.FAILED,
              activeAttempt: false,
              providerPaymentId,
              failedAt: new Date(),
              failureReason: paymentEntity.error_description ?? 'Razorpay reported payment failure.',
            },
          },
        );
      }
    }

    await finishEvent(eventId, WEBHOOK_PROCESSING_STATUS.PROCESSED);
    return { duplicate: false, processed: true };
  }

  await finishEvent(eventId, WEBHOOK_PROCESSING_STATUS.IGNORED);
  return { duplicate: false, processed: false, ignored: true };
}


export async function handlePayoutWebhook({
  providerPayoutId,
  event,
  utr = null,
  failureReason = null,
  now = new Date(),
}) {
  if (!providerPayoutId) return { ignored: true };
  const { PartnerPayout } = await import('../models/partner-payout.model.js');
  const { PAYOUT_STATUS } = await import('../constants/payout.constants.js');

  const payout = await PartnerPayout.findOne({ providerPayoutId });
  if (!payout) return { ignored: true };

  if (event === 'payout.processed') {
    if (payout.status === PAYOUT_STATUS.PAID) return { alreadyProcessed: true, payout };
    const updated = await PartnerPayout.findOneAndUpdate(
      { _id: payout._id, status: { $in: [PAYOUT_STATUS.PROCESSING, PAYOUT_STATUS.PENDING] } },
      {
        $set: {
          status: PAYOUT_STATUS.PAID,
          utr: utr ?? payout.utr,
          paidAt: now,
          failureReason: null,
        },
        $push: {
          auditLog: {
            action: 'WEBHOOK_PAYOUT_PROCESSED',
            actor: 'WEBHOOK',
            reason: utr ? `UTR ${utr}` : null,
            at: now,
          },
        },
      },
      { returnDocument: 'after' },
    );
    return { processed: true, payout: updated ?? payout };
  }

  if (event === 'payout.failed') {
    if (payout.status === PAYOUT_STATUS.FAILED) return { alreadyProcessed: true, payout };
    const updated = await PartnerPayout.findOneAndUpdate(
      { _id: payout._id, status: { $in: [PAYOUT_STATUS.PROCESSING, PAYOUT_STATUS.PENDING] } },
      {
        $set: {
          status: PAYOUT_STATUS.FAILED,
          failureReason: String(failureReason || 'Payout failed at provider.').slice(0, 500),
        },
        $push: {
          auditLog: {
            action: 'WEBHOOK_PAYOUT_FAILED',
            actor: 'WEBHOOK',
            reason: failureReason ?? null,
            at: now,
          },
        },
      },
      { returnDocument: 'after' },
    );
    return { failed: true, payout: updated ?? payout };
  }

  return { ignored: true };
}
