import mongoose from 'mongoose';
import { ORDER_STATUS } from '../constants/order.constants.js';
import { REMATCH_DECISION_TIMEOUT_MS } from '../constants/recovery.constants.js';
import {
  ACTIVE_PAYMENT_STATUSES,
  PAYMENT_KIND,
  PAYMENT_PROVIDER,
  PAYMENT_STATUS,
} from '../constants/payment.constants.js';
import { PRICE_ADJUSTMENT_STATUS, TOPUP_STATUS } from '../constants/delivery.constants.js';
import { PARTNER_AVAILABILITY_STATUS } from '../constants/partner.constants.js';
import { Order } from '../models/order.model.js';
import { Partner } from '../models/partner.model.js';
import { Payment } from '../models/payment.model.js';
import { User } from '../models/user.model.js';
import { startOrDeferMatching } from './matching-orchestration.service.js';
import { toCustomerMatchingSummary } from './matching-response.service.js';
import { calculateCheckoutPricing } from './pricing.service.js';
import { emitToCustomer, emitToPartner } from './realtime.service.js';
import { syncSinglePendingRefund } from './refund.service.js';
import { debitWallet, getWalletBalance } from './wallet.service.js';
import {
  createRazorpayOrder,
  getRazorpayCheckoutKeyId,
  verifyRazorpayPaymentSignature,
} from './razorpay.service.js';
import { AppError } from '../utils/app-error.js';

function toSafePayment(payment) {
  if (!payment) return null;

  return {
    id: payment._id.toString(),
    orderId: payment.orderId.toString(),
    kind: payment.kind ?? PAYMENT_KIND.ORDER,
    provider: payment.provider,
    mode: payment.mode,
    currency: payment.currency,
    status: payment.status,
    amountPaise: payment.amountPaise,
    walletAppliedPaise: payment.walletAppliedPaise ?? 0,
    providerOrderId: payment.providerOrderId,
    providerPaymentId: payment.providerPaymentId,
    confirmedAt: payment.confirmedAt,
    failedAt: payment.failedAt,
    refundedAmountPaise: payment.refundedAmountPaise ?? 0,
    providerRefundId: payment.providerRefundId ?? null,
    refundRequestedAt: payment.refundRequestedAt ?? null,
    refundedAt: payment.refundedAt ?? null,
    refundFailureReason: payment.refundFailureReason ?? null,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
  };
}

function checkoutPayload(payment) {
  return {
    payment: toSafePayment(payment),
    checkout:
      payment.providerOrderId && ACTIVE_PAYMENT_STATUSES.includes(payment.status)
        ? {
            keyId: getRazorpayCheckoutKeyId(),
            providerOrderId: payment.providerOrderId,
            amountPaise: payment.amountPaise,
            currency: payment.currency,
            name: 'RouteBite',
            description: 'RouteBite test payment',
          }
        : null,
  };
}

async function getOwnedOrder({ customerId, orderId, session = null }) {
  let query = Order.findOne({ _id: orderId, customerId });
  if (session) query = query.session(session);
  const order = await query;

  if (!order) {
    throw new AppError('Order not found.', {
      statusCode: 404,
      code: 'ORDER_NOT_FOUND',
    });
  }

  return order;
}

async function getReusableActivePayment(orderId, kind = PAYMENT_KIND.ORDER) {
  return Payment.findOne({
    orderId,
    kind,
    activeAttempt: true,
    status: { $in: ACTIVE_PAYMENT_STATUSES },
  }).sort({ createdAt: -1 });
}

async function failPaymentAttempt(paymentId, reason) {
  await Payment.updateOne(
    { _id: paymentId, activeAttempt: true },
    {
      $set: {
        status: PAYMENT_STATUS.FAILED,
        activeAttempt: false,
        failedAt: new Date(),
        failureReason: reason,
      },
    },
  );
}

async function runMatchingSafely(orderId) {
  try {
    return await startOrDeferMatching(orderId);
  } catch (error) {
    console.error('Automatic matching failed after payment confirmation', {
      orderId: orderId.toString(),
      message: error.message,
    });
    return null;
  }
}

async function paymentConfirmationResponse(payment, orderId) {
  const matching = await runMatchingSafely(orderId);
  const currentOrder = await Order.findById(orderId).select('status');
  return {
    payment: toSafePayment(payment),
    orderStatus: currentOrder?.status ?? ORDER_STATUS.MATCHING,
    matching: toCustomerMatchingSummary(matching),
  };
}

export async function createOrReusePaymentAttempt({
  customerId,
  orderId,
  idempotencyKey,
  useWalletBalance = false,
}) {
  const order = await getOwnedOrder({ customerId, orderId });

  const existingByKey = await Payment.findOne({ idempotencyKey });
  if (existingByKey) {
    if (
      existingByKey.orderId.toString() !== order._id.toString() ||
      existingByKey.customerId.toString() !== customerId.toString()
    ) {
      throw new AppError('This idempotency key has already been used for another payment.', {
        statusCode: 409,
        code: 'IDEMPOTENCY_KEY_REUSED',
      });
    }

    return checkoutPayload(existingByKey);
  }

  if (order.status === ORDER_STATUS.MATCHING) {
    const confirmed = await Payment.findOne({
      orderId: order._id,
      customerId,
      status: PAYMENT_STATUS.CONFIRMED,
    }).sort({ confirmedAt: -1 });

    if (confirmed) return checkoutPayload(confirmed);
  }

  if (![ORDER_STATUS.DRAFT, ORDER_STATUS.AWAITING_PAYMENT].includes(order.status)) {
    throw new AppError('This order is not currently payable.', {
      statusCode: 409,
      code: 'ORDER_NOT_PAYABLE',
    });
  }

  const reusable = await getReusableActivePayment(order._id, PAYMENT_KIND.ORDER);
  if (reusable) return checkoutPayload(reusable);

  const pricing = calculateCheckoutPricing(order.pricing.estimatedFoodCostPaise);
  let walletAppliedPaise = 0;
  let razorpayAmountPaise = pricing.estimatedCustomerTotalPaise;
  let payment;

  if (useWalletBalance) {
    const session = await mongoose.startSession();
    let paidInFull = false;
    try {
      await session.withTransaction(async () => {
        const walletBalance = await getWalletBalance(customerId, session);
        walletAppliedPaise = Math.min(walletBalance, pricing.estimatedCustomerTotalPaise);
        razorpayAmountPaise = pricing.estimatedCustomerTotalPaise - walletAppliedPaise;

        if (walletAppliedPaise > 0) {
          await debitWallet({
            userId: customerId,
            orderId: order._id,
            amountPaise: walletAppliedPaise,
            reason: `ORDER_CHECKOUT_${order._id.toString()}`,
            session,
          });
        }

        if (razorpayAmountPaise === 0) {
          paidInFull = true;
          const now = new Date();
          const [createdPayment] = await Payment.create(
            [
              {
                orderId: order._id,
                customerId,
                provider: PAYMENT_PROVIDER.WALLET,
                kind: PAYMENT_KIND.ORDER,
                amountPaise: 0,
                walletAppliedPaise,
                idempotencyKey,
                status: PAYMENT_STATUS.CONFIRMED,
                activeAttempt: false,
                confirmedAt: now,
              },
            ],
            { session },
          );
          payment = createdPayment;

          await Order.updateOne(
            {
              _id: order._id,
              customerId,
              status: { $in: [ORDER_STATUS.DRAFT, ORDER_STATUS.AWAITING_PAYMENT] },
            },
            {
              $set: {
                status: ORDER_STATUS.MATCHING,
                paidAt: now,
                'pricing.customerDeliveryChargePaise': pricing.customerDeliveryChargePaise,
                'pricing.partnerBaseEarningPaise': pricing.partnerBaseEarningPaise,
                'pricing.platformFeePaise': pricing.platformFeePaise,
                'pricing.estimatedCustomerTotalPaise': pricing.estimatedCustomerTotalPaise,
              },
            },
            { session },
          );
        } else {
          const [createdPayment] = await Payment.create(
            [
              {
                orderId: order._id,
                customerId,
                kind: PAYMENT_KIND.ORDER,
                amountPaise: razorpayAmountPaise,
                walletAppliedPaise,
                idempotencyKey,
                status: PAYMENT_STATUS.CREATED,
                activeAttempt: true,
              },
            ],
            { session },
          );
          payment = createdPayment;
        }
      });
    } finally {
      await session.endSession();
    }

    if (paidInFull) {
      const matching = await runMatchingSafely(order._id);
      const currentOrder = await Order.findById(order._id).select('status');
      return {
        ...checkoutPayload(payment),
        walletPaidInFull: true,
        orderStatus: currentOrder?.status ?? ORDER_STATUS.MATCHING,
        matching: toCustomerMatchingSummary(matching),
      };
    }
  } else {
    try {
      payment = await Payment.create({
        orderId: order._id,
        customerId,
        kind: PAYMENT_KIND.ORDER,
        amountPaise: pricing.estimatedCustomerTotalPaise,
        idempotencyKey,
        status: PAYMENT_STATUS.CREATED,
        activeAttempt: true,
      });
    } catch (error) {
      if (error?.code === 11000) {
        const concurrent = await getReusableActivePayment(order._id, PAYMENT_KIND.ORDER);
        if (concurrent) return checkoutPayload(concurrent);
      }
      throw error;
    }
  }

  const receipt = `rb_${payment._id.toString()}`;
  let providerOrder;

  try {
    providerOrder = await createRazorpayOrder({
      amountPaise: razorpayAmountPaise,
      receipt,
      orderId: order._id.toString(),
    });
  } catch (error) {
    await failPaymentAttempt(payment._id, error.message);
    throw error;
  }

  const updatedPayment = await Payment.findOneAndUpdate(
    { _id: payment._id, activeAttempt: true, status: PAYMENT_STATUS.CREATED },
    {
      $set: {
        status: PAYMENT_STATUS.PENDING,
        providerOrderId: providerOrder.id,
        providerReceipt: providerOrder.receipt ?? receipt,
      },
    },
    { returnDocument: 'after', runValidators: true },
  );

  if (!updatedPayment) {
    throw new AppError('The payment attempt changed while checkout was being prepared.', {
      statusCode: 409,
      code: 'PAYMENT_STATE_CONFLICT',
    });
  }

  const updatedOrder = await Order.findOneAndUpdate(
    {
      _id: order._id,
      customerId,
      status: { $in: [ORDER_STATUS.DRAFT, ORDER_STATUS.AWAITING_PAYMENT] },
    },
    {
      $set: {
        status: ORDER_STATUS.AWAITING_PAYMENT,
        'pricing.customerDeliveryChargePaise': pricing.customerDeliveryChargePaise,
        'pricing.partnerBaseEarningPaise': pricing.partnerBaseEarningPaise,
        'pricing.platformFeePaise': pricing.platformFeePaise,
        'pricing.estimatedCustomerTotalPaise': pricing.estimatedCustomerTotalPaise,
      },
    },
    { returnDocument: 'after', runValidators: true },
  );

  if (!updatedOrder) {
    await failPaymentAttempt(updatedPayment._id, 'Order was no longer payable.');
    throw new AppError('The order changed while checkout was being prepared.', {
      statusCode: 409,
      code: 'ORDER_PAYMENT_STATE_CONFLICT',
    });
  }

  return checkoutPayload(updatedPayment);
}

export async function verifyAndConfirmPayment({
  customerId,
  orderId,
  providerOrderId,
  providerPaymentId,
  providerSignature,
}) {
  await getOwnedOrder({ customerId, orderId });

  const payment = await Payment.findOne({
    orderId,
    customerId,
    providerOrderId,
  });

  if (!payment) {
    throw new AppError('Payment attempt not found.', {
      statusCode: 404,
      code: 'PAYMENT_NOT_FOUND',
    });
  }

  if (payment.status === PAYMENT_STATUS.CONFIRMED) {
    if (payment.providerPaymentId && payment.providerPaymentId !== providerPaymentId) {
      throw new AppError('This RouteBite payment was already confirmed with another provider payment.', {
        statusCode: 409,
        code: 'PAYMENT_ALREADY_CONFIRMED',
      });
    }
    if (payment.kind === PAYMENT_KIND.TOPUP) {
      const currentOrder = await Order.findById(orderId).select('status');
      return {
        payment: toSafePayment(payment),
        orderStatus: currentOrder?.status ?? ORDER_STATUS.PARTNER_TO_PICKUP,
        matching: null,
      };
    }
    return paymentConfirmationResponse(payment, orderId);
  }

  if (!ACTIVE_PAYMENT_STATUSES.includes(payment.status) || !payment.activeAttempt) {
    throw new AppError('This payment attempt is no longer active.', {
      statusCode: 409,
      code: 'PAYMENT_NOT_ACTIVE',
    });
  }

  const validSignature = verifyRazorpayPaymentSignature({
    providerOrderId: payment.providerOrderId,
    providerPaymentId,
    providerSignature,
  });

  if (!validSignature) {
    throw new AppError('Razorpay payment signature verification failed.', {
      statusCode: 400,
      code: 'PAYMENT_SIGNATURE_INVALID',
    });
  }

  const session = await mongoose.startSession();
  let confirmedPayment;
  let approvedPartnerId = null;
  let approvedActualFoodCostPaise = null;
  let approvedOrderStatus = null;

  try {
    await session.withTransaction(async () => {
      const currentPayment = await Payment.findOne({ _id: payment._id }).session(session);

      if (currentPayment.status === PAYMENT_STATUS.CONFIRMED) {
        confirmedPayment = currentPayment;
        return;
      }

      if (!ACTIVE_PAYMENT_STATUSES.includes(currentPayment.status) || !currentPayment.activeAttempt) {
        throw new AppError('This payment attempt is no longer active.', {
          statusCode: 409,
          code: 'PAYMENT_NOT_ACTIVE',
        });
      }

      const order = await getOwnedOrder({ customerId, orderId, session });
      const isTopup = currentPayment.kind === PAYMENT_KIND.TOPUP;
      const validOrderStatuses = isTopup
        ? [
            ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED,
            ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
            ORDER_STATUS.PARTNER_TO_PICKUP,
          ]
        : [ORDER_STATUS.AWAITING_PAYMENT, ORDER_STATUS.MATCHING];

      if (!validOrderStatuses.includes(order.status)) {
        throw new AppError('Order is not waiting for this payment.', {
          statusCode: 409,
          code: 'ORDER_PAYMENT_STATE_CONFLICT',
        });
      }

      confirmedPayment = await Payment.findOneAndUpdate(
        { _id: currentPayment._id, activeAttempt: true },
        {
          $set: {
            status: PAYMENT_STATUS.CONFIRMED,
            activeAttempt: false,
            providerPaymentId,
            providerSignature,
            confirmedAt: new Date(),
          },
        },
        { returnDocument: 'after', runValidators: true, session },
      );

      if (!confirmedPayment) {
        throw new AppError('Payment confirmation conflicted with another request.', {
          statusCode: 409,
          code: 'PAYMENT_CONFIRMATION_CONFLICT',
        });
      }

      if (isTopup) {
        const now = new Date();
        if (order.status === ORDER_STATUS.AWAITING_CUSTOMER_TOPUP) {
          const finalTotalPaise =
            Number(order.priceAdjustment?.amountPaidPaise ?? order.priceAdjustment?.actualFoodCostPaise ?? 0) +
            Number(order.pricing?.customerDeliveryChargePaise ?? 0) +
            Number(order.pricing?.platformFeePaise ?? 0);

          const moved = await Order.findOneAndUpdate(
            {
              _id: order._id,
              customerId,
              status: ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
            },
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

          if (!moved) {
            throw new AppError('Order could not finalize after top-up payment.', {
              statusCode: 409,
              code: 'ORDER_TOPUP_TRANSITION_CONFLICT',
            });
          }

          await User.updateOne(
            { _id: customerId },
            { $set: { orderingBlockedReason: null } },
            { session },
          );

          approvedPartnerId = moved.assignedPartnerId?.toString() ?? null;
          approvedActualFoodCostPaise = moved.priceAdjustment?.actualFoodCostPaise ?? null;
          approvedOrderStatus = moved.status;
        } else if (order.status === ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED) {
          const finalTotalPaise =
            Number(order.priceAdjustment?.actualFoodCostPaise ?? 0) +
            Number(order.pricing?.customerDeliveryChargePaise ?? 0) +
            Number(order.pricing?.platformFeePaise ?? 0);

          const moved = await Order.findOneAndUpdate(
            {
              _id: order._id,
              customerId,
              status: ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED,
            },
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

          if (!moved) {
            throw new AppError('Order could not finalize price approval after top-up payment.', {
              statusCode: 409,
              code: 'ORDER_TOPUP_TRANSITION_CONFLICT',
            });
          }

          approvedPartnerId = moved.assignedPartnerId?.toString() ?? null;
          approvedActualFoodCostPaise = moved.priceAdjustment?.actualFoodCostPaise ?? null;
          approvedOrderStatus = moved.status;
        }
        return;
      }

      if (order.status === ORDER_STATUS.AWAITING_PAYMENT) {
        const moved = await Order.updateOne(
          { _id: order._id, customerId, status: ORDER_STATUS.AWAITING_PAYMENT },
          { $set: { status: ORDER_STATUS.MATCHING } },
          { session },
        );

        if (moved.modifiedCount !== 1) {
          throw new AppError('Order could not enter matching after payment confirmation.', {
            statusCode: 409,
            code: 'ORDER_MATCHING_TRANSITION_CONFLICT',
          });
        }
      }
    });
  } finally {
    await session.endSession();
  }

  if (confirmedPayment.kind === PAYMENT_KIND.TOPUP) {
    if (approvedPartnerId) {
      emitToPartner(approvedPartnerId, 'price:approved', {
        orderId: orderId.toString(),
        status: approvedOrderStatus,
        actualFoodCostPaise: approvedActualFoodCostPaise,
        message: 'Customer has paid, you can pay the shop now.',
      });
      emitToPartner(approvedPartnerId, 'topup:paid', {
        orderId: orderId.toString(),
        status: approvedOrderStatus,
        actualFoodCostPaise: approvedActualFoodCostPaise,
        message: 'Customer has paid. You can pick up the food and start delivery.',
      });
    }
    emitToCustomer(customerId.toString(), 'price:resolved', {
      orderId: orderId.toString(),
      status: approvedOrderStatus ?? ORDER_STATUS.PARTNER_TO_PICKUP,
      priceAdjustmentStatus: PRICE_ADJUSTMENT_STATUS.APPROVED,
      topupStatus: TOPUP_STATUS.PAID,
      actualFoodCostPaise: approvedActualFoodCostPaise,
    });
    return {
      payment: toSafePayment(confirmedPayment),
      orderStatus: approvedOrderStatus ?? ORDER_STATUS.PARTNER_TO_PICKUP,
      matching: null,
    };
  }

  return paymentConfirmationResponse(confirmedPayment, orderId);
}

export async function createOrReuseTopupPayment({ customerId, orderId, amountPaise }) {
  const order = await getOwnedOrder({ customerId, orderId });

  if (
    ![ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED, ORDER_STATUS.AWAITING_CUSTOMER_TOPUP].includes(
      order.status,
    )
  ) {
    throw new AppError('This order is not waiting for a price-increase top-up.', {
      statusCode: 409,
      code: 'PRICE_DECISION_NOT_PENDING',
    });
  }

  if (order.priceAdjustment?.reportedProblemAt) {
    throw new AppError('Top-up payment is paused while support reviews your reported problem.', {
      statusCode: 409,
      code: 'TOPUP_PAUSED_FOR_REVIEW',
    });
  }

  if (
    order.status === ORDER_STATUS.AWAITING_CUSTOMER_TOPUP &&
    order.priceAdjustment?.topupDueAt &&
    order.priceAdjustment.topupDueAt.getTime() <= Date.now()
  ) {
    throw new AppError('The top-up payment window has expired.', {
      statusCode: 409,
      code: 'TOPUP_WINDOW_EXPIRED',
    });
  }

  const authoritativeAmountPaise =
    amountPaise ?? Number(order.priceAdjustment?.differenceToPayPaise ?? order.priceAdjustment?.differencePaise ?? 0);
  if (!Number.isSafeInteger(authoritativeAmountPaise) || authoritativeAmountPaise <= 0) {
    throw new AppError('No top-up balance is due for this order.', {
      statusCode: 409,
      code: 'NO_TOPUP_DUE',
    });
  }

  const reusable = await getReusableActivePayment(order._id, PAYMENT_KIND.TOPUP);
  if (reusable && reusable.amountPaise === authoritativeAmountPaise && reusable.providerOrderId) {
    return checkoutPayload(reusable);
  }

  if (reusable) {
    await failPaymentAttempt(reusable._id, 'Replaced by updated or incomplete top-up attempt.');
  }

  const reportedStamp = order.priceAdjustment?.reportedAt?.getTime?.() ?? Date.now();
  const idempotencyKey = `topup_${order._id.toString()}_${reportedStamp}_${authoritativeAmountPaise}_${Date.now()}`;
  let payment;

  try {
    payment = await Payment.create({
      orderId: order._id,
      customerId,
      kind: PAYMENT_KIND.TOPUP,
      amountPaise: authoritativeAmountPaise,
      idempotencyKey,
      status: PAYMENT_STATUS.CREATED,
      activeAttempt: true,
    });
  } catch (error) {
    if (error?.code === 11000) {
      const concurrent = await getReusableActivePayment(order._id, PAYMENT_KIND.TOPUP);
      if (concurrent) return checkoutPayload(concurrent);
    }
    throw error;
  }

  const receipt = `rb_topup_${payment._id.toString()}`;
  let providerOrder;

  try {
    providerOrder = await createRazorpayOrder({
      amountPaise: authoritativeAmountPaise,
      receipt,
      orderId: order._id.toString(),
    });
  } catch (error) {
    await failPaymentAttempt(payment._id, error.message);
    throw error;
  }

  const updatedPayment = await Payment.findOneAndUpdate(
    { _id: payment._id, activeAttempt: true, status: PAYMENT_STATUS.CREATED },
    {
      $set: {
        status: PAYMENT_STATUS.PENDING,
        providerOrderId: providerOrder.id,
        providerReceipt: providerOrder.receipt ?? receipt,
      },
    },
    { returnDocument: 'after', runValidators: true },
  );

  if (!updatedPayment) {
    throw new AppError('The top-up payment attempt changed while checkout was being prepared.', {
      statusCode: 409,
      code: 'PAYMENT_STATE_CONFLICT',
    });
  }

  return checkoutPayload(updatedPayment);
}

export async function failTopupAndRejectPrice({
  customerId,
  orderId,
  providerOrderId = null,
  reason = 'Top-up payment failed.',
}) {
  const session = await mongoose.startSession();
  let partnerId = null;

  try {
    await session.withTransaction(async () => {
      const order = await getOwnedOrder({ customerId, orderId, session });
      const topupFilter = {
        orderId: order._id,
        customerId,
        kind: PAYMENT_KIND.TOPUP,
        activeAttempt: true,
      };
      if (providerOrderId) topupFilter.providerOrderId = providerOrderId;

      await Payment.updateMany(
        topupFilter,
        {
          $set: {
            status: PAYMENT_STATUS.FAILED,
            activeAttempt: false,
            failedAt: new Date(),
            failureReason: String(reason).slice(0, 500),
          },
        },
        { session },
      );

      if (order.status === ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED) {
        partnerId = order.assignedPartnerId;
        order.status = ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION;
        order.assignedPartnerId = null;
        order.assignedTripId = null;
        order.pickupStartedAt = null;
        order.priceAdjustment.status = PRICE_ADJUSTMENT_STATUS.REJECTED;
        order.priceAdjustment.resolvedAt = new Date();
        order.recovery = {
          ...(order.recovery ?? {}),
          lastEvent: 'PRICE_APPROVAL_FAILED',
          lastActor: 'CUSTOMER',
          reason: String(reason).slice(0, 280),
          occurredAt: new Date(),
          rematchDecisionExpiresAt: new Date(Date.now() + REMATCH_DECISION_TIMEOUT_MS),
        };
        await order.save({ session });

        if (partnerId) {
          await Partner.updateOne(
            { _id: partnerId, activeOrderId: order._id },
            {
              $set: {
                activeOrderId: null,
                availabilityStatus: PARTNER_AVAILABILITY_STATUS.OFFLINE,
              },
              $inc: { cancelledOrderCount: 1 },
            },
            { session },
          );
        }
      }
    });
  } finally {
    await session.endSession();
  }

  if (partnerId) {
    emitToPartner(partnerId.toString(), 'price:rejected', {
      orderId: orderId.toString(),
      status: ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION,
    });
  }

  return getLatestCustomerPayment({ customerId, orderId });
}

export async function getLatestCustomerPayment({ customerId, orderId }) {
  await getOwnedOrder({ customerId, orderId });
  let payment = await Payment.findOne({
    orderId,
    customerId,
    kind: { $ne: PAYMENT_KIND.TOPUP },
  }).sort({ createdAt: -1 });
  if (payment?.status === PAYMENT_STATUS.REFUND_PENDING && payment.providerRefundId) {
    payment = await syncSinglePendingRefund(payment);
  }
  return toSafePayment(payment);
}
