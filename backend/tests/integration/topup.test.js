import { createHmac } from 'node:crypto';
import axios from 'axios';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.TOPUP_TIMING = 'AT_APPROVAL';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';
process.env.RAZORPAY_KEY_ID ??= 'rzp_test_key_id';
process.env.RAZORPAY_KEY_SECRET ??= 'rzp_test_key_secret';
process.env.RAZORPAY_WEBHOOK_SECRET ??= 'rzp_test_webhook_secret';

const { PRICE_ADJUSTMENT_STATUS } = await import('../../src/constants/delivery.constants.js');
const { ORDER_STATUS } = await import('../../src/constants/order.constants.js');
const { PAYMENT_KIND, PAYMENT_STATUS } = await import('../../src/constants/payment.constants.js');
const { PARTNER_AVAILABILITY_STATUS } = await import('../../src/constants/partner.constants.js');
const { ChatConversation } = await import('../../src/models/chat-conversation.model.js');
const { MatchingAttempt } = await import('../../src/models/matching-attempt.model.js');
const { Notification } = await import('../../src/models/notification.model.js');
const { Offer } = await import('../../src/models/offer.model.js');
const { Order } = await import('../../src/models/order.model.js');
const { Partner } = await import('../../src/models/partner.model.js');
const { PartnerRefusal } = await import('../../src/models/partner-refusal.model.js');
const { Payment } = await import('../../src/models/payment.model.js');
const { Trip } = await import('../../src/models/trip.model.js');
const { User } = await import('../../src/models/user.model.js');
const { WebhookEvent } = await import('../../src/models/webhook-event.model.js');
const { confirmFoodPickup, resolveCustomerPriceDecision } = await import('../../src/services/delivery.service.js');
const { failTopupAndRejectPrice, getLatestCustomerPayment, verifyAndConfirmPayment } = await import('../../src/services/payment.service.js');
const { reportPartnerCannotComplete } = await import('../../src/services/recovery.service.js');
const { handleRazorpayWebhook } = await import('../../src/services/webhook.service.js');

function signPayment(providerOrderId, providerPaymentId) {
  return createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${providerOrderId}|${providerPaymentId}`)
    .digest('hex');
}

function signWebhook(rawBody) {
  return createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(rawBody)
    .digest('hex');
}

describe('Phase 3: Price increase top-up collection', () => {
  let state;
  const originals = {
    startSession: mongoose.startSession,
    axiosPost: axios.post,
    orderFindOne: Order.findOne,
    orderFindById: Order.findById,
    orderFindOneAndUpdate: Order.findOneAndUpdate,
    orderUpdateOne: Order.updateOne,
    paymentCreate: Payment.create,
    paymentFind: Payment.find,
    paymentFindOne: Payment.findOne,
    paymentFindOneAndUpdate: Payment.findOneAndUpdate,
    paymentUpdateOne: Payment.updateOne,
    paymentUpdateMany: Payment.updateMany,
    paymentExists: Payment.exists,
    conversationFind: ChatConversation.find,
    conversationUpdateMany: ChatConversation.updateMany,
    partnerFindById: Partner.findById,
    partnerFindOne: Partner.findOne,
    partnerFind: Partner.find,
    partnerUpdateOne: Partner.updateOne,
    refusalCreate: PartnerRefusal.create,
    refusalCountDocuments: PartnerRefusal.countDocuments,
    tripFind: Trip.find,
    offerUpdateMany: Offer.updateMany,
    attemptDeleteMany: MatchingAttempt.deleteMany,
    attemptCountDocuments: MatchingAttempt.countDocuments,
    attemptFindOne: MatchingAttempt.findOne,
    attemptFindById: MatchingAttempt.findById,
    attemptCreate: MatchingAttempt.create,
    attemptUpdateOne: MatchingAttempt.updateOne,
    attemptFindOneAndUpdate: MatchingAttempt.findOneAndUpdate,
    notifCreate: Notification.create,
    userFindById: User.findById,
    webhookCreate: WebhookEvent.create,
    webhookUpdateOne: WebhookEvent.updateOne,
  };

  function installInMemoryStore() {
    let seq = 1;
    state = {
      order: {
        _id: '507f1f77bcf86cd799439101',
        customerId: '507f1f77bcf86cd799439102',
        assignedPartnerId: '507f1f77bcf86cd799439103',
        status: ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED,
        deliveryType: 'ASAP',
        pickup: { type: 'Point', coordinates: [81.84, 25.43] },
        drop: { type: 'Point', coordinates: [81.85, 25.44] },
        pricing: {
          estimatedFoodCostPaise: 20000,
          customerDeliveryChargePaise: 4000,
          platformFeePaise: 1000,
          estimatedCustomerTotalPaise: 25000,
          finalCustomerTotalPaise: null,
        },
        priceAdjustment: {
          status: PRICE_ADJUSTMENT_STATUS.PENDING_CUSTOMER_APPROVAL,
          actualFoodCostPaise: 25000,
          differencePaise: 5000,
          reportedAt: new Date(),
          approvalExpiresAt: new Date(Date.now() + 5 * 60 * 1000),
          resolvedAt: null,
        },
        recovery: {
          lastEvent: 'NONE',
          excludedPartnerIds: [],
          rematchCount: 0,
        },
        async save() {
          return this;
        },
      },
      partner: {
        _id: '507f1f77bcf86cd799439103',
        userId: '507f1f77bcf86cd799439104',
        activeOrderId: '507f1f77bcf86cd799439101',
        availabilityStatus: PARTNER_AVAILABILITY_STATUS.BUSY,
        cancelledOrderCount: 0,
      },
      payments: [
        {
          _id: '507f1f77bcf86cd799439110',
          orderId: '507f1f77bcf86cd799439101',
          customerId: '507f1f77bcf86cd799439102',
          kind: PAYMENT_KIND.ORDER,
          provider: 'RAZORPAY',
          mode: 'TEST',
          currency: 'INR',
          status: PAYMENT_STATUS.CONFIRMED,
          activeAttempt: false,
          amountPaise: 25000,
          providerOrderId: 'order_orig_1',
          providerPaymentId: 'pay_orig_1',
          confirmedAt: new Date(),
        },
      ],
      razorpayOrderCalls: 0,
      razorpayRefundCalls: 0,
      seenWebhooks: new Set(),
    };

    mongoose.startSession = async () => ({
      async withTransaction(fn) {
        return fn();
      },
      async endSession() {},
    });

    axios.post = async (url, body) => {
      if (url.endsWith('/orders')) {
        state.razorpayOrderCalls += 1;
        return {
          data: {
            id: `order_topup_${state.razorpayOrderCalls}`,
            amount: body.amount,
            currency: 'INR',
            status: 'created',
            receipt: body.receipt,
          },
        };
      }
      if (url.includes('/refund')) {
        state.razorpayRefundCalls += 1;
        return {
          data: {
            id: `rfnd_topup_${state.razorpayRefundCalls}`,
            amount: body.amount,
            currency: 'INR',
            status: 'processed',
          },
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const wrapQuery = (value) => {
      const p = Promise.resolve(value);
      p.session = () => p;
      p.select = () => p;
      p.lean = async () => value;
      p.sort = () => p;
      return p;
    };

    Order.findOne = () => wrapQuery(state.order);
    Order.findById = () => wrapQuery(state.order);
    Order.findOneAndUpdate = (filter, update) => {
      if (filter.status && state.order.status !== filter.status) return wrapQuery(null);
      for (const [k, v] of Object.entries(update.$set ?? {})) {
        if (k.startsWith('priceAdjustment.')) {
          state.order.priceAdjustment[k.split('.')[1]] = v;
        } else if (k.startsWith('pricing.')) {
          state.order.pricing[k.split('.')[1]] = v;
        } else {
          state.order[k] = v;
        }
      }
      return wrapQuery(state.order);
    };
    Order.updateOne = async (filter, update) => {
      if (filter.status && state.order.status !== filter.status) return { modifiedCount: 0 };
      Object.assign(state.order, update.$set);
      return { modifiedCount: 1 };
    };

    Payment.create = async (doc) => {
      const created = {
        _id: `507f1f77bcf86cd7994392${String(seq++).padStart(2, '0')}`,
        ...doc,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      state.payments.push(created);
      return created;
    };
    Payment.find = (filter) => ({
      sort: async () =>
        state.payments.filter((p) => {
          if (filter.kind && typeof filter.kind === 'string' && p.kind !== filter.kind) return false;
          if (filter.kind?.$ne && p.kind === filter.kind.$ne) return false;
          if (filter.status && p.status !== filter.status) return false;
          return true;
        }),
    });
    Payment.findOne = (filter) => {
      const found = state.payments
        .slice()
        .reverse()
        .find((p) => {
          if (filter.kind && typeof filter.kind === 'string' && p.kind !== filter.kind) return false;
          if (filter.kind?.$ne && p.kind === filter.kind.$ne) return false;
          if (filter.activeAttempt !== undefined && p.activeAttempt !== filter.activeAttempt) {
            return false;
          }
          if (filter.providerOrderId && p.providerOrderId !== filter.providerOrderId) return false;
          if (filter.status?.$in && !filter.status.$in.includes(p.status)) return false;
          if (typeof filter.status === 'string' && p.status !== filter.status) return false;
          return true;
        });
      return wrapQuery(found ?? null);
    };
    Payment.findOneAndUpdate = (filter, update) => {
      const found = state.payments.find((p) => {
        if (filter._id && String(p._id) !== String(filter._id)) return false;
        if (filter.status && p.status !== filter.status) return false;
        if (filter.activeAttempt !== undefined && p.activeAttempt !== filter.activeAttempt) {
          return false;
        }
        return true;
      });
      if (!found) return wrapQuery(null);
      Object.assign(found, update.$set);
      return wrapQuery(found);
    };
    Payment.updateOne = async (filter, update) => {
      const found = state.payments.find((p) => String(p._id) === String(filter._id));
      if (!found) return { modifiedCount: 0 };
      Object.assign(found, update.$set);
      return { modifiedCount: 1 };
    };
    Payment.updateMany = async (filter, update) => {
      let modifiedCount = 0;
      for (const p of state.payments) {
        if (filter.kind && p.kind !== filter.kind) continue;
        if (filter.activeAttempt !== undefined && p.activeAttempt !== filter.activeAttempt) continue;
        if (filter.providerOrderId && p.providerOrderId !== filter.providerOrderId) continue;
        Object.assign(p, update.$set);
        modifiedCount += 1;
      }
      return { modifiedCount };
    };
    Payment.exists = async (filter) =>
      state.payments.some((p) => p.kind === filter.kind && p.status === filter.status)
        ? { _id: '1' }
        : null;

    ChatConversation.find = () => wrapQuery([]);
    ChatConversation.updateMany = async () => ({ modifiedCount: 0 });
    Notification.create = async (doc) => ({ _id: 'notif_topup_1', ...doc });
    PartnerRefusal.create = async (docs) => docs;
    PartnerRefusal.countDocuments = () => wrapQuery(1);
    Partner.findById = () => wrapQuery(state.partner);
    Partner.findOne = () => wrapQuery(state.partner);
    Partner.find = () => wrapQuery([]);
    Partner.updateOne = async (_filter, update) => {
      Object.assign(state.partner, update.$set);
      return { modifiedCount: 1 };
    };
    Trip.find = () => wrapQuery([]);
    Offer.updateMany = async () => ({ modifiedCount: 0 });
    MatchingAttempt.deleteMany = async () => ({ deletedCount: 0 });
    MatchingAttempt.countDocuments = async () => 0;
    MatchingAttempt.findOne = () => wrapQuery(null);
    MatchingAttempt.findById = () =>
      wrapQuery({
        _id: '507f1f77bcf86cd799439301',
        orderId: state.order._id,
        attemptNumber: 1,
        status: 'NO_CANDIDATES',
        candidates: [],
        offerReadyPartnerIds: [],
        rejectionSummary: {},
      });
    MatchingAttempt.create = async (doc) => ({
      _id: '507f1f77bcf86cd799439301',
      ...doc,
    });
    MatchingAttempt.updateOne = async () => ({ modifiedCount: 1 });
    MatchingAttempt.findOneAndUpdate = () =>
      wrapQuery({
        _id: '507f1f77bcf86cd799439301',
        orderId: state.order._id,
        status: 'NO_CANDIDATES',
      });
    User.findById = () => wrapQuery({ email: 'cust@example.com' });
    WebhookEvent.create = async ({ eventId }) => {
      if (state.seenWebhooks.has(eventId)) {
        const dup = new Error('dup');
        dup.code = 11000;
        throw dup;
      }
      state.seenWebhooks.add(eventId);
      return { eventId };
    };
    WebhookEvent.updateOne = async () => ({ modifiedCount: 1 });
  }

  beforeEach(() => {
    installInMemoryStore();
  });

  afterEach(() => {
    mongoose.startSession = originals.startSession;
    axios.post = originals.axiosPost;
    Order.findOne = originals.orderFindOne;
    Order.findById = originals.orderFindById;
    Order.findOneAndUpdate = originals.orderFindOneAndUpdate;
    Order.updateOne = originals.orderUpdateOne;
    Payment.create = originals.paymentCreate;
    Payment.find = originals.paymentFind;
    Payment.findOne = originals.paymentFindOne;
    Payment.findOneAndUpdate = originals.paymentFindOneAndUpdate;
    Payment.updateOne = originals.paymentUpdateOne;
    Payment.updateMany = originals.paymentUpdateMany;
    Payment.exists = originals.paymentExists;
    ChatConversation.find = originals.conversationFind;
    ChatConversation.updateMany = originals.conversationUpdateMany;
    Partner.findById = originals.partnerFindById;
    Partner.findOne = originals.partnerFindOne;
    Partner.find = originals.partnerFind;
    Partner.updateOne = originals.partnerUpdateOne;
    PartnerRefusal.create = originals.refusalCreate;
    PartnerRefusal.countDocuments = originals.refusalCountDocuments;
    Trip.find = originals.tripFind;
    Offer.updateMany = originals.offerUpdateMany;
    MatchingAttempt.deleteMany = originals.attemptDeleteMany;
    MatchingAttempt.countDocuments = originals.attemptCountDocuments;
    MatchingAttempt.findOne = originals.attemptFindOne;
    MatchingAttempt.findById = originals.attemptFindById;
    MatchingAttempt.create = originals.attemptCreate;
    MatchingAttempt.updateOne = originals.attemptUpdateOne;
    MatchingAttempt.findOneAndUpdate = originals.attemptFindOneAndUpdate;
    Notification.create = originals.notifCreate;
    User.findById = originals.userFindById;
    WebhookEvent.create = originals.webhookCreate;
    WebhookEvent.updateOne = originals.webhookUpdateOne;
  });

  test('approve -> pay top-up -> pickup succeeds, and duplicate approve clicks reuse one top-up', async () => {
    const res1 = await resolveCustomerPriceDecision({
      customerId: state.order.customerId,
      orderId: state.order._id,
      decision: 'APPROVE',
    });
    const res2 = await resolveCustomerPriceDecision({
      customerId: state.order.customerId,
      orderId: state.order._id,
      decision: 'APPROVE',
    });

    expect(state.razorpayOrderCalls).toBe(1);
    expect(res1.topup.checkout.providerOrderId).toBe(res2.topup.checkout.providerOrderId);
    expect(res1.topup.payment.kind).toBe(PAYMENT_KIND.TOPUP);
    expect(res1.topup.payment.amountPaise).toBe(5000);
    expect(state.order.status).toBe(ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED);

    const latestOrderPayment = await getLatestCustomerPayment({
      customerId: state.order.customerId,
      orderId: state.order._id,
    });
    expect(latestOrderPayment.kind).toBe(PAYMENT_KIND.ORDER);
    expect(latestOrderPayment.status).toBe(PAYMENT_STATUS.CONFIRMED);

    await expect(confirmFoodPickup({ partnerId: state.partner._id })).rejects.toMatchObject({
      statusCode: 409,
    });

    const providerOrderId = res1.topup.checkout.providerOrderId;
    const providerPaymentId = 'pay_topup_ok_1';
    const verified = await verifyAndConfirmPayment({
      customerId: state.order.customerId,
      orderId: state.order._id,
      providerOrderId,
      providerPaymentId,
      providerSignature: signPayment(providerOrderId, providerPaymentId),
    });

    expect(verified.orderStatus).toBe(ORDER_STATUS.PARTNER_TO_PICKUP);
    expect(state.order.status).toBe(ORDER_STATUS.PARTNER_TO_PICKUP);
    expect(state.order.pricing.finalCustomerTotalPaise).toBe(30000);

    const pickedUp = await confirmFoodPickup({ partnerId: state.partner._id });
    expect(pickedUp.status).toBe(ORDER_STATUS.PICKED_UP);
  });

  test('approve -> top-up payment fails -> treated as rejection and keeps original payment', async () => {
    const res = await resolveCustomerPriceDecision({
      customerId: state.order.customerId,
      orderId: state.order._id,
      decision: 'APPROVE',
    });

    await failTopupAndRejectPrice({
      customerId: state.order.customerId,
      orderId: state.order._id,
      providerOrderId: res.topup.checkout.providerOrderId,
      reason: 'Card declined',
    });

    expect(state.order.priceAdjustment.status).toBe(PRICE_ADJUSTMENT_STATUS.REJECTED);
    expect(state.partner.activeOrderId).toBeNull();
    expect(state.payments[0].status).toBe(PAYMENT_STATUS.CONFIRMED);
    expect(state.payments[1].status).toBe(PAYMENT_STATUS.FAILED);
  });

  test('approve -> pay top-up -> rider refuses -> refunds top-up immediately and keeps original payment', async () => {
    const res = await resolveCustomerPriceDecision({
      customerId: state.order.customerId,
      orderId: state.order._id,
      decision: 'APPROVE',
    });
    const providerOrderId = res.topup.checkout.providerOrderId;
    const providerPaymentId = 'pay_topup_refuse_1';
    await verifyAndConfirmPayment({
      customerId: state.order.customerId,
      orderId: state.order._id,
      providerOrderId,
      providerPaymentId,
      providerSignature: signPayment(providerOrderId, providerPaymentId),
    });

    await reportPartnerCannotComplete({
      partnerId: state.partner._id,
      reason: 'Vendor closed',
    }).catch((error) => {
      if (error.code !== 'REMATCH_START_FAILED') throw error;
    });

    expect(state.razorpayRefundCalls).toBe(1);
    expect(state.payments[0].status).toBe(PAYMENT_STATUS.CONFIRMED);
    expect(state.payments[1].status).toBe(PAYMENT_STATUS.REFUNDED);
    expect(state.payments[1].refundedAmountPaise).toBe(5000);
  });

  test('webhook-only confirmation confirms top-up and moves order to PARTNER_TO_PICKUP', async () => {
    const res = await resolveCustomerPriceDecision({
      customerId: state.order.customerId,
      orderId: state.order._id,
      decision: 'APPROVE',
    });

    const rawBody = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_topup_wh_1',
              order_id: res.topup.checkout.providerOrderId,
              amount: 5000,
            },
          },
        },
      }),
    );

    const wh = await handleRazorpayWebhook({
      rawBody,
      signature: signWebhook(rawBody),
      eventId: 'evt_topup_cap_1',
    });

    expect(wh.processed).toBe(true);
    expect(state.payments[1].status).toBe(PAYMENT_STATUS.CONFIRMED);
    expect(state.order.status).toBe(ORDER_STATUS.PARTNER_TO_PICKUP);
    expect(state.order.pricing.finalCustomerTotalPaise).toBe(30000);
  });
});
