import mongoose from 'mongoose';
import {
  DELIVERY_OPERATION_LIMITS,
  MIN_REFUNDABLE_DIFFERENCE_PAISE,
  MISMATCH_FLAG_THRESHOLD,
  MISMATCH_MIN_DIFFERENCE_PAISE,
  MISMATCH_WINDOW_DAYS,
  PRICE_ADJUSTMENT_STATUS,
  TOPUP_PAYMENT_WINDOW_MINUTES,
  TOPUP_STATUS,
  TOPUP_TIMING,
  TOPUP_TIMING_MODES,
} from '../constants/delivery.constants.js';
import { ORDER_STATUS } from '../constants/order.constants.js';
import { OFFER_STATUS } from '../constants/offer.constants.js';
import { PAYMENT_KIND, PAYMENT_STATUS } from '../constants/payment.constants.js';
import {
  PARTNER_AVAILABILITY_STATUS,
  UPLOAD_PURPOSE,
} from '../constants/partner.constants.js';
import {
  RECOVERY_ACTOR,
  RECOVERY_EVENT,
  REMATCH_DECISION_TIMEOUT_MS,
} from '../constants/recovery.constants.js';
import { Offer } from '../models/offer.model.js';
import { Order } from '../models/order.model.js';
import { Partner } from '../models/partner.model.js';
import { PartnerPriceMismatch } from '../models/partner-price-mismatch.model.js';
import { Payment } from '../models/payment.model.js';
import { UploadAsset } from '../models/upload-asset.model.js';
import { getSocketServer } from '../socket/index.js';
import { AppError } from '../utils/app-error.js';
import {
  closeConversationsForOrder,
  emitChatConversationsClosed,
} from './chat.service.js';
import { startOrDeferMatching } from './matching-orchestration.service.js';
import { createOrReuseTopupPayment } from './payment.service.js';
import { notify } from './notification.service.js';
import { refundOrderPayment, refundPartialOrderPayment } from './refund.service.js';
import { createAuthenticatedAssetUrl } from './upload.service.js';

function emitToPartner(partnerId, eventName, payload) {
  getSocketServer()?.to(`partner:${partnerId}`).emit(eventName, payload);
}

function emitToCustomer(customerId, eventName, payload) {
  getSocketServer()?.to(`user:${customerId}`).emit(eventName, payload);
}

function finalTotalFor(order, actualFoodCostPaise) {
  return (
    actualFoodCostPaise +
    order.pricing.customerDeliveryChargePaise +
    order.pricing.platformFeePaise
  );
}

async function getActivePartnerOrder(partnerId, session = null) {
  let partnerQuery = Partner.findById(partnerId);
  if (session) partnerQuery = partnerQuery.session(session);
  const partner = await partnerQuery;

  if (!partner?.activeOrderId) {
    throw new AppError('You do not have an active delivery.', {
      statusCode: 409,
      code: 'ACTIVE_ORDER_REQUIRED',
    });
  }

  let orderQuery = Order.findOne({
    _id: partner.activeOrderId,
    assignedPartnerId: partner._id,
  });
  if (session) orderQuery = orderQuery.session(session);
  const order = await orderQuery;

  if (!order) {
    throw new AppError('Active order reference is inconsistent.', {
      statusCode: 409,
      code: 'ACTIVE_ORDER_INCONSISTENT',
    });
  }

  return { partner, order };
}

async function validateReceiptAsset({
  receiptAssetId,
  ownerUserId,
  session = null,
  allowedPurposes = [UPLOAD_PURPOSE.ORDER_RECEIPT],
}) {
  if (!receiptAssetId) return null;

  let query = UploadAsset.findOne({
    _id: receiptAssetId,
    ownerUserId,
    purpose: { $in: allowedPurposes },
  });
  if (session) query = query.session(session);
  const asset = await query;

  if (!asset) {
    throw new AppError('Receipt image is invalid or does not belong to this partner.', {
      statusCode: 422,
      code: 'INVALID_RECEIPT_ASSET',
    });
  }

  return asset;
}

export async function startPickup({ partnerId }, now = new Date()) {
  const { order } = await getActivePartnerOrder(partnerId);

  const updated = await Order.findOneAndUpdate(
    {
      _id: order._id,
      assignedPartnerId: partnerId,
      status: ORDER_STATUS.ASSIGNED,
    },
    {
      $set: {
        status: ORDER_STATUS.PARTNER_TO_PICKUP,
        pickupStartedAt: now,
      },
    },
    { returnDocument: 'after', runValidators: true },
  );

  if (!updated) {
    throw new AppError('This delivery cannot start pickup from its current state.', {
      statusCode: 409,
      code: 'PICKUP_START_CONFLICT',
    });
  }

  emitToCustomer(updated.customerId.toString(), 'order:pickup-started', {
    orderId: updated._id.toString(),
    status: updated.status,
  });

  return updated;
}

export async function submitPriceQuote(
  { partnerId, quotePaise, receiptAssetId = null },
  now = new Date(),
) {
  const session = await mongoose.startSession();
  let result = null;

  try {
    await session.withTransaction(async () => {
      const { partner, order } = await getActivePartnerOrder(partnerId, session);

      if (order.status !== ORDER_STATUS.PARTNER_TO_PICKUP) {
        throw new AppError('Price quote can only be submitted while heading to pickup.', {
          statusCode: 409,
          code: 'PRICE_REPORT_NOT_ALLOWED',
        });
      }

      if (order.priceAdjustment?.quotedAt || order.priceAdjustment?.reportedAt) {
        throw new AppError('Price quote has already been submitted for this order.', {
          statusCode: 409,
          code: 'PRICE_ALREADY_REPORTED',
        });
      }

      await validateReceiptAsset({
        receiptAssetId,
        ownerUserId: partner.userId,
        session,
        allowedPurposes: [UPLOAD_PURPOSE.ORDER_RECEIPT],
      });

      const estimate = order.pricing.estimatedFoodCostPaise;
      const differencePaise = quotePaise - estimate;
      if (differencePaise > 0 && partner.priceIncreaseBlocked) {
        throw new AppError(
          'Your account is currently blocked from submitting price-increase requests due to repeated price mismatches.',
          { statusCode: 403, code: 'PARTNER_PRICE_INCREASE_BLOCKED' },
        );
      }
      const baseAdjustment = {
        actualFoodCostPaise: quotePaise,
        quotePaise,
        differencePaise,
        differenceToPayPaise: Math.max(0, differencePaise),
        topupStatus: TOPUP_STATUS.NONE,
        receiptAssetId: receiptAssetId || null,
        quoteAssetId: receiptAssetId || null,
        quotedAt: now,
        reportedAt: now,
        foodPurchaseCommitted: false,
      };

      if (differencePaise > 0) {
        const approvalExpiresAt = new Date(
          now.getTime() +
            DELIVERY_OPERATION_LIMITS.PRICE_CONFIRMATION_TIMEOUT_MINUTES * 60 * 1000,
        );

        order.status = ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED;
        order.priceAdjustment = {
          ...baseAdjustment,
          status: PRICE_ADJUSTMENT_STATUS.PENDING_CUSTOMER_APPROVAL,
          approvalExpiresAt,
          resolvedAt: null,
        };
      } else {
        order.pricing.finalCustomerTotalPaise = finalTotalFor(order, quotePaise);
        order.priceAdjustment = {
          ...baseAdjustment,
          status:
            differencePaise < 0
              ? PRICE_ADJUSTMENT_STATUS.AUTO_DECREASED
              : PRICE_ADJUSTMENT_STATUS.NONE,
          approvalExpiresAt: null,
          resolvedAt: now,
        };
      }

      await order.save({ session });
      result = order;
    });
  } finally {
    await session.endSession();
  }

  if (result.status === ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED) {
    const increasePayload = {
      orderId: result._id.toString(),
      status: result.status,
      estimatedFoodCostPaise: result.pricing.estimatedFoodCostPaise,
      quotedFoodCostPaise: result.priceAdjustment.quotePaise,
      actualFoodCostPaise: result.priceAdjustment.actualFoodCostPaise,
      differencePaise: result.priceAdjustment.differencePaise,
      differenceToPayPaise: result.priceAdjustment.differenceToPayPaise,
      approvalExpiresAt: result.priceAdjustment.approvalExpiresAt,
    };
    emitToCustomer(result.customerId.toString(), 'price:increase-requested', increasePayload);
    emitToCustomer(result.customerId.toString(), 'price:approval-required', increasePayload);
    await notify({
      userId: result.customerId.toString(),
      type: 'PRICE_APPROVAL_REQUIRED',
      orderId: result._id,
      title: 'Price increase requested',
      body: `The rider quoted Rs ${(result.priceAdjustment.quotePaise / 100).toFixed(2)} (Rs ${(result.priceAdjustment.differencePaise / 100).toFixed(2)} higher than estimate). Approve or reject before the rider pays.`,
    });
  } else {
    emitToCustomer(result.customerId.toString(), 'price:resolved', {
      orderId: result._id.toString(),
      status: result.status,
      priceAdjustmentStatus: result.priceAdjustment.status,
      actualFoodCostPaise: result.priceAdjustment.actualFoodCostPaise,
      finalCustomerTotalPaise: result.pricing.finalCustomerTotalPaise,
    });

    if (result.priceAdjustment.status === PRICE_ADJUSTMENT_STATUS.AUTO_DECREASED) {
      const estimatedPaise = result.pricing.estimatedFoodCostPaise;
      const actualPaise = result.priceAdjustment.actualFoodCostPaise;
      const savedPaise = Math.max(0, estimatedPaise - actualPaise);
      const isWaived = savedPaise > 0 && savedPaise < MIN_REFUNDABLE_DIFFERENCE_PAISE;
      const body = isWaived
        ? `The food cost Rs ${(actualPaise / 100).toFixed(2)} instead of Rs ${(estimatedPaise / 100).toFixed(2)}. Rs ${(savedPaise / 100).toFixed(2)} rounding difference, not refunded.`
        : `The food cost Rs ${(actualPaise / 100).toFixed(2)} instead of Rs ${(estimatedPaise / 100).toFixed(2)}. Rs ${(savedPaise / 100).toFixed(2)} will be returned after delivery.`;

      emitToCustomer(result.customerId.toString(), 'price:lower-reported', {
        orderId: result._id.toString(),
        estimatedFoodCostPaise: estimatedPaise,
        actualFoodCostPaise: actualPaise,
        differencePaise: result.priceAdjustment.differencePaise,
        savedPaise,
        waived: isWaived,
        finalCustomerTotalPaise: result.pricing.finalCustomerTotalPaise,
        message: body,
      });

      await notify({
        userId: result.customerId.toString(),
        type: 'PRICE_LOWER_REPORTED',
        orderId: result._id,
        title: 'Lower food price reported',
        body,
        sendEmail: false,
      });
    }
  }

  return result;
}

export async function reportActualFoodPrice(
  { partnerId, actualFoodCostPaise, receiptAssetId = null },
  now = new Date(),
) {
  return submitPriceQuote({ partnerId, quotePaise: actualFoodCostPaise, receiptAssetId }, now);
}

export async function submitPaymentProof(
  { partnerId, amountPaidPaise, paymentProofAssetId, topupTiming = TOPUP_TIMING },
  now = new Date(),
) {
  if (!paymentProofAssetId) {
    throw new AppError('Payment proof screenshot is required.', {
      statusCode: 422,
      code: 'PAYMENT_PROOF_REQUIRED',
    });
  }

  const session = await mongoose.startSession();
  let result = null;
  let proofAsset = null;
  let lowerPriceNotice = null;
  let needsTopup = false;
  let immediateAtApprovalRefundPaise = 0;
  let mismatchPartnerId = null;

  try {
    await session.withTransaction(async () => {
      const { partner, order } = await getActivePartnerOrder(partnerId, session);

      if (order.status === ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED) {
        throw new AppError('Waiting for customer approval. Do not pay the shop yet.', {
          statusCode: 409,
          code: 'PRICE_APPROVAL_REQUIRED',
        });
      }

      if (
        ![ORDER_STATUS.PARTNER_TO_PICKUP, ORDER_STATUS.AWAITING_CUSTOMER_TOPUP].includes(
          order.status,
        )
      ) {
        throw new AppError('Payment proof can only be submitted before pickup.', {
          statusCode: 409,
          code: 'PAYMENT_PROOF_NOT_ALLOWED',
        });
      }

      if (!order.priceAdjustment?.quotedAt && !order.priceAdjustment?.reportedAt) {
        throw new AppError('Submit the shop price quote before uploading payment proof.', {
          statusCode: 409,
          code: 'PRICE_QUOTE_REQUIRED',
        });
      }

      proofAsset = await validateReceiptAsset({
        receiptAssetId: paymentProofAssetId,
        ownerUserId: partner.userId,
        session,
        allowedPurposes: [UPLOAD_PURPOSE.PAYMENT_PROOF, UPLOAD_PURPOSE.ORDER_RECEIPT],
      });

      const approvedQuotePaise =
        order.priceAdjustment.quotePaise ?? order.priceAdjustment.actualFoodCostPaise;
      if (amountPaidPaise > approvedQuotePaise) {
        throw new AppError(
          `Amount paid (Rs ${(amountPaidPaise / 100).toFixed(2)}) cannot exceed the approved quote (Rs ${(approvedQuotePaise / 100).toFixed(2)}). Request a new approval if the shop price is higher.`,
          { statusCode: 422, code: 'PAYMENT_PROOF_AMOUNT_EXCEEDS_QUOTE' },
        );
      }

      if (
        topupTiming === TOPUP_TIMING_MODES.AT_APPROVAL &&
        amountPaidPaise < approvedQuotePaise &&
        Number(order.priceAdjustment?.refundedOrCreditedPaise ?? 0) === 0
      ) {
        immediateAtApprovalRefundPaise = approvedQuotePaise - amountPaidPaise;
      }

      if (approvedQuotePaise - amountPaidPaise >= MISMATCH_MIN_DIFFERENCE_PAISE) {
        mismatchPartnerId = partner._id;
      }

      const estimate = order.pricing.estimatedFoodCostPaise;
      const differencePaise = amountPaidPaise - estimate;
      const differenceToPayPaise = Math.max(0, differencePaise);
      const finalTotalPaise = finalTotalFor(order, amountPaidPaise);
      const proofUpdate = {
        'priceAdjustment.paymentProofAssetId': paymentProofAssetId,
        'priceAdjustment.paymentProofSubmittedAt': now,
        'priceAdjustment.amountPaidPaise': amountPaidPaise,
        'priceAdjustment.actualFoodCostPaise': amountPaidPaise,
        'priceAdjustment.finalChargedPaise': finalTotalPaise,
        'priceAdjustment.differencePaise': differencePaise,
        'priceAdjustment.differenceToPayPaise': differenceToPayPaise,
        'priceAdjustment.foodPurchaseCommitted': true,
        'pricing.finalCustomerTotalPaise': finalTotalPaise,
      };

      let targetStatus = ORDER_STATUS.PARTNER_TO_PICKUP;
      if (topupTiming === TOPUP_TIMING_MODES.AFTER_PROOF && differenceToPayPaise > 0) {
        needsTopup = true;
        targetStatus = ORDER_STATUS.AWAITING_CUSTOMER_TOPUP;
        proofUpdate.status = ORDER_STATUS.AWAITING_CUSTOMER_TOPUP;
        proofUpdate['priceAdjustment.topupStatus'] = TOPUP_STATUS.PENDING;
        proofUpdate['priceAdjustment.topupDueAt'] = new Date(
          now.getTime() + TOPUP_PAYMENT_WINDOW_MINUTES * 60 * 1000,
        );
      } else if (differenceToPayPaise === 0 && order.priceAdjustment?.topupStatus !== TOPUP_STATUS.PAID) {
        proofUpdate['priceAdjustment.topupStatus'] = TOPUP_STATUS.NONE;
      }

      if (amountPaidPaise < estimate) {
        proofUpdate['priceAdjustment.status'] = PRICE_ADJUSTMENT_STATUS.AUTO_DECREASED;
        const savedPaise = estimate - amountPaidPaise;
        lowerPriceNotice = {
          estimatedPaise: estimate,
          actualPaise: amountPaidPaise,
          savedPaise,
          isWaived: savedPaise > 0 && savedPaise < MIN_REFUNDABLE_DIFFERENCE_PAISE,
        };
      }

      const updated = await Order.findOneAndUpdate(
        {
          _id: order._id,
          assignedPartnerId: partnerId,
          status: { $in: [ORDER_STATUS.PARTNER_TO_PICKUP, ORDER_STATUS.AWAITING_CUSTOMER_TOPUP] },
        },
        { $set: proofUpdate },
        { returnDocument: 'after', session, runValidators: true },
      );

      if (!updated) {
        throw new AppError(
          'Order was cancelled or modified before payment proof could be recorded.',
          { statusCode: 409, code: 'PAYMENT_PROOF_ORDER_CANCELLED' },
        );
      }

      result = updated;
    });
  } finally {
    await session.endSession();
  }

  let receiptUrl = null;
  try {
    if (proofAsset) receiptUrl = createAuthenticatedAssetUrl(proofAsset);
  } catch {
    // Ignore signing errors in test mode when Cloudinary isn't configured
  }

  emitToCustomer(result.customerId.toString(), 'payment-proof:uploaded', {
    orderId: result._id.toString(),
    status: result.status,
    amountPaidPaise: result.priceAdjustment.amountPaidPaise,
    differenceToPayPaise: result.priceAdjustment.differenceToPayPaise ?? 0,
    topupStatus: result.priceAdjustment.topupStatus,
    topupDueAt: result.priceAdjustment.topupDueAt ?? null,
    receiptUrl,
    paymentProofSubmittedAt: result.priceAdjustment.paymentProofSubmittedAt,
  });

  emitToCustomer(result.customerId.toString(), 'order:food-purchased', {
    orderId: result._id.toString(),
    amountPaidPaise: result.priceAdjustment.amountPaidPaise,
    paymentProofSubmittedAt: result.priceAdjustment.paymentProofSubmittedAt,
  });

  if (needsTopup) {
    await notify({
      userId: result.customerId.toString(),
      type: 'TOPUP_PAYMENT_REQUIRED',
      orderId: result._id,
      title: 'Payment proof uploaded — pay extra amount',
      body: `Your rider paid Rs ${(result.priceAdjustment.amountPaidPaise / 100).toFixed(2)} and uploaded the screenshot. Please pay the extra Rs ${(result.priceAdjustment.differenceToPayPaise / 100).toFixed(2)} within ${TOPUP_PAYMENT_WINDOW_MINUTES} minutes.`,
    });
  }

  if (immediateAtApprovalRefundPaise > 0) {
    const claimedRefund = await Order.findOneAndUpdate(
      {
        _id: result._id,
        'priceAdjustment.refundedOrCreditedPaise': 0,
      },
      {
        $set: {
          'priceAdjustment.refundedOrCreditedPaise': immediateAtApprovalRefundPaise,
        },
      },
      { returnDocument: 'after' },
    );
    if (claimedRefund) {
      try {
        await refundPartialOrderPayment({
          orderId: result._id,
          amountPaise: immediateAtApprovalRefundPaise,
          reason: 'Shop bill was lower than the approved quote in AT_APPROVAL mode.',
        });
        await notify({
          userId: result.customerId.toString(),
          type: 'REFUND_PROCESSED',
          orderId: result._id,
          title: 'Lower shop bill refund',
          body: `The shop's bill was lower than the quote. Rs ${(immediateAtApprovalRefundPaise / 100).toFixed(2)} is being returned.`,
          sendEmail: true,
        });
      } catch (err) {
        await Order.updateOne(
          { _id: result._id },
          { $set: { 'priceAdjustment.refundedOrCreditedPaise': 0 } },
        );
        throw err;
      }
    }
  }

  if (mismatchPartnerId) {
    const approvedQuotePaise =
      result.priceAdjustment.quotePaise ?? result.priceAdjustment.actualFoodCostPaise;
    const mismatchDiff = approvedQuotePaise - result.priceAdjustment.amountPaidPaise;
    try {
      await PartnerPriceMismatch.create({
        partnerId: mismatchPartnerId,
        orderId: result._id,
        quotePaise: approvedQuotePaise,
        proofPaise: result.priceAdjustment.amountPaidPaise,
        differencePaise: mismatchDiff,
      });
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }

    const windowStart = new Date(
      now.getTime() - MISMATCH_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    );
    const mismatchCount = await PartnerPriceMismatch.countDocuments({
      partnerId: mismatchPartnerId,
      createdAt: { $gte: windowStart },
    });

    if (mismatchCount >= MISMATCH_FLAG_THRESHOLD) {
      await Partner.updateOne(
        { _id: mismatchPartnerId },
        {
          $set: {
            priceMismatchFlagged: true,
            priceMismatchFlaggedAt: now,
            priceIncreaseBlocked: true,
          },
        },
      );
    }
  }

  if (lowerPriceNotice) {
    const body = lowerPriceNotice.isWaived
      ? `The food cost Rs ${(lowerPriceNotice.actualPaise / 100).toFixed(2)} instead of Rs ${(lowerPriceNotice.estimatedPaise / 100).toFixed(2)}. Rs ${(lowerPriceNotice.savedPaise / 100).toFixed(2)} rounding difference, not refunded.`
      : `The food cost Rs ${(lowerPriceNotice.actualPaise / 100).toFixed(2)} instead of Rs ${(lowerPriceNotice.estimatedPaise / 100).toFixed(2)}. Rs ${(lowerPriceNotice.savedPaise / 100).toFixed(2)} will be returned after delivery.`;

    emitToCustomer(result.customerId.toString(), 'price:lower-reported', {
      orderId: result._id.toString(),
      estimatedFoodCostPaise: lowerPriceNotice.estimatedPaise,
      actualFoodCostPaise: lowerPriceNotice.actualPaise,
      differencePaise: result.priceAdjustment.differencePaise,
      savedPaise: lowerPriceNotice.savedPaise,
      waived: lowerPriceNotice.isWaived,
      finalCustomerTotalPaise: result.pricing.finalCustomerTotalPaise,
      message: body,
    });
  }

  return result;
}

export async function resolveCustomerPriceDecision(
  { customerId, orderId, decision, topupTiming = TOPUP_TIMING },
  now = new Date(),
) {
  const session = await mongoose.startSession();
  let order = null;
  let partnerId = null;
  let partnerUserId = null;
  let closedConversations = [];

  try {
    await session.withTransaction(async () => {
      order = await Order.findOne({ _id: orderId, customerId }).session(session);
      if (!order) {
        throw new AppError('Order not found.', {
          statusCode: 404,
          code: 'ORDER_NOT_FOUND',
        });
      }

      if (
        order.status !== ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED ||
        order.priceAdjustment?.status !==
          PRICE_ADJUSTMENT_STATUS.PENDING_CUSTOMER_APPROVAL
      ) {
        throw new AppError('This order is not waiting for a price decision.', {
          statusCode: 409,
          code: 'PRICE_DECISION_NOT_PENDING',
        });
      }

      if (
        !order.priceAdjustment.approvalExpiresAt ||
        order.priceAdjustment.approvalExpiresAt.getTime() <= now.getTime()
      ) {
        throw new AppError('The price approval window has expired.', {
          statusCode: 409,
          code: 'PRICE_APPROVAL_EXPIRED',
        });
      }

      partnerId = order.assignedPartnerId;

      if (decision === 'APPROVE') {
        const diff = Math.max(0, Number(order.priceAdjustment?.differencePaise ?? 0));
        if (topupTiming === TOPUP_TIMING_MODES.AT_APPROVAL && diff > 0) {
          const locked = await Order.findOneAndUpdate(
            {
              _id: order._id,
              customerId,
              status: ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED,
              'priceAdjustment.status': PRICE_ADJUSTMENT_STATUS.PENDING_CUSTOMER_APPROVAL,
            },
            {
              $set: {
                'priceAdjustment.approvedAt': now,
                'priceAdjustment.differenceToPayPaise': diff,
                'priceAdjustment.topupStatus': TOPUP_STATUS.PENDING,
              },
            },
            { returnDocument: 'after', session },
          );
          if (!locked) {
            throw new AppError('Order state changed before approval could be recorded.', {
              statusCode: 409,
              code: 'PRICE_DECISION_CONFLICT',
            });
          }
          order = locked;
          return;
        }

        const approvedOrder = await Order.findOneAndUpdate(
          {
            _id: order._id,
            customerId,
            status: ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED,
            'priceAdjustment.status': PRICE_ADJUSTMENT_STATUS.PENDING_CUSTOMER_APPROVAL,
          },
          {
            $set: {
              status: ORDER_STATUS.PARTNER_TO_PICKUP,
              'priceAdjustment.status': PRICE_ADJUSTMENT_STATUS.APPROVED,
              'priceAdjustment.approvedAt': now,
              'priceAdjustment.resolvedAt': now,
              'priceAdjustment.differenceToPayPaise': diff,
              'priceAdjustment.topupStatus': diff > 0 ? TOPUP_STATUS.PENDING : TOPUP_STATUS.NONE,
            },
          },
          { returnDocument: 'after', session },
        );
        if (!approvedOrder) {
          throw new AppError('Order state changed before approval could be recorded.', {
            statusCode: 409,
            code: 'PRICE_DECISION_CONFLICT',
          });
        }
        order = approvedOrder;
        return;
      }

      const excluded = new Set(
        (order.recovery?.excludedPartnerIds ?? []).map((id) => id.toString()),
      );
      if (partnerId) excluded.add(partnerId.toString());

      order.status = ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION;
      order.assignedPartnerId = null;
      order.assignedTripId = null;
      order.pickupStartedAt = null;
      order.priceAdjustment.status = PRICE_ADJUSTMENT_STATUS.REJECTED;
      order.priceAdjustment.resolvedAt = now;
      order.recovery = {
        ...(order.recovery ?? {}),
        lastEvent: RECOVERY_EVENT.PRICE_REJECTED_BY_CUSTOMER,
        lastActor: RECOVERY_ACTOR.CUSTOMER,
        reason: 'Customer rejected the vendor price quote before purchase.',
        occurredAt: now,
        rematchDecisionExpiresAt: new Date(now.getTime() + REMATCH_DECISION_TIMEOUT_MS),
        excludedPartnerIds: [...excluded],
      };
      await order.save({ session });

      if (partnerId) {
        const partnerDoc = await Partner.findById(partnerId).session(session);
        partnerUserId = partnerDoc?.userId?.toString() ?? null;
        await Partner.updateOne(
          { _id: partnerId, activeOrderId: order._id },
          {
            $set: {
              activeOrderId: null,
              availabilityStatus: PARTNER_AVAILABILITY_STATUS.OFFLINE,
            },
          },
          { session },
        );
      }

      await Offer.updateMany(
        { orderId: order._id, status: OFFER_STATUS.PENDING },
        { $set: { status: OFFER_STATUS.CANCELLED, respondedAt: now } },
        { session },
      );

      closedConversations = await closeConversationsForOrder({
        orderId: order._id,
        reason: 'PRICE_REJECTED',
        now,
        session,
      });
    });
  } finally {
    await session.endSession();
  }

  if (decision === 'APPROVE') {
    const differencePaise = Number(order.priceAdjustment?.differencePaise ?? 0);
    if (topupTiming === TOPUP_TIMING_MODES.AT_APPROVAL && differencePaise > 0) {
      const topup = await createOrReuseTopupPayment({
        customerId,
        orderId: order._id,
        amountPaise: differencePaise,
      });
      return { order, topup };
    }

    emitToPartner(partnerId?.toString(), 'price:approved', {
      orderId: order._id.toString(),
      status: order.status,
      actualFoodCostPaise: order.priceAdjustment.actualFoodCostPaise,
      quotePaise: order.priceAdjustment.quotePaise ?? order.priceAdjustment.actualFoodCostPaise,
      message: 'Approved. You can pay the shop now.',
    });
    emitToCustomer(order.customerId.toString(), 'price:resolved', {
      orderId: order._id.toString(),
      status: order.status,
      priceAdjustmentStatus: PRICE_ADJUSTMENT_STATUS.APPROVED,
      actualFoodCostPaise: order.priceAdjustment.actualFoodCostPaise,
    });
    return { order, topup: null };
  }

  const rejectPayload = {
    orderId: order._id.toString(),
    status: order.status,
    rematchDecisionExpiresAt: order.recovery?.rematchDecisionExpiresAt ?? null,
    recovery: {
      event: order.recovery?.lastEvent,
      reason: order.recovery?.reason,
      occurredAt: order.recovery?.occurredAt,
      rematchDecisionExpiresAt: order.recovery?.rematchDecisionExpiresAt ?? null,
    },
  };
  emitToPartner(partnerId?.toString(), 'price:rejected', {
    orderId: order._id.toString(),
    status: order.status,
  });
  emitToCustomer(order.customerId.toString(), 'price:rejected', rejectPayload);
  emitToCustomer(order.customerId.toString(), 'order:partner-refused', rejectPayload);
  if (partnerUserId) {
    getSocketServer()?.to(`user:${partnerUserId}`).emit('order:released', {
      orderId: order._id.toString(),
      status: order.status,
    });
  }
  emitChatConversationsClosed(closedConversations);

  await notify({
    userId: order.customerId.toString(),
    type: 'PRICE_QUOTE_REJECTED',
    orderId: order._id,
    title: 'Price quote rejected',
    body: 'You rejected the higher food price quote. Your payment is safe—choose whether to find another rider at the original price or cancel and refund.',
  });

  return { order, topup: null };
}

export async function rematchAtOriginalPrice(
  { customerId, orderId },
  now = new Date(),
) {
  const session = await mongoose.startSession();
  let order = null;
  let partnerUserId = null;
  let closedConversations = [];

  try {
    await session.withTransaction(async () => {
      order = await Order.findOne({ _id: orderId, customerId }).session(session);
      if (!order) {
        throw new AppError('Order not found.', {
          statusCode: 404,
          code: 'ORDER_NOT_FOUND',
        });
      }

      if (order.status !== ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED) {
        throw new AppError('This order is not waiting for a price decision.', {
          statusCode: 409,
          code: 'PRICE_DECISION_NOT_PENDING',
        });
      }

      const partnerId = order.assignedPartnerId;
      const excluded = new Set(
        (order.recovery?.excludedPartnerIds ?? []).map((id) => id.toString()),
      );
      if (partnerId) excluded.add(partnerId.toString());

      order.status = ORDER_STATUS.MATCHING;
      order.assignedPartnerId = null;
      order.assignedTripId = null;
      order.pickupStartedAt = null;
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
      order.recovery = {
        ...(order.recovery ?? {}),
        lastEvent: RECOVERY_EVENT.CUSTOMER_REMATCH_REQUESTED,
        lastActor: RECOVERY_ACTOR.CUSTOMER,
        reason: 'Customer requested another rider at the original price.',
        occurredAt: now,
        rematchCount: (order.recovery?.rematchCount ?? 0) + 1,
        rematchDecisionExpiresAt: null,
        excludedPartnerIds: [...excluded],
      };
      await order.save({ session });

      if (partnerId) {
        const partnerDoc = await Partner.findById(partnerId).session(session);
        partnerUserId = partnerDoc?.userId?.toString() ?? null;
        await Partner.updateOne(
          { _id: partnerId, activeOrderId: order._id },
          {
            $set: {
              activeOrderId: null,
              availabilityStatus: PARTNER_AVAILABILITY_STATUS.OFFLINE,
            },
          },
          { session },
        );
      }

      await Offer.updateMany(
        { orderId: order._id, status: OFFER_STATUS.PENDING },
        { $set: { status: OFFER_STATUS.CANCELLED, respondedAt: now } },
        { session },
      );

      closedConversations = await closeConversationsForOrder({
        orderId: order._id,
        reason: 'CUSTOMER_REMATCH_ORIGINAL_PRICE',
        now,
        session,
      });
    });
  } finally {
    await session.endSession();
  }

  emitChatConversationsClosed(closedConversations);
  if (partnerUserId) {
    getSocketServer()?.to(`user:${partnerUserId}`).emit('order:released', {
      orderId: order._id.toString(),
      status: order.status,
    });
  }
  emitToCustomer(order.customerId.toString(), 'order:rematching', {
    orderId: order._id.toString(),
    status: order.status,
  });

  await notify({
    userId: order.customerId.toString(),
    type: 'ORDER_REMATCHING',
    orderId: order._id,
    title: 'Finding another rider',
    body: 'Searching for another rider at the original estimated price.',
  });

  const matching = await startOrDeferMatching(order._id, now);
  return { order, matching };
}

export async function confirmFoodPickup({ partnerId }, now = new Date()) {
  const { order } = await getActivePartnerOrder(partnerId);

  if (order.status !== ORDER_STATUS.PARTNER_TO_PICKUP) {
    throw new AppError('Food pickup cannot be confirmed from the current order state.', {
      statusCode: 409,
      code: 'PICKUP_CONFIRM_NOT_ALLOWED',
    });
  }

  if (order.priceAdjustment?.actualFoodCostPaise == null && order.priceAdjustment?.quotePaise == null) {
    throw new AppError('Submit the food price quote before confirming pickup.', {
      statusCode: 409,
      code: 'ACTUAL_PRICE_REQUIRED',
    });
  }

  if (
    order.priceAdjustment?.quotedAt &&
    !order.priceAdjustment?.paymentProofSubmittedAt
  ) {
    throw new AppError('Upload payment proof before confirming pickup.', {
      statusCode: 409,
      code: 'PAYMENT_PROOF_REQUIRED',
    });
  }

  if (
    order.priceAdjustment.status ===
    PRICE_ADJUSTMENT_STATUS.PENDING_CUSTOMER_APPROVAL
  ) {
    throw new AppError('Wait for customer price approval before confirming pickup.', {
      statusCode: 409,
      code: 'PRICE_APPROVAL_REQUIRED',
    });
  }

  const extraDue = Number(
    order.priceAdjustment?.differenceToPayPaise ??
      order.priceAdjustment?.differencePaise ??
      0,
  );
  if (extraDue > 0 && order.priceAdjustment?.topupStatus !== TOPUP_STATUS.PAID) {
    const confirmedTopup = await Payment.exists({
      orderId: order._id,
      kind: PAYMENT_KIND.TOPUP,
      status: PAYMENT_STATUS.CONFIRMED,
    });
    if (!confirmedTopup) {
      throw new AppError('Customer must complete the price-increase top-up payment before pickup.', {
        statusCode: 409,
        code: 'TOPUP_PAYMENT_REQUIRED',
      });
    }
  }

  const updated = await Order.findOneAndUpdate(
    {
      _id: order._id,
      assignedPartnerId: partnerId,
      status: ORDER_STATUS.PARTNER_TO_PICKUP,
    },
    {
      $set: {
        status: ORDER_STATUS.PICKED_UP,
        pickedUpAt: now,
        'priceAdjustment.foodPurchaseCommitted': true,
      },
    },
    { returnDocument: 'after', runValidators: true },
  );

  if (!updated) {
    throw new AppError('Pickup confirmation conflicted with another update.', {
      statusCode: 409,
      code: 'PICKUP_CONFIRM_CONFLICT',
    });
  }

  emitToCustomer(updated.customerId.toString(), 'order:picked-up', {
    orderId: updated._id.toString(),
    status: updated.status,
  });

  return updated;
}

export async function expireDuePriceConfirmations(now = new Date(), limit = 50) {
  const due = await Order.find({
    status: ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED,
    'priceAdjustment.status': PRICE_ADJUSTMENT_STATUS.PENDING_CUSTOMER_APPROVAL,
    'priceAdjustment.approvalExpiresAt': { $lte: now },
  })
    .sort({ 'priceAdjustment.approvalExpiresAt': 1 })
    .limit(limit);

  let expired = 0;

  for (const candidate of due) {
    const session = await mongoose.startSession();
    let timedOutOrder = null;
    let releasedPartnerId = null;
    let closedConversations = [];

    try {
      await session.withTransaction(async () => {
        const current = await Order.findOne({
          _id: candidate._id,
          status: ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED,
          'priceAdjustment.status':
            PRICE_ADJUSTMENT_STATUS.PENDING_CUSTOMER_APPROVAL,
          'priceAdjustment.approvalExpiresAt': { $lte: now },
        }).session(session);

        if (!current) return;

        releasedPartnerId = current.assignedPartnerId;
        const excluded = new Set(
          (current.recovery?.excludedPartnerIds ?? []).map((id) => id.toString()),
        );
        if (releasedPartnerId) excluded.add(releasedPartnerId.toString());

        timedOutOrder = await Order.findOneAndUpdate(
          {
            _id: current._id,
            status: ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED,
            'priceAdjustment.status':
              PRICE_ADJUSTMENT_STATUS.PENDING_CUSTOMER_APPROVAL,
            'priceAdjustment.approvalExpiresAt': { $lte: now },
          },
          {
            $set: {
              status: ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION,
              assignedPartnerId: null,
              assignedTripId: null,
              pickupStartedAt: null,
              'priceAdjustment.status': PRICE_ADJUSTMENT_STATUS.TIMED_OUT,
              'priceAdjustment.resolvedAt': now,
              'recovery.lastEvent': RECOVERY_EVENT.PRICE_APPROVAL_TIMED_OUT,
              'recovery.lastActor': RECOVERY_ACTOR.SYSTEM,
              'recovery.reason': 'Price approval timed out before purchase.',
              'recovery.occurredAt': now,
              'recovery.rematchDecisionExpiresAt': new Date(
                now.getTime() + REMATCH_DECISION_TIMEOUT_MS,
              ),
              'recovery.excludedPartnerIds': [...excluded],
            },
          },
          { returnDocument: 'after', session, runValidators: true },
        );

        if (!timedOutOrder) return;

        if (releasedPartnerId) {
          await Partner.updateOne(
            {
              _id: releasedPartnerId,
              activeOrderId: timedOutOrder._id,
            },
            {
              $set: {
                activeOrderId: null,
                availabilityStatus: PARTNER_AVAILABILITY_STATUS.OFFLINE,
              },
            },
            { session },
          );
        }

        await Offer.updateMany(
          { orderId: timedOutOrder._id, status: OFFER_STATUS.PENDING },
          { $set: { status: OFFER_STATUS.CANCELLED, respondedAt: now } },
          { session },
        );

        closedConversations = await closeConversationsForOrder({
          orderId: timedOutOrder._id,
          reason: 'PRICE_APPROVAL_TIMED_OUT',
          now,
          session,
        });
      });
    } finally {
      await session.endSession();
    }

    if (timedOutOrder) {
      expired += 1;
      emitChatConversationsClosed(closedConversations);
      emitToCustomer(timedOutOrder.customerId.toString(), 'price:timed-out', {
        orderId: timedOutOrder._id.toString(),
        status: timedOutOrder.status,
      });
      emitToCustomer(timedOutOrder.customerId.toString(), 'order:partner-refused', {
        orderId: timedOutOrder._id.toString(),
        status: timedOutOrder.status,
      });
      emitToPartner(releasedPartnerId?.toString(), 'price:timed-out', {
        orderId: timedOutOrder._id.toString(),
        status: timedOutOrder.status,
      });
      await notify({
        userId: timedOutOrder.customerId.toString(),
        type: 'PRICE_APPROVAL_TIMED_OUT',
        orderId: timedOutOrder._id,
        title: 'Price approval timed out',
        body: 'The price approval window expired. Your payment is safe—choose whether to find another rider or cancel and refund.',
      });
    }
  }

  return { expired };
}


export async function reportTopupProblem(
  { customerId, orderId, message },
  now = new Date(),
) {
  const order = await Order.findOne({ _id: orderId, customerId });
  if (!order) {
    throw new AppError('Order not found.', { statusCode: 404, code: 'ORDER_NOT_FOUND' });
  }

  if (order.status !== ORDER_STATUS.AWAITING_CUSTOMER_TOPUP) {
    throw new AppError('You can only report a payment-proof problem while top-up is pending.', {
      statusCode: 409,
      code: 'REPORT_PROBLEM_NOT_ALLOWED',
    });
  }

  const cleanMessage = String(message || 'Customer questioned the payment proof screenshot.').trim().slice(0, 500);
  const dueAt = order.priceAdjustment?.topupDueAt;
  const remainingMs = dueAt ? Math.max(0, dueAt.getTime() - now.getTime()) : 15 * 60 * 1000;

  const updated = await Order.findOneAndUpdate(
    {
      _id: order._id,
      customerId,
      status: ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
    },
    {
      $set: {
        status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
        'priceAdjustment.reportedProblemAt': now,
        'priceAdjustment.reportedProblemMessage': cleanMessage,
        'priceAdjustment.topupPausedAt': now,
        'priceAdjustment.topupRemainingMs': remainingMs,
        'recovery.lastEvent': RECOVERY_EVENT.PARTNER_FAILED_AFTER_PURCHASE,
        'recovery.lastActor': RECOVERY_ACTOR.CUSTOMER,
        'recovery.reason': `Customer reported a problem with payment proof: ${cleanMessage}`,
        'recovery.occurredAt': now,
      },
    },
    { returnDocument: 'after' },
  );

  emitToCustomer(customerId.toString(), 'order:admin-review-required', {
    orderId: order._id.toString(),
    status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
    reason: cleanMessage,
  });

  await notify({
    userId: customerId.toString(),
    type: 'TOPUP_PROBLEM_REPORTED',
    orderId: order._id,
    title: 'Problem reported — timer paused',
    body: 'We paused the top-up timer and flagged the receipt for admin review within 24 hours.',
  });

  return updated ?? order;
}
