import { MATCHING_ATTEMPT_STATUS } from '../constants/matching.constants.js';
import { OFFER_STATUS } from '../constants/offer.constants.js';
import { ORDER_STATUS } from '../constants/order.constants.js';
import { PAYMENT_STATUS } from '../constants/payment.constants.js';
import {
  POST_PURCHASE_ADMIN_SLA_MS,
  RECOVERY_ACTOR,
  RECOVERY_EVENT,
} from '../constants/recovery.constants.js';
import { MatchingAttempt } from '../models/matching-attempt.model.js';
import { Offer } from '../models/offer.model.js';
import { Order } from '../models/order.model.js';
import { Partner } from '../models/partner.model.js';
import { PartnerEarning } from '../models/partner-earning.model.js';
import { Payment } from '../models/payment.model.js';
import { UploadAsset } from '../models/upload-asset.model.js';
import { User } from '../models/user.model.js';
import { AppError } from '../utils/app-error.js';
import { buildDemoLedgerProjection } from './accounting.service.js';
import { startOrDeferMatching } from './matching-orchestration.service.js';
import { notify } from './notification.service.js';
import { emitToCustomer } from './realtime.service.js';
import { refundOrderPayment, refundPartialOrderPayment } from './refund.service.js';
import { createAuthenticatedAssetUrl } from './upload.service.js';

const ATTENTION_STATUSES = [
  ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
  ORDER_STATUS.MATCHING_FAILED,
  ORDER_STATUS.FAILED,
];

const ACTIVE_STATUSES = [
  ORDER_STATUS.AWAITING_PAYMENT,
  ORDER_STATUS.MATCHING,
  ORDER_STATUS.ASSIGNED,
  ORDER_STATUS.PARTNER_TO_PICKUP,
  ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED,
  ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
  ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION,
  ORDER_STATUS.PICKED_UP,
  ORDER_STATUS.OUT_FOR_DELIVERY,
  ORDER_STATUS.DELIVERY_OTP_REQUIRED,
  ORDER_STATUS.DELIVERED,
];

function shortId(value) {
  return value?.toString().slice(-6).toUpperCase() ?? null;
}

function safePoint(point, label) {
  if (!point?.coordinates) return null;
  return {
    label,
    latitude: point.coordinates[1],
    longitude: point.coordinates[0],
  };
}

function safeCustomer(user) {
  if (!user) return null;
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    phone: user.phone,
    emailVerified: user.emailVerified,
    phoneVerified: user.phoneVerified,
  };
}

function safePartner(partner, user) {
  if (!partner) return null;
  return {
    id: partner._id.toString(),
    user: user
      ? {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          phone: user.phone,
        }
      : null,
    verificationStatus: partner.verificationStatus,
    availabilityStatus: partner.availabilityStatus,
    collegeName: partner.collegeIdentity?.collegeName ?? null,
    enrollmentNumber: partner.collegeIdentity?.enrollmentNumber ?? null,
    ratingAverage: partner.ratingAverage ?? 0,
    completedOrderCount: partner.completedOrderCount ?? 0,
    cancelledOrderCount: partner.cancelledOrderCount ?? 0,
    activeOrderId: partner.activeOrderId?.toString() ?? null,
  };
}

function safePayment(payment) {
  return {
    id: payment._id.toString(),
    status: payment.status,
    provider: payment.provider,
    mode: payment.mode,
    currency: payment.currency,
    amountPaise: payment.amountPaise,
    activeAttempt: payment.activeAttempt,
    providerOrderId: payment.providerOrderId,
    providerPaymentId: payment.providerPaymentId,
    failureReason: payment.failureReason,
    confirmedAt: payment.confirmedAt,
    failedAt: payment.failedAt,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
  };
}

function safeMatchingAttempt(attempt) {
  return {
    id: attempt._id.toString(),
    attemptNumber: attempt.attemptNumber,
    status: attempt.status,
    resumeAt: attempt.resumeAt,
    routeSource: attempt.routeSource,
    discoveredCandidateCount: attempt.discoveredCandidateCount,
    eligibleCandidateCount: attempt.eligibleCandidateCount,
    offerReadyCount: attempt.offerReadyPartnerIds?.length ?? 0,
    rejectionSummary: attempt.rejectionSummary ?? {},
    failureReason: attempt.failureReason,
    completedAt: attempt.completedAt,
    createdAt: attempt.createdAt,
  };
}

function safeOffer(offer) {
  return {
    id: offer._id.toString(),
    partnerId: offer.partnerId.toString(),
    partnerShortId: shortId(offer.partnerId),
    tripId: offer.tripId?.toString() ?? null,
    partnerMode: offer.partnerMode,
    round: offer.round,
    rankPosition: offer.rankPosition,
    status: offer.status,
    expectedEarningPaise: offer.expectedEarningPaise,
    predictedPickupAt: offer.predictedPickupAt,
    predictedDeliveryAt: offer.predictedDeliveryAt,
    expiresAt: offer.expiresAt,
    respondedAt: offer.respondedAt,
    createdAt: offer.createdAt,
  };
}

function addTimeline(events, at, type, title, detail = null, tone = 'neutral') {
  if (!at) return;
  events.push({ at, type, title, detail, tone });
}

function matchingAttemptTone(status) {
  if (
    status === MATCHING_ATTEMPT_STATUS.NO_CANDIDATES ||
    status === MATCHING_ATTEMPT_STATUS.FAILED
  ) {
    return 'danger';
  }
  if (status === MATCHING_ATTEMPT_STATUS.CANDIDATES_READY) return 'good';
  return 'neutral';
}

function offerTone(status) {
  if (status === OFFER_STATUS.ACCEPTED) return 'good';
  if (status === OFFER_STATUS.EXPIRED) return 'warning';
  return 'neutral';
}

function buildTimeline({ order, payments, attempts, offers, earning }) {
  const events = [];

  addTimeline(events, order.createdAt, 'ORDER_CREATED', 'Food request created', order.vendorDisplayName);

  for (const payment of payments) {
    addTimeline(
      events,
      payment.createdAt,
      'PAYMENT_ATTEMPT_CREATED',
      'Razorpay test payment attempt created',
      `${payment.status} · ₹${(payment.amountPaise / 100).toFixed(2)}`,
    );
    addTimeline(
      events,
      payment.confirmedAt,
      'PAYMENT_CONFIRMED',
      'Test payment confirmed',
      payment.providerPaymentId ?? null,
      'good',
    );
    addTimeline(
      events,
      payment.failedAt,
      'PAYMENT_FAILED',
      'Payment attempt failed',
      payment.failureReason,
      'danger',
    );
  }

  for (const attempt of attempts) {
    addTimeline(
      events,
      attempt.createdAt,
      'MATCHING_ATTEMPT_STARTED',
      `Matching attempt ${attempt.attemptNumber} started`,
      attempt.resumeAt ? `Deferred until ${new Date(attempt.resumeAt).toISOString()}` : null,
    );
    addTimeline(
      events,
      attempt.completedAt,
      'MATCHING_ATTEMPT_COMPLETED',
      `Matching attempt ${attempt.attemptNumber}: ${attempt.status}`,
      attempt.failureReason ||
        `${attempt.eligibleCandidateCount} eligible of ${attempt.discoveredCandidateCount} discovered`,
      matchingAttemptTone(attempt.status),
    );
  }

  for (const offer of offers) {
    addTimeline(
      events,
      offer.createdAt,
      'OFFER_DISPATCHED',
      `Offer sent to partner ${shortId(offer.partnerId)}`,
      `Round ${offer.round} · rank ${offer.rankPosition}`,
    );
    addTimeline(
      events,
      offer.respondedAt,
      'OFFER_RESOLVED',
      `Offer ${offer.status.toLowerCase()}`,
      `Partner ${shortId(offer.partnerId)}`,
      offerTone(offer.status),
    );
  }

  addTimeline(events, order.pickupStartedAt, 'PARTNER_TO_PICKUP', 'Partner started pickup leg');
  addTimeline(
    events,
    order.priceAdjustment?.reportedAt,
    'PRICE_REPORTED',
    'Partner reported actual food price',
    order.priceAdjustment?.actualFoodCostPaise != null
      ? `₹${(order.priceAdjustment.actualFoodCostPaise / 100).toFixed(2)} · ${order.priceAdjustment.status}`
      : order.priceAdjustment?.status,
  );
  addTimeline(
    events,
    order.priceAdjustment?.resolvedAt,
    'PRICE_RESOLVED',
    `Price adjustment ${order.priceAdjustment?.status}`,
  );
  addTimeline(events, order.pickedUpAt, 'PICKED_UP', 'Food picked up', null, 'good');
  addTimeline(events, order.deliveryStartedAt, 'OUT_FOR_DELIVERY', 'Delivery started');
  addTimeline(
    events,
    order.deliveryOtpRequestedAt,
    'DELIVERY_OTP_REQUIRED',
    'Partner requested delivery OTP',
  );
  addTimeline(events, order.deliveredAt, 'DELIVERED', 'Delivery OTP verified', null, 'good');
  addTimeline(events, order.completedAt, 'COMPLETED', 'Order completed', null, 'good');

  addTimeline(
    events,
    order.recovery?.occurredAt,
    order.recovery?.lastEvent ?? 'RECOVERY',
    `Recovery: ${order.recovery?.lastEvent ?? 'event'}`,
    order.recovery?.reason,
    order.status === ORDER_STATUS.ADMIN_REVIEW_REQUIRED ? 'danger' : 'warning',
  );

  addTimeline(
    events,
    earning?.earnedAt,
    'PARTNER_EARNING_RECORDED',
    'Demo partner earning recorded',
    earning ? `₹${(earning.totalEarningPaise / 100).toFixed(2)}` : null,
    'good',
  );

  return events.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
}

function listFilter(filter) {
  if (!filter || filter === 'ALL') return {};
  if (filter === 'ATTENTION') return { status: { $in: ATTENTION_STATUSES } };
  if (filter === 'ACTIVE') return { status: { $in: ACTIVE_STATUSES } };
  if (!Object.values(ORDER_STATUS).includes(filter)) {
    throw new AppError('Unknown admin order filter.', {
      statusCode: 422,
      code: 'INVALID_ADMIN_ORDER_FILTER',
    });
  }
  return { status: filter };
}

export async function listAdminOrders({ filter = 'ALL' } = {}) {
  const query = listFilter(filter);
  const orders = await Order.find(query)
    .sort({ createdAt: -1 })
    .limit(100)
    .select(
      '_id customerId status vendorDisplayName pickupText dropText deliveryType deliveryWindowStart deliveryWindowEnd assignedPartnerId pricing recovery createdAt updatedAt completedAt',
    )
    .lean();

  const customerIds = [...new Set(orders.map((order) => order.customerId.toString()))];
  const partnerIds = [
    ...new Set(
      orders
        .map((order) => order.assignedPartnerId?.toString())
        .filter(Boolean),
    ),
  ];

  const [customers, partners, payments, counts] = await Promise.all([
    User.find({ _id: { $in: customerIds } }).select('_id name email phone').lean(),
    Partner.find({ _id: { $in: partnerIds } }).select('_id userId').lean(),
    Payment.find({ orderId: { $in: orders.map((order) => order._id) } })
      .sort({ createdAt: -1 })
      .select('_id orderId status amountPaise mode confirmedAt createdAt')
      .lean(),
    Promise.all([
      Order.countDocuments(),
      Order.countDocuments({ status: { $in: ATTENTION_STATUSES } }),
      Order.countDocuments({ status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED }),
      Order.countDocuments({ status: { $in: ACTIVE_STATUSES } }),
      Order.countDocuments({ status: ORDER_STATUS.COMPLETED }),
      Order.countDocuments({ status: ORDER_STATUS.CANCELLED }),
    ]),
  ]);

  const customerById = new Map(customers.map((user) => [user._id.toString(), user]));
  const partnerById = new Map(partners.map((partner) => [partner._id.toString(), partner]));
  const paymentByOrder = new Map();
  for (const payment of payments) {
    const key = payment.orderId.toString();
    if (!paymentByOrder.has(key)) paymentByOrder.set(key, payment);
  }

  return {
    filter,
    counts: {
      all: counts[0],
      attention: counts[1],
      adminReview: counts[2],
      active: counts[3],
      completed: counts[4],
      cancelled: counts[5],
    },
    orders: orders.map((order) => {
      const customer = customerById.get(order.customerId.toString());
      const partner = order.assignedPartnerId
        ? partnerById.get(order.assignedPartnerId.toString())
        : null;
      const payment = paymentByOrder.get(order._id.toString());

      return {
        id: order._id.toString(),
        shortId: shortId(order._id),
        status: order.status,
        vendorDisplayName: order.vendorDisplayName,
        pickupText: order.pickupText,
        dropText: order.dropText,
        deliveryType: order.deliveryType,
        deliveryWindowStart: order.deliveryWindowStart,
        deliveryWindowEnd: order.deliveryWindowEnd,
        customer: customer
          ? {
              id: customer._id.toString(),
              name: customer.name,
              email: customer.email,
              phone: customer.phone,
            }
          : null,
        assignedPartnerId: partner?._id?.toString() ?? null,
        assignedPartnerShortId: partner ? shortId(partner._id) : null,
        latestPayment: payment
          ? {
              status: payment.status,
              amountPaise: payment.amountPaise,
              mode: payment.mode,
              confirmedAt: payment.confirmedAt,
            }
          : null,
        totalPaise:
          order.pricing?.finalCustomerTotalPaise ??
          order.pricing?.estimatedCustomerTotalPaise ??
          0,
        recovery: {
          lastEvent: order.recovery?.lastEvent ?? 'NONE',
          reason: order.recovery?.reason ?? null,
          occurredAt: order.recovery?.occurredAt ?? null,
          rematchCount: order.recovery?.rematchCount ?? 0,
        },
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        completedAt: order.completedAt,
      };
    }),
  };
}

export async function getAdminOrderDetail(orderId) {
  const order = await Order.findById(orderId).lean();
  if (!order) {
    throw new AppError('Order not found.', {
      statusCode: 404,
      code: 'ORDER_NOT_FOUND',
    });
  }

  const [customer, assignedPartner, payments, attempts, offers, earning] = await Promise.all([
    User.findById(order.customerId)
      .select('_id name email phone emailVerified phoneVerified')
      .lean(),
    order.assignedPartnerId ? Partner.findById(order.assignedPartnerId).lean() : null,
    Payment.find({ orderId: order._id }).sort({ createdAt: -1 }).lean(),
    MatchingAttempt.find({ orderId: order._id }).sort({ attemptNumber: 1 }).lean(),
    Offer.find({ orderId: order._id }).sort({ createdAt: 1 }).lean(),
    PartnerEarning.findOne({ orderId: order._id }).lean(),
  ]);

  let partnerUser = null;
  if (assignedPartner?.userId) {
    partnerUser = await User.findById(assignedPartner.userId)
      .select('_id name email phone')
      .lean();
  }

  let receiptUrl = null;
  if (order.priceAdjustment?.receiptAssetId) {
    const receipt = await UploadAsset.findById(order.priceAdjustment.receiptAssetId).select(
      '+publicId',
    );
    if (receipt) receiptUrl = createAuthenticatedAssetUrl(receipt);
  }

  const timeline = buildTimeline({ order, payments, attempts, offers, earning });
  const confirmedPayment = payments.find(
    (payment) => payment.status === PAYMENT_STATUS.CONFIRMED,
  );
  const demoLedger = buildDemoLedgerProjection({
    order,
    payment: confirmedPayment ?? null,
    earning,
  });

  return {
    order: {
      id: order._id.toString(),
      shortId: shortId(order._id),
      status: order.status,
      vendorDisplayName: order.vendorDisplayName,
      requestedItems: order.requestedItems,
      pickupInstructions: order.pickupInstructions,
      pickup: safePoint(order.pickup, order.pickupText),
      drop: safePoint(order.drop, order.dropText),
      deliveryType: order.deliveryType,
      deliveryWindowStart: order.deliveryWindowStart,
      deliveryWindowEnd: order.deliveryWindowEnd,
      assignedPartnerId: order.assignedPartnerId?.toString() ?? null,
      assignedTripId: order.assignedTripId?.toString() ?? null,
      pricing: order.pricing ?? {},
      priceAdjustment: {
        ...(order.priceAdjustment ?? {}),
        receiptUrl,
      },
      recovery: {
        lastEvent: order.recovery?.lastEvent ?? 'NONE',
        lastActor: order.recovery?.lastActor ?? null,
        reason: order.recovery?.reason ?? null,
        occurredAt: order.recovery?.occurredAt ?? null,
        rematchCount: order.recovery?.rematchCount ?? 0,
        excludedPartnerIds: (order.recovery?.excludedPartnerIds ?? []).map((id) =>
          id.toString(),
        ),
      },
      timestamps: {
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        pickupStartedAt: order.pickupStartedAt,
        pickedUpAt: order.pickedUpAt,
        deliveryStartedAt: order.deliveryStartedAt,
        deliveryOtpRequestedAt: order.deliveryOtpRequestedAt,
        deliveredAt: order.deliveredAt,
        completedAt: order.completedAt,
      },
    },
    customer: safeCustomer(customer),
    assignedPartner: safePartner(assignedPartner, partnerUser),
    payments: payments.map(safePayment),
    matchingAttempts: attempts.map(safeMatchingAttempt),
    offers: offers.map(safeOffer),
    earning: earning
      ? {
          id: earning._id.toString(),
          partnerId: earning.partnerId.toString(),
          baseEarningPaise: earning.baseEarningPaise,
          incentivePaise: earning.incentivePaise,
          totalEarningPaise: earning.totalEarningPaise,
          earnedAt: earning.earnedAt,
        }
      : null,
    demoLedger,
    timeline,
    sla:
      order.status === ORDER_STATUS.ADMIN_REVIEW_REQUIRED &&
      order.recovery?.lastEvent === RECOVERY_EVENT.PARTNER_FAILED_AFTER_PURCHASE &&
      order.recovery?.occurredAt
        ? (() => {
            const deadlineAt = new Date(
              new Date(order.recovery.occurredAt).getTime() + POST_PURCHASE_ADMIN_SLA_MS,
            );
            const remainingSeconds = Math.max(
              0,
              Math.floor((deadlineAt.getTime() - Date.now()) / 1000),
            );
            return {
              deadlineAt,
              breached: remainingSeconds === 0,
              remainingSeconds,
            };
          })()
        : null,
  };
}

export async function resolveAdminAfterPickupOrder({
  orderId,
  action,
  partialAmountPaise = null,
  reason = '',
}) {
  const order = await Order.findById(orderId);
  if (!order) {
    throw new AppError('Order not found.', { statusCode: 404, code: 'ORDER_NOT_FOUND' });
  }
  if (order.status !== ORDER_STATUS.ADMIN_REVIEW_REQUIRED) {
    throw new AppError('Order is not awaiting admin review.', {
      statusCode: 409,
      code: 'ORDER_NOT_IN_ADMIN_REVIEW',
    });
  }

  const now = new Date();
  const cleanReason =
    String(reason ?? '').trim() || `Admin resolution: ${action}`;

  if (action === 'REASSIGN') {
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          status: ORDER_STATUS.MATCHING,
          assignedPartnerId: null,
          assignedTripId: null,
          'recovery.lastActor': RECOVERY_ACTOR.ADMIN,
          'recovery.reason': cleanReason,
          'recovery.occurredAt': now,
        },
      },
    );
    emitToCustomer(order.customerId.toString(), 'order:rematching', {
      orderId: order._id.toString(),
      status: ORDER_STATUS.MATCHING,
    });
    await notify({
      userId: order.customerId.toString(),
      type: 'ORDER_REMATCHING',
      orderId: order._id,
      title: 'Operations reassigned your order',
      body: 'Our operations team is reassigning your order to a new delivery partner.',
    });
    await startOrDeferMatching(order._id, now);
    return getAdminOrderDetail(order._id);
  }

  if (action === 'FULL_REFUND') {
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          status: ORDER_STATUS.CANCELLED,
          'recovery.lastActor': RECOVERY_ACTOR.ADMIN,
          'recovery.reason': cleanReason,
          'recovery.occurredAt': now,
        },
      },
    );
    emitToCustomer(order.customerId.toString(), 'order:cancelled', {
      orderId: order._id.toString(),
      status: ORDER_STATUS.CANCELLED,
    });
    await refundOrderPayment(order._id, cleanReason);
    await notify({
      userId: order.customerId.toString(),
      type: 'ORDER_CANCELLED',
      orderId: order._id,
      title: 'Order refunded by operations',
      body: 'Our operations team issued a full refund for your order.',
    });
    return getAdminOrderDetail(order._id);
  }

  if (action === 'PARTIAL_REFUND') {
    await refundPartialOrderPayment({
      orderId: order._id,
      amountPaise: Number(partialAmountPaise),
      reason: cleanReason,
    });
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          status: ORDER_STATUS.CANCELLED,
          'recovery.lastActor': RECOVERY_ACTOR.ADMIN,
          'recovery.reason': cleanReason,
          'recovery.occurredAt': now,
        },
      },
    );
    emitToCustomer(order.customerId.toString(), 'order:cancelled', {
      orderId: order._id.toString(),
      status: ORDER_STATUS.CANCELLED,
    });
    await notify({
      userId: order.customerId.toString(),
      type: 'REFUND_PROCESSED',
      orderId: order._id,
      title: 'Partial refund issued by operations',
      body: `Our operations team issued a partial refund of Rs ${(Number(partialAmountPaise) / 100).toFixed(2)} for your order.`,
    });
    return getAdminOrderDetail(order._id);
  }

  throw new AppError('Unsupported admin resolution action.', {
    statusCode: 400,
    code: 'INVALID_ADMIN_ACTION',
  });
}


export async function resolveAdminTopupOrder({
  orderId,
  adminUserId,
  action,
  extendMinutes = 15,
  reason = '',
}) {
  const cleanReason = String(reason ?? '').trim();
  if (!cleanReason) {
    throw new AppError('An admin reason is required for this action.', {
      statusCode: 400,
      code: 'ADMIN_REASON_REQUIRED',
    });
  }

  const order = await Order.findById(orderId);
  if (!order) {
    throw new AppError('Order not found.', { statusCode: 404, code: 'ORDER_NOT_FOUND' });
  }

  const now = new Date();

  if (action === 'EXTEND_WINDOW') {
    const minutes = Math.max(1, Math.min(120, Number(extendMinutes) || 15));
    const newDueAt = new Date(now.getTime() + minutes * 60 * 1000);
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          status: ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
          'priceAdjustment.topupStatus': 'PENDING',
          'priceAdjustment.topupDueAt': newDueAt,
          'priceAdjustment.topupPausedAt': null,
          'priceAdjustment.topupRemainingMs': null,
          'recovery.lastActor': RECOVERY_ACTOR.ADMIN,
          'recovery.reason': `Admin (${adminUserId}) extended top-up window by ${minutes}m: ${cleanReason}`,
          'recovery.occurredAt': now,
        },
      },
    );
    await User.updateOne(
      { _id: order.customerId },
      { $set: { orderingBlockedReason: null } },
    );
    await notify({
      userId: order.customerId.toString(),
      type: 'TOPUP_WINDOW_EXTENDED',
      orderId: order._id,
      title: 'Top-up payment window extended',
      body: `Operations extended your top-up payment window by ${minutes} minutes. Please complete payment now.`,
      sendEmail: true,
    });
    return getAdminOrderDetail(order._id);
  }

  if (action === 'CANCEL_AND_REFUND') {
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          status: ORDER_STATUS.CANCELLED,
          'recovery.lastActor': RECOVERY_ACTOR.ADMIN,
          'recovery.reason': `Admin (${adminUserId}) cancelled & refunded top-up order: ${cleanReason}`,
          'recovery.occurredAt': now,
        },
      },
    );
    await User.updateOne(
      { _id: order.customerId },
      { $set: { orderingBlockedReason: null } },
    );
    await refundOrderPayment(order._id, {
      allowAdminReview: true,
      reason: cleanReason,
    });
    emitToCustomer(order.customerId.toString(), 'order:cancelled', {
      orderId: order._id.toString(),
      status: ORDER_STATUS.CANCELLED,
    });
    return getAdminOrderDetail(order._id);
  }

  if (action === 'CLEAR_BLOCK_AND_RELEASE') {
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          'recovery.foodReimbursementOnHold': false,
          'recovery.lastActor': RECOVERY_ACTOR.ADMIN,
          'recovery.reason': `Admin (${adminUserId}) cleared block & released hold: ${cleanReason}`,
          'recovery.occurredAt': now,
        },
      },
    );
    await User.updateOne(
      { _id: order.customerId },
      { $set: { orderingBlockedReason: null } },
    );
    return getAdminOrderDetail(order._id);
  }

  if (action === 'CONFIRM_AMOUNT') {
    const remainingMs = Number(order.priceAdjustment?.topupRemainingMs || 15 * 60 * 1000);
    const newDueAt = new Date(now.getTime() + remainingMs);
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          status: ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
          'priceAdjustment.topupStatus': 'PENDING',
          'priceAdjustment.topupDueAt': newDueAt,
          'priceAdjustment.topupPausedAt': null,
          'priceAdjustment.topupRemainingMs': null,
          'priceAdjustment.reportedProblemAt': null,
          'recovery.lastActor': RECOVERY_ACTOR.ADMIN,
          'recovery.reason': `Admin (${adminUserId}) confirmed receipt amount & resumed window: ${cleanReason}`,
          'recovery.occurredAt': now,
        },
      },
    );
    await notify({
      userId: order.customerId.toString(),
      type: 'TOPUP_WINDOW_RESUMED',
      orderId: order._id,
      title: 'Receipt verified — please pay top-up',
      body: 'Operations verified the receipt amount and resumed your top-up payment window.',
      sendEmail: true,
    });
    return getAdminOrderDetail(order._id);
  }

  if (action === 'CORRECT_AMOUNT') {
    const correctedPaise = Number(extendMinutes);
    if (!Number.isSafeInteger(correctedPaise) || correctedPaise < 0) {
      throw new AppError('Valid correctedFoodCostPaise is required.', {
        statusCode: 400,
        code: 'INVALID_CORRECTED_AMOUNT',
      });
    }
    const estimate = Number(order.pricing?.estimatedFoodCostPaise ?? 0);
    const newDiff = Math.max(0, correctedPaise - estimate);
    const finalTotal =
      correctedPaise +
      Number(order.pricing?.customerDeliveryChargePaise ?? 0) +
      Number(order.pricing?.platformFeePaise ?? 0);
    const nextStatus =
      newDiff > 0 ? ORDER_STATUS.AWAITING_CUSTOMER_TOPUP : ORDER_STATUS.PARTNER_TO_PICKUP;
    const remainingMs = Number(order.priceAdjustment?.topupRemainingMs || 15 * 60 * 1000);
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          status: nextStatus,
          'priceAdjustment.amountPaidPaise': correctedPaise,
          'priceAdjustment.actualFoodCostPaise': correctedPaise,
          'priceAdjustment.finalChargedPaise': finalTotal,
          'priceAdjustment.differencePaise': correctedPaise - estimate,
          'priceAdjustment.differenceToPayPaise': newDiff,
          'priceAdjustment.topupStatus': newDiff > 0 ? 'PENDING' : 'NONE',
          'priceAdjustment.topupDueAt': newDiff > 0 ? new Date(now.getTime() + remainingMs) : null,
          'priceAdjustment.topupPausedAt': null,
          'priceAdjustment.topupRemainingMs': null,
          'priceAdjustment.reportedProblemAt': null,
          'pricing.finalCustomerTotalPaise': finalTotal,
          'recovery.lastActor': RECOVERY_ACTOR.ADMIN,
          'recovery.reason': `Admin (${adminUserId}) corrected food amount to Rs ${(correctedPaise / 100).toFixed(2)}: ${cleanReason}`,
          'recovery.occurredAt': now,
        },
      },
    );
    return getAdminOrderDetail(order._id);
  }

  throw new AppError('Unsupported admin top-up action.', {
    statusCode: 400,
    code: 'INVALID_ADMIN_ACTION',
  });
}

export async function clearPartnerMismatchFlag({ partnerId, adminUserId, reason = '' }) {
  const cleanReason = String(reason ?? '').trim();
  if (!cleanReason) {
    throw new AppError('An admin reason is required to clear mismatch flags.', {
      statusCode: 400,
      code: 'ADMIN_REASON_REQUIRED',
    });
  }

  const now = new Date();
  const updated = await Partner.findByIdAndUpdate(
    partnerId,
    {
      $set: {
        priceMismatchFlagged: false,
        priceIncreaseBlocked: false,
        priceMismatchClearedAt: now,
      },
    },
    { returnDocument: 'after' },
  );

  if (!updated) {
    throw new AppError('Partner not found.', { statusCode: 404, code: 'PARTNER_NOT_FOUND' });
  }

  await notify({
    userId: updated.userId.toString(),
    type: 'PARTNER_MISMATCH_CLEARED',
    title: 'Price mismatch flag cleared',
    body: `Operations (${adminUserId}) cleared your price mismatch flag: ${cleanReason}`,
    sendEmail: false,
  });

  return updated;
}


export async function adminReleasePayout({ orderId, adminUserId, reason = '' }, now = new Date()) {
  const cleanReason = String(reason ?? '').trim();
  if (!cleanReason) {
    throw new AppError('An admin reason is required to release a payout.', {
      statusCode: 400,
      code: 'ADMIN_REASON_REQUIRED',
    });
  }

  const { PartnerPayout } = await import('../models/partner-payout.model.js');
  const { PAYOUT_STATUS } = await import('../constants/payout.constants.js');

  const updated = await PartnerPayout.findOneAndUpdate(
    { orderId, status: PAYOUT_STATUS.ON_HOLD },
    {
      $set: {
        status: PAYOUT_STATUS.PENDING,
        failureReason: null,
      },
      $push: {
        auditLog: {
          action: 'ADMIN_PAYOUT_RELEASED',
          actor: `ADMIN:${adminUserId}`,
          reason: cleanReason,
          at: now,
        },
      },
    },
    { returnDocument: 'after' },
  );

  if (!updated) {
    throw new AppError('No ON_HOLD payout found for this order.', {
      statusCode: 404,
      code: 'PAYOUT_NOT_ON_HOLD',
    });
  }

  await Order.updateOne(
    { _id: orderId },
    { $set: { 'recovery.foodReimbursementOnHold': false } },
  );

  return updated;
}

export async function adminAdjustPayout(
  { orderId, adminUserId, adjustmentPaise, reason = '' },
  now = new Date(),
) {
  const cleanReason = String(reason ?? '').trim();
  if (!cleanReason) {
    throw new AppError('An admin reason is required to adjust a payout.', {
      statusCode: 400,
      code: 'ADMIN_REASON_REQUIRED',
    });
  }

  const signedAdjustment = Number(adjustmentPaise);
  if (!Number.isSafeInteger(signedAdjustment)) {
    throw new AppError('adjustmentPaise must be an integer.', {
      statusCode: 400,
      code: 'INVALID_ADJUSTMENT_AMOUNT',
    });
  }

  const { PartnerPayout } = await import('../models/partner-payout.model.js');
  const { PAYOUT_STATUS } = await import('../constants/payout.constants.js');

  const payout = await PartnerPayout.findOne({ orderId });
  if (!payout) {
    throw new AppError('Payout record not found for this order.', {
      statusCode: 404,
      code: 'PAYOUT_NOT_FOUND',
    });
  }

  if (payout.status === PAYOUT_STATUS.PAID) {
    throw new AppError('Cannot adjust an already PAID payout.', {
      statusCode: 409,
      code: 'PAYOUT_ALREADY_PAID',
    });
  }

  const newTotal =
    Number(payout.foodReimbursementPaise ?? 0) +
    Number(payout.deliveryEarningPaise ?? 0) +
    Number(payout.incentivePaise ?? 0) +
    Number(payout.tipPaise ?? 0) +
    signedAdjustment;

  if (!Number.isSafeInteger(newTotal) || newTotal < 0) {
    throw new AppError('Adjusted payout total cannot be negative.', {
      statusCode: 400,
      code: 'NEGATIVE_PAYOUT_TOTAL',
    });
  }

  payout.adjustmentPaise = signedAdjustment;
  payout.adjustmentReason = cleanReason;
  payout.totalPaise = newTotal;
  payout.auditLog = [
    ...(payout.auditLog ?? []),
    {
      action: 'ADMIN_PAYOUT_ADJUSTED',
      actor: `ADMIN:${adminUserId}`,
      reason: `${cleanReason} (adjustmentPaise=${signedAdjustment})`,
      at: now,
    },
  ];
  await payout.save();
  return payout;
}

export async function adminListPayouts({ status = '', page = 1, limit = 25 } = {}) {
  const { PartnerPayout } = await import('../models/partner-payout.model.js');
  const { PAYOUT_STATUS } = await import('../constants/payout.constants.js');
  const { formatPayoutRow } = await import('./partner-payout-query.service.js');

  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 25));

  const query = {};
  const cleanStatus = String(status ?? '').trim().toUpperCase();
  if (cleanStatus && Object.values(PAYOUT_STATUS).includes(cleanStatus)) {
    query.status = cleanStatus;
  }

  const [rows, totalCount, allForTotals] = await Promise.all([
    PartnerPayout.find(query)
      .sort({ createdAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .populate({
        path: 'orderId',
        select: 'status restaurant pricing priceAdjustment createdAt',
      })
      .populate({
        path: 'partnerId',
        select: 'fullName bankDetails.last4 bankDetails.ifsc bankDetails.verificationStatus bankDetails.bankName',
      })
      .lean(),
    PartnerPayout.countDocuments(query),
    PartnerPayout.find(query)
      .select('status totalPaise foodReimbursementPaise deliveryEarningPaise incentivePaise tipPaise adjustmentPaise')
      .lean(),
  ]);

  const totals = {
    count: allForTotals.length,
    totalPaise: 0,
    foodReimbursementPaise: 0,
    earningsPaise: 0,
    byStatus: {
      PENDING: { count: 0, totalPaise: 0 },
      PROCESSING: { count: 0, totalPaise: 0 },
      PAID: { count: 0, totalPaise: 0 },
      FAILED: { count: 0, totalPaise: 0 },
      ON_HOLD: { count: 0, totalPaise: 0 },
    },
  };

  for (const row of allForTotals) {
    const t = Number(row.totalPaise ?? 0);
    const f = Number(row.foodReimbursementPaise ?? 0);
    const e =
      Number(row.deliveryEarningPaise ?? 0) +
      Number(row.incentivePaise ?? 0) +
      Number(row.tipPaise ?? 0) +
      Number(row.adjustmentPaise ?? 0);
    totals.totalPaise += t;
    totals.foodReimbursementPaise += f;
    totals.earningsPaise += e;
    if (totals.byStatus[row.status]) {
      totals.byStatus[row.status].count += 1;
      totals.byStatus[row.status].totalPaise += t;
    }
  }

  const payouts = rows.map((row) => {
    const orderObj = row.orderId && typeof row.orderId === 'object' ? row.orderId : null;
    const partnerObj = row.partnerId && typeof row.partnerId === 'object' ? row.partnerId : null;
    const normalizedRow = {
      ...row,
      orderId: orderObj?._id ?? row.orderId,
      partnerId: partnerObj?._id ?? row.partnerId,
    };
    const formatted = formatPayoutRow(normalizedRow, orderObj);
    const maskedLast4 = row.bankLast4 || partnerObj?.bankDetails?.last4 || null;
    return {
      ...formatted,
      partner: partnerObj
        ? {
            id: partnerObj._id?.toString(),
            fullName: partnerObj.fullName || 'Delivery partner',
            bankVerificationStatus: partnerObj.bankDetails?.verificationStatus || 'UNVERIFIED',
            maskedAccountNumber: maskedLast4 ? `XXXXXX${maskedLast4}` : null,
            ifsc: row.bankIfsc || partnerObj.bankDetails?.ifsc || null,
          }
        : null,
      auditLog: row.auditLog ?? [],
    };
  });

  return {
    payouts,
    totals,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total: totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / safeLimit)),
    },
  };
}

export async function adminRetryPayout({ orderId, adminUserId, reason = '' }, now = new Date()) {
  const cleanReason = String(reason ?? '').trim();
  if (!cleanReason) {
    throw new AppError('An admin reason is required to retry a payout.', {
      statusCode: 400,
      code: 'ADMIN_REASON_REQUIRED',
    });
  }

  const { PartnerPayout } = await import('../models/partner-payout.model.js');
  const { PAYOUT_STATUS } = await import('../constants/payout.constants.js');
  const { processPendingPayouts } = await import('./payout.service.js');

  const updated = await PartnerPayout.findOneAndUpdate(
    { orderId, status: PAYOUT_STATUS.FAILED },
    {
      $set: {
        status: PAYOUT_STATUS.PENDING,
        failureReason: null,
        nextRetryAt: null,
      },
      $push: {
        auditLog: {
          action: 'ADMIN_PAYOUT_RETRIED',
          actor: `ADMIN:${adminUserId}`,
          reason: cleanReason,
          at: now,
        },
      },
    },
    { returnDocument: 'after' },
  );

  if (!updated) {
    throw new AppError('No FAILED payout found for this order.', {
      statusCode: 404,
      code: 'PAYOUT_NOT_FAILED',
    });
  }

  await processPendingPayouts(now);
  return (await PartnerPayout.findOne({ orderId })) || updated;
}
