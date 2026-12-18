import mongoose from 'mongoose';
import { PRICE_ADJUSTMENT_STATUS } from '../constants/delivery.constants.js';
import { MATCHING_ATTEMPT_STATUS } from '../constants/matching.constants.js';
import { OFFER_STATUS } from '../constants/offer.constants.js';
import { ORDER_STATUS } from '../constants/order.constants.js';
import { PARTNER_AVAILABILITY_STATUS } from '../constants/partner.constants.js';
import { PAYOUT_STATUS } from '../constants/payout.constants.js';
import {
  CUSTOMER_CANCELLABLE_ORDER_STATUSES,
  FRIENDLY_REFUSAL_MESSAGES,
  PARTNER_POST_PURCHASE_FAILURE_STATUSES,
  PARTNER_REFUSAL_REASONS,
  PARTNER_REMATCHABLE_ORDER_STATUSES,
  POST_PURCHASE_ADMIN_SLA_MINUTES,
  POST_PURCHASE_ADMIN_SLA_MS,
  RECOVERY_ACTOR,
  RECOVERY_EVENT,
  REFUSAL_COOLDOWN_DURATION_MS,
  REFUSAL_COOLDOWN_THRESHOLD,
  REFUSAL_COOLDOWN_WINDOW_MS,
  REMATCH_DECISION_TIMEOUT_MS,
} from '../constants/recovery.constants.js';
import { MatchingAttempt } from '../models/matching-attempt.model.js';
import { Offer } from '../models/offer.model.js';
import { Order } from '../models/order.model.js';
import { Partner } from '../models/partner.model.js';
import { PartnerRefusal } from '../models/partner-refusal.model.js';
import { getSocketServer } from '../socket/index.js';
import { AppError } from '../utils/app-error.js';
import { isFoodPurchaseCommitted } from '../utils/order-rules.js';
import {
  closeConversationsForOrder,
  emitChatConversationsClosed,
} from './chat.service.js';
import { startOrDeferMatching } from './matching-orchestration.service.js';
import { notify } from './notification.service.js';
import { createOrHoldOrderPayout } from './payout.service.js';
import { refundOrderPayment, refundTopupPaymentsForOrder } from './refund.service.js';

function emitToCustomer(customerId, eventName, payload) {
  if (!customerId) return;
  getSocketServer()?.to(`user:${customerId}`).emit(eventName, payload);
}

function emitToPartnerUser(userId, eventName, payload) {
  if (!userId) return;
  getSocketServer()?.to(`user:${userId}`).emit(eventName, payload);
}

function normalizedReason(reason, fallback) {
  const value = typeof reason === 'string' ? reason.trim() : '';
  return value || fallback;
}

function resetPrePurchasePrice(order) {
  order.pricing.finalCustomerTotalPaise = null;
  order.priceAdjustment = {
    status: PRICE_ADJUSTMENT_STATUS.NONE,
    actualFoodCostPaise: null,
    differencePaise: null,
    receiptAssetId: null,
    reportedAt: null,
    approvalExpiresAt: null,
    resolvedAt: null,
  };
}

async function cancelPendingOffers(orderId, now, session) {
  await Offer.updateMany(
    { orderId, status: OFFER_STATUS.PENDING },
    { $set: { status: OFFER_STATUS.CANCELLED, respondedAt: now } },
    { session },
  );
}

export async function cancelCustomerOrder({ customerId, orderId, reason }, now = new Date()) {
  const session = await mongoose.startSession();
  let result = null;
  let partnerUserId = null;
  let closedConversations = [];

  try {
    await session.withTransaction(async () => {
      const order = await Order.findOne({ _id: orderId, customerId }).session(session);
      if (!order) {
        throw new AppError('Order not found.', { statusCode: 404, code: 'ORDER_NOT_FOUND' });
      }

      if (
        order.priceAdjustment?.approvedAt ||
        order.status === ORDER_STATUS.AWAITING_CUSTOMER_TOPUP
      ) {
        throw new AppError(
          'After you approve a price increase, this order can no longer be cancelled.',
          {
            statusCode: 409,
            code: 'CANCELLATION_AFTER_APPROVAL',
          },
        );
      }

      if (isFoodPurchaseCommitted(order)) {
        throw new AppError(
          'Your rider has already bought your food, so this order can no longer be cancelled. If something is wrong, contact support.',
          {
            statusCode: 409,
            code: 'CANCELLATION_AFTER_PURCHASE_REQUIRES_REVIEW',
          },
        );
      }

      if (!CUSTOMER_CANCELLABLE_ORDER_STATUSES.includes(order.status)) {
        throw new AppError('This order cannot be cancelled from its current state.', {
          statusCode: 409,
          code: 'ORDER_NOT_CANCELLABLE',
        });
      }

      const assignedPartnerId = order.assignedPartnerId;
      const cancelSet = {
        status: ORDER_STATUS.CANCELLED,
        'recovery.lastEvent': RECOVERY_EVENT.CUSTOMER_CANCELLED_BEFORE_PURCHASE,
        'recovery.lastActor': RECOVERY_ACTOR.CUSTOMER,
        'recovery.reason': normalizedReason(reason, 'Customer cancelled before food pickup.'),
        'recovery.occurredAt': now,
      };
      if (order.priceAdjustment?.status === PRICE_ADJUSTMENT_STATUS.PENDING_CUSTOMER_APPROVAL) {
        cancelSet['priceAdjustment.status'] = PRICE_ADJUSTMENT_STATUS.REJECTED;
        cancelSet['priceAdjustment.resolvedAt'] = now;
      }

      const cancelledOrder = await Order.findOneAndUpdate(
        {
          _id: order._id,
          customerId,
          status: { $in: CUSTOMER_CANCELLABLE_ORDER_STATUSES },
          'priceAdjustment.approvedAt': null,
          'priceAdjustment.paymentProofSubmittedAt': null,
          'priceAdjustment.foodPurchaseCommitted': { $ne: true },
        },
        { $set: cancelSet },
        { returnDocument: 'after', session, runValidators: true },
      );

      if (!cancelledOrder) {
        throw new AppError(
          'After you approve a price increase, this order can no longer be cancelled.',
          {
            statusCode: 409,
            code: 'CANCELLATION_AFTER_APPROVAL',
          },
        );
      }

      if (assignedPartnerId) {
        const partner = await Partner.findById(assignedPartnerId).session(session);
        partnerUserId = partner?.userId?.toString() ?? null;
        await Partner.updateOne(
          { _id: assignedPartnerId, activeOrderId: order._id },
          {
            $set: {
              activeOrderId: null,
              availabilityStatus: PARTNER_AVAILABILITY_STATUS.OFFLINE,
            },
          },
          { session },
        );
      }

      await cancelPendingOffers(order._id, now, session);
      await MatchingAttempt.deleteMany(
        {
          orderId: order._id,
          status: MATCHING_ATTEMPT_STATUS.WAITING_FOR_HORIZON,
        },
        { session },
      );

      result = cancelledOrder;
      closedConversations = await closeConversationsForOrder({
        orderId: order._id,
        reason: 'ORDER_CANCELLED',
        now,
        session,
      });
    });
  } finally {
    await session.endSession();
  }

  const payload = {
    orderId: result._id.toString(),
    status: result.status,
    recovery: {
      event: result.recovery.lastEvent,
      reason: result.recovery.reason,
      occurredAt: result.recovery.occurredAt,
    },
  };
  emitToCustomer(result.customerId.toString(), 'order:cancelled', payload);
  emitToPartnerUser(partnerUserId, 'order:cancelled', payload);
  emitChatConversationsClosed(closedConversations);

  await notify({
    userId: result.customerId.toString(),
    type: 'ORDER_CANCELLED',
    orderId: result._id,
    title: 'Order cancelled',
    body: result.recovery?.reason ?? 'Your order was cancelled before food pickup.',
  });

  await refundOrderPayment(
    result._id,
    result.recovery?.reason ?? 'Customer cancelled before food pickup.',
  );

  return result;
}

export async function reportPartnerCannotComplete(
  { partnerId, reasonCode = PARTNER_REFUSAL_REASONS.OTHER, reason },
  now = new Date(),
) {
  const session = await mongoose.startSession();
  let result = null;
  let partnerUserId = null;
  let shouldRematch = false;
  let closedConversations = [];
  const normalizedCode = Object.values(PARTNER_REFUSAL_REASONS).includes(reasonCode)
    ? reasonCode
    : PARTNER_REFUSAL_REASONS.OTHER;
  const friendlyReason = FRIENDLY_REFUSAL_MESSAGES[normalizedCode];
  const rawReason = normalizedReason(reason, friendlyReason);

  try {
    await session.withTransaction(async () => {
      const partner = await Partner.findById(partnerId).session(session);
      if (!partner?.activeOrderId) {
        throw new AppError('You do not have an active delivery.', {
          statusCode: 409,
          code: 'ACTIVE_ORDER_REQUIRED',
        });
      }
      partnerUserId = partner.userId.toString();

      const order = await Order.findOne({
        _id: partner.activeOrderId,
        assignedPartnerId: partner._id,
      }).session(session);
      if (!order) {
        throw new AppError('Active order reference is inconsistent.', {
          statusCode: 409,
          code: 'ACTIVE_ORDER_INCONSISTENT',
        });
      }

      const recoveryReason = friendlyReason;
      const previousOrderStatus = order.status;

      if (
        isFoodPurchaseCommitted(order) ||
        PARTNER_POST_PURCHASE_FAILURE_STATUSES.includes(order.status)
      ) {
        order.status = ORDER_STATUS.ADMIN_REVIEW_REQUIRED;
        order.recovery.lastEvent = RECOVERY_EVENT.PARTNER_FAILED_AFTER_PURCHASE;
        order.recovery.lastActor = RECOVERY_ACTOR.PARTNER;
        order.recovery.reason = recoveryReason;
        order.recovery.foodReimbursementOnHold = true;
        order.recovery.occurredAt = now;
        order.recovery.rematchDecisionExpiresAt = null;
        await order.save({ session });
        if (order.priceAdjustment?.paymentProofSubmittedAt || order.priceAdjustment?.amountPaidPaise > 0) {
          await createOrHoldOrderPayout({
            order,
            partnerId: partner._id,
            status: PAYOUT_STATUS.ON_HOLD,
            deliveryEarningPaise: 0,
            reason: 'Partner failed after paying the shop; food reimbursement on hold.',
            session,
            now,
          });
        }
      } else if (PARTNER_REMATCHABLE_ORDER_STATUSES.includes(order.status)) {
        shouldRematch = true;
        const excluded = new Set(
          (order.recovery?.excludedPartnerIds ?? []).map((id) => id.toString()),
        );
        excluded.add(partner._id.toString());

        order.status = ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION;
        order.assignedPartnerId = null;
        order.assignedTripId = null;
        order.pickupStartedAt = null;
        resetPrePurchasePrice(order);
        order.recovery.lastEvent = RECOVERY_EVENT.PARTNER_CANCELLED_BEFORE_PURCHASE;
        order.recovery.lastActor = RECOVERY_ACTOR.PARTNER;
        order.recovery.reason = recoveryReason;
        order.recovery.occurredAt = now;
        order.recovery.rematchCount = (order.recovery.rematchCount ?? 0) + 1;
        order.recovery.rematchDecisionExpiresAt = new Date(
          now.getTime() + REMATCH_DECISION_TIMEOUT_MS,
        );
        order.recovery.excludedPartnerIds = [...excluded];
        await order.save({ session });
      } else {
        throw new AppError('This delivery cannot enter partner recovery from its current state.', {
          statusCode: 409,
          code: 'PARTNER_RECOVERY_NOT_ALLOWED',
        });
      }

      await PartnerRefusal.create(
        [
          {
            partnerId: partner._id,
            orderId: order._id,
            reasonCode: normalizedCode,
            rawReason,
            orderStatusAtRefusal: previousOrderStatus,
            createdAt: now,
          },
        ],
        { session },
      );

      const windowStart = new Date(now.getTime() - REFUSAL_COOLDOWN_WINDOW_MS);
      const recentRefusalCount = await PartnerRefusal.countDocuments({
        partnerId: partner._id,
        createdAt: { $gte: windowStart },
      }).session(session);

      const partnerSet = {
        activeOrderId: null,
        availabilityStatus: PARTNER_AVAILABILITY_STATUS.OFFLINE,
      };
      if (recentRefusalCount >= REFUSAL_COOLDOWN_THRESHOLD) {
        partnerSet.refusalCooldownUntil = new Date(
          now.getTime() + REFUSAL_COOLDOWN_DURATION_MS,
        );
      }

      await Partner.updateOne(
        { _id: partner._id, activeOrderId: order._id },
        {
          $set: partnerSet,
          $inc: { cancelledOrderCount: 1, refusalCount: 1 },
        },
        { session },
      );
      await cancelPendingOffers(order._id, now, session);
      closedConversations = await closeConversationsForOrder({
        orderId: order._id,
        reason: shouldRematch ? 'PARTNER_REMATCHED' : 'ADMIN_REVIEW_REQUIRED',
        now,
        session,
      });
      result = order;
    });
  } finally {
    await session.endSession();
  }

  const initialPayload = {
    orderId: result._id.toString(),
    status: result.status,
    recovery: {
      event: result.recovery.lastEvent,
      reason: result.recovery.reason,
      occurredAt: result.recovery.occurredAt,
      rematchCount: result.recovery.rematchCount ?? 0,
      rematchDecisionExpiresAt: result.recovery.rematchDecisionExpiresAt ?? null,
    },
  };
  emitToCustomer(
    result.customerId.toString(),
    shouldRematch ? 'order:partner-refused' : 'order:admin-review-required',
    initialPayload,
  );
  emitToPartnerUser(partnerUserId, 'order:released', initialPayload);
  emitChatConversationsClosed(closedConversations);

  if (shouldRematch) {
    await refundTopupPaymentsForOrder(
      result._id,
      'Partner could not complete delivery; refunding price-increase top-up.',
    );
    await notify({
      userId: result.customerId.toString(),
      type: 'PARTNER_REFUSED_REMATCH_DECISION',
      orderId: result._id,
      title: 'Rider could not deliver your order',
      body: 'Your rider could not deliver this order. Your payment is safe. Do you want us to find another rider?',
    });
  } else {
    const slaDeadlineAt = new Date(
      (result.recovery.occurredAt?.getTime?.() ?? now.getTime()) +
        POST_PURCHASE_ADMIN_SLA_MS,
    );
    emitToCustomer(result.customerId.toString(), 'order:admin-review-required', {
      ...initialPayload,
      slaMinutes: POST_PURCHASE_ADMIN_SLA_MINUTES,
      slaDeadlineAt,
    });
    await notify({
      userId: result.customerId.toString(),
      type: 'ADMIN_REVIEW_REQUIRED',
      orderId: result._id,
      title: 'Delivery issue after pickup — operations reviewing',
      body: `Your rider reported an issue after picking up your order (${result.recovery.reason}). Our operations team will respond within ${POST_PURCHASE_ADMIN_SLA_MINUTES} minutes.`,
    });
  }

  return { order: result, rematching: shouldRematch, matching: null };
}

export async function resolveCustomerRematchDecision(
  { customerId, orderId, decision },
  now = new Date(),
) {
  const existing = await Order.findOne({ _id: orderId, customerId });
  if (!existing) {
    throw new AppError('Order not found.', { statusCode: 404, code: 'ORDER_NOT_FOUND' });
  }

  if (
    decision === 'REMATCH' &&
    existing.status === ORDER_STATUS.MATCHING &&
    existing.recovery?.lastEvent === RECOVERY_EVENT.CUSTOMER_REMATCH_REQUESTED
  ) {
    return { order: existing, matching: null, idempotent: true };
  }

  if (decision === 'CANCEL' && existing.status === ORDER_STATUS.CANCELLED) {
    return { order: existing, matching: null, idempotent: true };
  }

  if (existing.status !== ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION) {
    throw new AppError('This order is not waiting for a rematch decision.', {
      statusCode: 409,
      code: 'REMATCH_DECISION_NOT_PENDING',
    });
  }

  if (
    existing.recovery?.rematchDecisionExpiresAt &&
    existing.recovery.rematchDecisionExpiresAt.getTime() <= now.getTime()
  ) {
    throw new AppError('The rematch decision window has expired.', {
      statusCode: 409,
      code: 'REMATCH_DECISION_EXPIRED',
    });
  }

  if (decision === 'REMATCH') {
    const moved = await Order.findOneAndUpdate(
      {
        _id: existing._id,
        customerId,
        status: ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION,
      },
      {
        $set: {
          status: ORDER_STATUS.MATCHING,
          'recovery.lastEvent': RECOVERY_EVENT.CUSTOMER_REMATCH_REQUESTED,
          'recovery.lastActor': RECOVERY_ACTOR.CUSTOMER,
          'recovery.occurredAt': now,
          'recovery.rematchDecisionExpiresAt': null,
        },
      },
      { returnDocument: 'after' },
    );

    if (!moved) {
      throw new AppError('Rematch decision conflicted with another update.', {
        statusCode: 409,
        code: 'REMATCH_DECISION_CONFLICT',
      });
    }

    const payload = {
      orderId: moved._id.toString(),
      status: moved.status,
      recovery: {
        event: moved.recovery.lastEvent,
        reason: moved.recovery.reason,
        occurredAt: moved.recovery.occurredAt,
        rematchCount: moved.recovery.rematchCount ?? 0,
      },
    };
    emitToCustomer(moved.customerId.toString(), 'order:rematching', payload);
    await notify({
      userId: moved.customerId.toString(),
      type: 'ORDER_REMATCHING',
      orderId: moved._id,
      title: 'Finding another rider',
      body: 'We are finding another rider for your order. The new rider will confirm the food price again.',
    });

    const matching = await startOrDeferMatching(moved._id, now);
    return { order: moved, matching, idempotent: false };
  }

  const cancelled = await Order.findOneAndUpdate(
    {
      _id: existing._id,
      customerId,
      status: ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION,
    },
    {
      $set: {
        status: ORDER_STATUS.CANCELLED,
        'recovery.lastEvent': RECOVERY_EVENT.CUSTOMER_CANCELLED_BEFORE_PURCHASE,
        'recovery.lastActor': RECOVERY_ACTOR.CUSTOMER,
        'recovery.reason': 'Customer chose to cancel and refund after partner refusal.',
        'recovery.occurredAt': now,
        'recovery.rematchDecisionExpiresAt': null,
      },
    },
    { returnDocument: 'after' },
  );

  if (!cancelled) {
    throw new AppError('Rematch decision conflicted with another update.', {
      statusCode: 409,
      code: 'REMATCH_DECISION_CONFLICT',
    });
  }

  emitToCustomer(cancelled.customerId.toString(), 'order:cancelled', {
    orderId: cancelled._id.toString(),
    status: cancelled.status,
    recovery: {
      event: cancelled.recovery.lastEvent,
      reason: cancelled.recovery.reason,
      occurredAt: cancelled.recovery.occurredAt,
    },
  });

  await notify({
    userId: cancelled.customerId.toString(),
    type: 'ORDER_CANCELLED',
    orderId: cancelled._id,
    title: 'Order cancelled',
    body: 'Your order was cancelled after rider refusal and your refund has been initiated.',
  });

  await refundOrderPayment(
    cancelled._id,
    'Customer cancelled after partner refusal.',
  );

  return { order: cancelled, matching: null, idempotent: false };
}

export async function expireDueRematchDecisions(now = new Date()) {
  const dueOrders = await Order.find({
    status: ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION,
    'recovery.rematchDecisionExpiresAt': { $lte: now },
  })
    .limit(20)
    .select('_id customerId');

  let expiredCount = 0;

  for (const item of dueOrders) {
    const moved = await Order.findOneAndUpdate(
      {
        _id: item._id,
        status: ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION,
        'recovery.rematchDecisionExpiresAt': { $lte: now },
      },
      {
        $set: {
          status: ORDER_STATUS.CANCELLED,
          'recovery.lastEvent': RECOVERY_EVENT.REMATCH_EXPIRED,
          'recovery.lastActor': RECOVERY_ACTOR.SYSTEM,
          'recovery.reason': 'Rematch decision timed out; order cancelled and refunded.',
          'recovery.occurredAt': now,
          'recovery.rematchDecisionExpiresAt': null,
        },
      },
      { returnDocument: 'after' },
    );

    if (!moved) continue;
    expiredCount += 1;

    const payload = {
      orderId: moved._id.toString(),
      status: moved.status,
      recovery: {
        event: moved.recovery.lastEvent,
        reason: moved.recovery.reason,
        occurredAt: moved.recovery.occurredAt,
      },
    };
    emitToCustomer(moved.customerId.toString(), 'order:rematch-expired', payload);
    emitToCustomer(moved.customerId.toString(), 'order:cancelled', payload);

    await notify({
      userId: moved.customerId.toString(),
      type: 'ORDER_REMATCH_EXPIRED',
      orderId: moved._id,
      title: 'Rematch decision timed out',
      body: 'Your rematch decision window expired, so the order was cancelled and refunded.',
    });

    await refundOrderPayment(moved._id, 'Rematch decision timed out.');
  }

  return expiredCount;
}


export async function requestCustomerSupportReview(
  { customerId, orderId, reason },
  now = new Date(),
) {
  const order = await Order.findOne({ _id: orderId, customerId });
  if (!order) {
    throw new AppError('Order not found.', { statusCode: 404, code: 'ORDER_NOT_FOUND' });
  }

  const cleanReason = normalizedReason(
    reason,
    'Customer requested support review after food purchase.',
  );

  order.status = ORDER_STATUS.ADMIN_REVIEW_REQUIRED;
  order.recovery.lastEvent = RECOVERY_EVENT.PARTNER_FAILED_AFTER_PURCHASE;
  order.recovery.lastActor = RECOVERY_ACTOR.CUSTOMER;
  order.recovery.reason = cleanReason;
  order.recovery.occurredAt = now;
  await order.save();

  emitToCustomer(customerId.toString(), 'order:admin-review-required', {
    orderId: order._id.toString(),
    status: order.status,
    reason: cleanReason,
  });

  await notify({
    userId: customerId.toString(),
    type: 'SUPPORT_REVIEW_REQUESTED',
    orderId: order._id,
    title: 'Support review requested',
    body: 'Your request has been escalated to RouteBite support for review.',
  });

  return order;
}
