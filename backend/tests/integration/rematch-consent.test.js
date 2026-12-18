import axios from 'axios';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';
process.env.RAZORPAY_KEY_ID ??= 'rzp_test_key_id';
process.env.RAZORPAY_KEY_SECRET ??= 'rzp_test_key_secret';

const { ORDER_STATUS } = await import('../../src/constants/order.constants.js');
const { PARTNER_AVAILABILITY_STATUS } = await import('../../src/constants/partner.constants.js');
const { PAYMENT_KIND, PAYMENT_STATUS } = await import('../../src/constants/payment.constants.js');
const { RECOVERY_EVENT } = await import('../../src/constants/recovery.constants.js');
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
const { removeExcludedRecoveryCandidates } = await import('../../src/services/matching-orchestration.service.js');
const {
  expireDueRematchDecisions,
  reportPartnerCannotComplete,
  resolveCustomerRematchDecision,
} = await import('../../src/services/recovery.service.js');

describe('Phase 4: Rider refusal with customer consent & notifications', () => {
  let state;
  const originals = {
    startSession: mongoose.startSession,
    axiosPost: axios.post,
    orderFind: Order.find,
    orderFindOne: Order.findOne,
    orderFindById: Order.findById,
    orderFindOneAndUpdate: Order.findOneAndUpdate,
    orderUpdateOne: Order.updateOne,
    partnerFindById: Partner.findById,
    partnerFind: Partner.find,
    partnerUpdateOne: Partner.updateOne,
    refusalCreate: PartnerRefusal.create,
    refusalCountDocuments: PartnerRefusal.countDocuments,
    paymentFind: Payment.find,
    paymentFindOne: Payment.findOne,
    paymentFindOneAndUpdate: Payment.findOneAndUpdate,
    paymentExists: Payment.exists,
    offerUpdateMany: Offer.updateMany,
    attemptDeleteMany: MatchingAttempt.deleteMany,
    attemptCountDocuments: MatchingAttempt.countDocuments,
    attemptFindOne: MatchingAttempt.findOne,
    attemptFindById: MatchingAttempt.findById,
    attemptCreate: MatchingAttempt.create,
    attemptUpdateOne: MatchingAttempt.updateOne,
    attemptFindOneAndUpdate: MatchingAttempt.findOneAndUpdate,
    tripFind: Trip.find,
    convFind: ChatConversation.find,
    convUpdateMany: ChatConversation.updateMany,
    notifCreate: Notification.create,
    userFindById: User.findById,
  };

  function wrapQuery(value) {
    const p = Promise.resolve(value);
    p.session = () => p;
    p.select = () => p;
    p.limit = () => p;
    p.sort = () => p;
    p.lean = async () => value;
    return p;
  }

  beforeEach(() => {
    state = {
      order: {
        _id: '507f1f77bcf86cd799439401',
        customerId: '507f1f77bcf86cd799439402',
        assignedPartnerId: '507f1f77bcf86cd799439403',
        assignedTripId: null,
        status: ORDER_STATUS.PARTNER_TO_PICKUP,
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
        priceAdjustment: { status: 'NONE' },
        recovery: {
          lastEvent: RECOVERY_EVENT.NONE,
          excludedPartnerIds: [],
          rematchCount: 0,
          rematchDecisionExpiresAt: null,
        },
        async save() {
          return this;
        },
      },
      partner: {
        _id: '507f1f77bcf86cd799439403',
        userId: '507f1f77bcf86cd799439404',
        activeOrderId: '507f1f77bcf86cd799439401',
        availabilityStatus: PARTNER_AVAILABILITY_STATUS.BUSY,
        cancelledOrderCount: 0,
      },
      payments: [
        {
          _id: '507f1f77bcf86cd799439410',
          orderId: '507f1f77bcf86cd799439401',
          customerId: '507f1f77bcf86cd799439402',
          kind: PAYMENT_KIND.ORDER,
          status: PAYMENT_STATUS.CONFIRMED,
          amountPaise: 25000,
          providerPaymentId: 'pay_phase4_1',
          providerRefundId: null,
          refundedAmountPaise: 0,
        },
      ],
      notifications: [],
      attempts: [],
      refundCalls: 0,
    };

    mongoose.startSession = async () => ({
      async withTransaction(fn) {
        return fn();
      },
      async endSession() {},
    });

    axios.post = async (url, body) => {
      if (url.includes('/refund')) {
        state.refundCalls += 1;
        return {
          data: {
            id: `rfnd_p4_${state.refundCalls}`,
            amount: body.amount,
            currency: 'INR',
            status: 'processed',
          },
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    Order.find = (filter) => {
      const matches =
        (!filter.status || state.order.status === filter.status) &&
        (!filter['recovery.rematchDecisionExpiresAt']?.$lte ||
          (state.order.recovery.rematchDecisionExpiresAt &&
            state.order.recovery.rematchDecisionExpiresAt <=
              filter['recovery.rematchDecisionExpiresAt'].$lte))
          ? [state.order]
          : [];
      return wrapQuery(matches);
    };
    Order.findOne = () => wrapQuery(state.order);
    Order.findById = () => wrapQuery(state.order);
    Order.findOneAndUpdate = (filter, update) => {
      if (filter.status && state.order.status !== filter.status) return wrapQuery(null);
      for (const [k, v] of Object.entries(update.$set ?? {})) {
        if (k.startsWith('recovery.')) {
          state.order.recovery[k.split('.')[1]] = v;
        } else {
          state.order[k] = v;
        }
      }
      return wrapQuery(state.order);
    };
    Order.updateOne = async (_filter, update) => {
      Object.assign(state.order, update.$set);
      return { modifiedCount: 1 };
    };

    Partner.findById = () => wrapQuery(state.partner);
    Partner.find = () => wrapQuery([]);
    Partner.updateOne = async (_filter, update) => {
      Object.assign(state.partner, update.$set);
      return { modifiedCount: 1 };
    };

    Payment.find = (filter) => ({
      sort: async () =>
        state.payments.filter((p) => {
          if (filter.kind && p.kind !== filter.kind) return false;
          if (filter.status && p.status !== filter.status) return false;
          return true;
        }),
    });
    Payment.findOne = (filter) => {
      const found = state.payments.find((p) => {
        if (filter.status && p.status !== filter.status) return false;
        return true;
      });
      return wrapQuery(found ?? null);
    };
    Payment.findOneAndUpdate = (filter, update) => {
      const found = state.payments.find(
        (p) => String(p._id) === String(filter._id) && p.status === filter.status,
      );
      if (!found) return wrapQuery(null);
      Object.assign(found, update.$set);
      return wrapQuery(found);
    };
    Payment.exists = async (filter) =>
      state.payments.some((p) => p.status === filter.status) ? { _id: '1' } : null;

    Offer.updateMany = async () => ({ modifiedCount: 0 });
    MatchingAttempt.deleteMany = async () => ({ deletedCount: 0 });
    MatchingAttempt.countDocuments = async () => state.attempts.length;
    MatchingAttempt.findOne = () => wrapQuery(null);
    MatchingAttempt.create = async (doc) => {
      const created = { _id: '507f1f77bcf86cd799439499', ...doc };
      state.attempts.push(created);
      return created;
    };
    MatchingAttempt.updateOne = async () => ({ modifiedCount: 1 });
    MatchingAttempt.findOneAndUpdate = () =>
      wrapQuery({ _id: '507f1f77bcf86cd799439499', status: 'NO_CANDIDATES' });
    MatchingAttempt.findById = () =>
      wrapQuery({
        _id: '507f1f77bcf86cd799439499',
        orderId: state.order._id,
        attemptNumber: 1,
        status: 'NO_CANDIDATES',
        candidates: [],
        offerReadyPartnerIds: [],
        rejectionSummary: {},
      });
    Trip.find = () => wrapQuery([]);
    ChatConversation.find = () => wrapQuery([]);
    ChatConversation.updateMany = async () => ({ modifiedCount: 0 });
    Notification.create = async (doc) => {
      const n = { _id: `notif_${state.notifications.length + 1}`, ...doc };
      state.notifications.push(n);
      return n;
    };
    PartnerRefusal.create = async (docs) => docs;
    PartnerRefusal.countDocuments = () => wrapQuery(1);
    User.findById = () => wrapQuery({ email: 'cust@example.com' });
  });

  afterEach(() => {
    mongoose.startSession = originals.startSession;
    axios.post = originals.axiosPost;
    Order.find = originals.orderFind;
    Order.findOne = originals.orderFindOne;
    Order.findById = originals.orderFindById;
    Order.findOneAndUpdate = originals.orderFindOneAndUpdate;
    Order.updateOne = originals.orderUpdateOne;
    Partner.findById = originals.partnerFindById;
    Partner.find = originals.partnerFind;
    Partner.updateOne = originals.partnerUpdateOne;
    PartnerRefusal.create = originals.refusalCreate;
    PartnerRefusal.countDocuments = originals.refusalCountDocuments;
    Payment.find = originals.paymentFind;
    Payment.findOne = originals.paymentFindOne;
    Payment.findOneAndUpdate = originals.paymentFindOneAndUpdate;
    Payment.exists = originals.paymentExists;
    Offer.updateMany = originals.offerUpdateMany;
    MatchingAttempt.deleteMany = originals.attemptDeleteMany;
    MatchingAttempt.countDocuments = originals.attemptCountDocuments;
    MatchingAttempt.findOne = originals.attemptFindOne;
    MatchingAttempt.findById = originals.attemptFindById;
    MatchingAttempt.create = originals.attemptCreate;
    MatchingAttempt.updateOne = originals.attemptUpdateOne;
    MatchingAttempt.findOneAndUpdate = originals.attemptFindOneAndUpdate;
    Trip.find = originals.tripFind;
    ChatConversation.find = originals.convFind;
    ChatConversation.updateMany = originals.convUpdateMany;
    Notification.create = originals.notifCreate;
    User.findById = originals.userFindById;
  });

  test('partner refusal sets AWAITING_CUSTOMER_REMATCH_DECISION, does not auto-match, and notifies customer', async () => {
    const result = await reportPartnerCannotComplete({
      partnerId: state.partner._id,
      reason: 'Bike breakdown',
    });

    expect(result.order.status).toBe(ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION);
    expect(state.attempts).toHaveLength(0);
    expect(state.partner.activeOrderId).toBeNull();
    expect(state.order.recovery.excludedPartnerIds).toContain(state.partner._id);
    expect(state.notifications.some((n) => n.type === 'PARTNER_REFUSED_REMATCH_DECISION')).toBe(
      true,
    );
  });

  test('REMATCH keeps one Payment, preserves excluded partner, and double submit is idempotent', async () => {
    state.order.deliveryType = 'SCHEDULED';
    state.order.deliveryWindowStart = new Date(Date.now() + 3 * 60 * 60 * 1000);
    await reportPartnerCannotComplete({
      partnerId: state.partner._id,
      reason: 'Bike breakdown',
    });

    const first = await resolveCustomerRematchDecision({
      customerId: state.order.customerId,
      orderId: state.order._id,
      decision: 'REMATCH',
    });
    expect(first.idempotent).toBe(false);
    expect(state.payments).toHaveLength(1);
    expect(state.payments[0].status).toBe(PAYMENT_STATUS.CONFIRMED);
    expect(state.order.recovery.excludedPartnerIds).toContain(state.partner._id);

    const second = await resolveCustomerRematchDecision({
      customerId: state.order.customerId,
      orderId: state.order._id,
      decision: 'REMATCH',
    });
    expect(second.idempotent).toBe(true);
    expect(state.payments).toHaveLength(1);
  });

  test('CANCEL decision cancels order and refunds payment', async () => {
    await reportPartnerCannotComplete({
      partnerId: state.partner._id,
      reason: 'Vendor busy',
    });

    const res = await resolveCustomerRematchDecision({
      customerId: state.order.customerId,
      orderId: state.order._id,
      decision: 'CANCEL',
    });

    expect(res.order.status).toBe(ORDER_STATUS.CANCELLED);
    expect(state.refundCalls).toBe(1);
    expect(state.payments[0].status).toBe(PAYMENT_STATUS.REFUNDED);

    const replay = await resolveCustomerRematchDecision({
      customerId: state.order.customerId,
      orderId: state.order._id,
      decision: 'CANCEL',
    });
    expect(replay.idempotent).toBe(true);
    expect(state.refundCalls).toBe(1);
  });

  test('rematch decision timeout auto-cancels and refunds', async () => {
    await reportPartnerCannotComplete({
      partnerId: state.partner._id,
      reason: 'Emergency',
    });
    state.order.recovery.rematchDecisionExpiresAt = new Date(Date.now() - 1000);

    const expiredCount = await expireDueRematchDecisions(new Date());
    expect(expiredCount).toBe(1);
    expect(state.order.status).toBe(ORDER_STATUS.CANCELLED);
    expect(state.order.recovery.lastEvent).toBe(RECOVERY_EVENT.REMATCH_EXPIRED);
    expect(state.refundCalls).toBe(1);
  });

  test('excluded partner is filtered out and all-excluded case sets MATCHING_FAILED and refunds', async () => {
    state.order.status = ORDER_STATUS.MATCHING;
    state.order.recovery.excludedPartnerIds = [state.partner._id];

    const attempt = {
      _id: '507f1f77bcf86cd799439498',
      status: 'CANDIDATES_READY',
      candidates: [{ partnerId: state.partner._id, rankPosition: 1 }],
      offerReadyPartnerIds: [state.partner._id],
      rejectionSummary: {},
    };

    const updatedAttempt = await removeExcludedRecoveryCandidates(state.order, attempt);
    expect(updatedAttempt.status).toBe('NO_CANDIDATES');
    expect(state.order.status).toBe(ORDER_STATUS.MATCHING_FAILED);
    expect(state.refundCalls).toBe(1);
  });
});
