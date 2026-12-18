import mongoose from 'mongoose';
import {
  TOPUP_PAYMENT_WINDOW_MINUTES,
  TOPUP_STATUS,
} from '../constants/delivery.constants.js';
import { ORDER_STATUS } from '../constants/order.constants.js';
import { PAYOUT_STATUS } from '../constants/payout.constants.js';
import { RECOVERY_ACTOR, RECOVERY_EVENT } from '../constants/recovery.constants.js';
import { Order } from '../models/order.model.js';
import { Partner } from '../models/partner.model.js';
import { User } from '../models/user.model.js';
import { notify } from './notification.service.js';
import { createOrHoldOrderPayout } from './payout.service.js';
import { emitToCustomer, emitToPartner } from './realtime.service.js';

export async function sendDueTopupReminders(now = new Date(), limit = 50) {
  const candidates = await Order.find({
    status: ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
    'priceAdjustment.topupStatus': TOPUP_STATUS.PENDING,
    'priceAdjustment.topupPausedAt': null,
    'priceAdjustment.topupDueAt': { $gt: now },
  })
    .sort({ 'priceAdjustment.topupDueAt': 1 })
    .limit(limit);

  const totalWindowMs = TOPUP_PAYMENT_WINDOW_MINUTES * 60 * 1000;
  const halfwayThresholdMs = totalWindowMs / 2;
  const finalThresholdMs = 2 * 60 * 1000;
  let sent = 0;

  for (const order of candidates) {
    const dueAt = order.priceAdjustment?.topupDueAt;
    if (!dueAt) continue;
    const remainingMs = dueAt.getTime() - now.getTime();
    const duePaise = Number(order.priceAdjustment?.differenceToPayPaise ?? 0);

    if (remainingMs <= finalThresholdMs && !order.priceAdjustment?.topupFinalReminderSentAt) {
      const updated = await Order.findOneAndUpdate(
        {
          _id: order._id,
          status: ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
          'priceAdjustment.topupFinalReminderSentAt': null,
        },
        {
          $set: {
            'priceAdjustment.topupFinalReminderSentAt': now,
            'priceAdjustment.topupReminderSentAt': now,
          },
        },
        { returnDocument: 'after' },
      );
      if (updated) {
        sent += 1;
        const body = `Only 2 minutes left to pay Rs ${(duePaise / 100).toFixed(2)} for your order top-up before it escalates to admin review.`;
        emitToCustomer(updated.customerId.toString(), 'topup:reminder', {
          orderId: updated._id.toString(),
          kind: 'FINAL',
          differenceToPayPaise: duePaise,
          topupDueAt: dueAt,
          message: body,
        });
        await notify({
          userId: updated.customerId.toString(),
          type: 'TOPUP_REMINDER',
          orderId: updated._id,
          title: 'Final reminder: top-up payment due',
          body,
          sendEmail: true,
        });
      }
      continue;
    }

    if (remainingMs <= halfwayThresholdMs && !order.priceAdjustment?.topupHalfwayReminderSentAt) {
      const updated = await Order.findOneAndUpdate(
        {
          _id: order._id,
          status: ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
          'priceAdjustment.topupHalfwayReminderSentAt': null,
        },
        {
          $set: {
            'priceAdjustment.topupHalfwayReminderSentAt': now,
            'priceAdjustment.topupReminderSentAt': now,
          },
        },
        { returnDocument: 'after' },
      );
      if (updated) {
        sent += 1;
        const minutesLeft = Math.max(1, Math.ceil(remainingMs / 60000));
        const body = `Reminder: please pay Rs ${(duePaise / 100).toFixed(2)} for your order top-up (${minutesLeft} minutes remaining).`;
        emitToCustomer(updated.customerId.toString(), 'topup:reminder', {
          orderId: updated._id.toString(),
          kind: 'HALFWAY',
          differenceToPayPaise: duePaise,
          topupDueAt: dueAt,
          message: body,
        });
        await notify({
          userId: updated.customerId.toString(),
          type: 'TOPUP_REMINDER',
          orderId: updated._id,
          title: 'Top-up payment reminder',
          body,
          sendEmail: true,
        });
      }
    }
  }

  return { sent };
}

export async function expireDueTopupWindows(now = new Date(), limit = 50) {
  const due = await Order.find({
    status: ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
    'priceAdjustment.topupStatus': TOPUP_STATUS.PENDING,
    'priceAdjustment.topupPausedAt': null,
    'priceAdjustment.topupDueAt': { $lte: now },
  })
    .sort({ 'priceAdjustment.topupDueAt': 1 })
    .limit(limit);

  let expired = 0;

  for (const candidate of due) {
    const session = await mongoose.startSession();
    let movedOrder = null;
    let partnerUserId = null;

    try {
      await session.withTransaction(async () => {
        movedOrder = await Order.findOneAndUpdate(
          {
            _id: candidate._id,
            status: ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
            'priceAdjustment.topupStatus': TOPUP_STATUS.PENDING,
            'priceAdjustment.topupPausedAt': null,
            'priceAdjustment.topupDueAt': { $lte: now },
          },
          {
            $set: {
              status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
              'priceAdjustment.topupStatus': TOPUP_STATUS.EXPIRED,
              'recovery.lastEvent': RECOVERY_EVENT.TOPUP_NOT_PAID,
              'recovery.lastActor': RECOVERY_ACTOR.SYSTEM,
              'recovery.reason':
                'Top-up payment window expired after the rider paid the shop.',
              'recovery.foodReimbursementOnHold': true,
              'recovery.occurredAt': now,
            },
          },
          { returnDocument: 'after', session },
        );

        if (!movedOrder) return;

        await User.updateOne(
          { _id: movedOrder.customerId },
          {
            $set: {
              orderingBlockedReason:
                'You have an unpaid top-up balance from a previous order. Please pay the pending top-up or contact support to restore ordering.',
            },
          },
          { session },
        );

        if (movedOrder.assignedPartnerId) {
          const partner = await Partner.findById(movedOrder.assignedPartnerId).session(session);
          partnerUserId = partner?.userId?.toString() ?? null;
          await createOrHoldOrderPayout({
            order: movedOrder,
            partnerId: movedOrder.assignedPartnerId,
            status: PAYOUT_STATUS.ON_HOLD,
            deliveryEarningPaise: 0,
            reason: 'Customer top-up payment window expired after partner paid the shop.',
            session,
            now,
          });
        }
      });
    } finally {
      await session.endSession();
    }

    if (movedOrder) {
      expired += 1;
      const payload = {
        orderId: movedOrder._id.toString(),
        status: movedOrder.status,
        topupStatus: TOPUP_STATUS.EXPIRED,
        differenceToPayPaise: movedOrder.priceAdjustment?.differenceToPayPaise ?? 0,
      };
      emitToCustomer(movedOrder.customerId.toString(), 'topup:expired', payload);
      emitToCustomer(movedOrder.customerId.toString(), 'order:admin-review-required', {
        ...payload,
        reason: 'Top-up payment window expired.',
      });
      if (movedOrder.assignedPartnerId) {
        emitToPartner(movedOrder.assignedPartnerId.toString(), 'topup:expired', payload);
      }

      await notify({
        userId: movedOrder.customerId.toString(),
        type: 'TOPUP_EXPIRED',
        orderId: movedOrder._id,
        title: 'Top-up payment expired',
        body: 'The top-up payment window expired. This order is under admin review and new ordering is paused until resolved.',
        sendEmail: true,
      });

      if (partnerUserId) {
        await notify({
          userId: partnerUserId,
          type: 'TOPUP_EXPIRED_PARTNER',
          orderId: movedOrder._id,
          title: 'Customer top-up expired',
          body: 'Customer did not pay the top-up in time. Food reimbursement is on hold for admin release.',
          sendEmail: false,
        });
      }
    }
  }

  return { expired };
}
