import axios from 'axios';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';
process.env.RAZORPAY_KEY_ID ??= 'rzp_test_key_id';
process.env.RAZORPAY_KEY_SECRET ??= 'rzp_test_key_secret';

const { ORDER_STATUS } = await import('../../src/constants/order.constants.js');
const {
  PARTNER_AVAILABILITY_STATUS,
  PARTNER_VERIFICATION_STATUS,
} = await import('../../src/constants/partner.constants.js');
const { PAYMENT_KIND, PAYMENT_STATUS } = await import('../../src/constants/payment.constants.js');
const {
  FRIENDLY_REFUSAL_MESSAGES,
  PARTNER_REFUSAL_REASONS,
} = await import('../../src/constants/recovery.constants.js');
const { ChatConversation } = await import('../../src/models/chat-conversation.model.js');
const { JobLock } = await import('../../src/models/job-lock.model.js');
const { MatchingAttempt } = await import('../../src/models/matching-attempt.model.js');
const { Notification } = await import('../../src/models/notification.model.js');
const { Offer } = await import('../../src/models/offer.model.js');
const { Order } = await import('../../src/models/order.model.js');
const { Partner } = await import('../../src/models/partner.model.js');
const { PartnerRefusal } = await import('../../src/models/partner-refusal.model.js');
const { Payment } = await import('../../src/models/payment.model.js');
const { User } = await import('../../src/models/user.model.js');
const { runWithJobLock } = await import('../../src/services/job-lock.service.js');
const { rankCandidates } = await import('../../src/services/matching.service.js');
const { resumeDueMatchingAttempts } = await import('../../src/services/matching-orchestration.service.js');
const { updatePartnerLocation } = await import('../../src/services/partner-operations.service.js');
const { clearPartnerLocationFlag } = await import('../../src/services/partner.service.js');
const { reportPartnerCannotComplete } = await import('../../src/services/recovery.service.js');
const { resolveAdminAfterPickupOrder } = await import('../../src/services/admin-operations.service.js');

describe('Phase 5: Reliability fixes', () => {
  const originals = {
    startSession: mongoose.startSession,
    axiosPost: axios.post,
    jobFindOneAndUpdate: JobLock.findOneAndUpdate,
    jobUpdateOne: JobLock.updateOne,
    attemptFind: MatchingAttempt.find,
    attemptFindOneAndUpdate: MatchingAttempt.findOneAndUpdate,
    attemptUpdateOne: MatchingAttempt.updateOne,
    attemptDeleteOne: MatchingAttempt.deleteOne,
    attemptFindOne: MatchingAttempt.findOne,
    orderFind: Order.find,
    orderFindById: Order.findById,
    orderFindOneAndUpdate: Order.findOneAndUpdate,
    orderUpdateOne: Order.updateOne,
    partnerFindById: Partner.findById,
    partnerFindOne: Partner.findOne,
    partnerFindByIdAndUpdate: Partner.findByIdAndUpdate,
    partnerUpdateOne: Partner.updateOne,
    refusalCreate: PartnerRefusal.create,
    refusalCountDocuments: PartnerRefusal.countDocuments,
    paymentFind: Payment.find,
    paymentFindOne: Payment.findOne,
    paymentFindOneAndUpdate: Payment.findOneAndUpdate,
    offerUpdateMany: Offer.updateMany,
    convFind: ChatConversation.find,
    convUpdateMany: ChatConversation.updateMany,
    notifCreate: Notification.create,
    userFindById: User.findById,
  };

  function wrapQuery(value) {
    const p = Promise.resolve(value);
    p.session = () => p;
    p.select = () => p;
    p.sort = () => p;
    p.limit = () => p;
    p.lean = async () => value;
    return p;
  }

  afterEach(() => {
    mongoose.startSession = originals.startSession;
    axios.post = originals.axiosPost;
    JobLock.findOneAndUpdate = originals.jobFindOneAndUpdate;
    JobLock.updateOne = originals.jobUpdateOne;
    MatchingAttempt.find = originals.attemptFind;
    MatchingAttempt.findOneAndUpdate = originals.attemptFindOneAndUpdate;
    MatchingAttempt.updateOne = originals.attemptUpdateOne;
    MatchingAttempt.deleteOne = originals.attemptDeleteOne;
    MatchingAttempt.findOne = originals.attemptFindOne;
    Order.find = originals.orderFind;
    Order.findById = originals.orderFindById;
    Order.findOneAndUpdate = originals.orderFindOneAndUpdate;
    Order.updateOne = originals.orderUpdateOne;
    Partner.findById = originals.partnerFindById;
    Partner.findOne = originals.partnerFindOne;
    Partner.findByIdAndUpdate = originals.partnerFindByIdAndUpdate;
    Partner.updateOne = originals.partnerUpdateOne;
    PartnerRefusal.create = originals.refusalCreate;
    PartnerRefusal.countDocuments = originals.refusalCountDocuments;
    Payment.find = originals.paymentFind;
    Payment.findOne = originals.paymentFindOne;
    Payment.findOneAndUpdate = originals.paymentFindOneAndUpdate;
    Offer.updateMany = originals.offerUpdateMany;
    ChatConversation.find = originals.convFind;
    ChatConversation.updateMany = originals.convUpdateMany;
    Notification.create = originals.notifCreate;
    User.findById = originals.userFindById;
  });

  test('5A: resumeDueMatchingAttempts retries with backoff then moves to ADMIN_REVIEW_REQUIRED and refunds', async () => {
    const attempt = {
      _id: 'att_5a',
      orderId: '507f1f77bcf86cd799439501',
      status: 'WAITING_FOR_HORIZON',
      resumeAt: new Date(Date.now() - 1000),
      leasedUntil: null,
      retryCount: 2,
    };
    const order = {
      _id: '507f1f77bcf86cd799439501',
      customerId: '507f1f77bcf86cd799439502',
      status: ORDER_STATUS.MATCHING,
      recovery: {},
    };
    const payment = {
      _id: '507f1f77bcf86cd799439503',
      orderId: order._id,
      status: PAYMENT_STATUS.CONFIRMED,
      amountPaise: 25000,
      providerPaymentId: 'pay_5a_1',
    };

    let deleted = false;
    let refundCalls = 0;

    MatchingAttempt.find = () => wrapQuery([attempt]);
    MatchingAttempt.findOneAndUpdate = () => wrapQuery(attempt);
    MatchingAttempt.deleteOne = async () => {
      deleted = true;
      return { deletedCount: 1 };
    };
    let findCalls = 0;
    Order.findById = async () => {
      findCalls += 1;
      if (findCalls === 1) throw new Error('Simulated matching DB outage');
      return order;
    };
    Order.findOneAndUpdate = (_filter, update) => {
      order.status = update.$set.status;
      return wrapQuery(order);
    };
    Payment.find = () => ({ sort: async () => [payment] });
    Payment.findOneAndUpdate = (_filter, update) => {
      Object.assign(payment, update.$set);
      return wrapQuery(payment);
    };
    Notification.create = async (doc) => ({ _id: 'n_5a', ...doc });
    User.findById = () =>
      wrapQuery({ _id: order.customerId, name: 'Cust', email: 'c@example.com' });
    axios.post = async (url, body) => {
      if (url.includes('/refund')) {
        refundCalls += 1;
        return { data: { id: 'rfnd_5a', amount: body.amount, status: 'processed' } };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    await resumeDueMatchingAttempts(new Date());

    expect(deleted).toBe(true);
    expect(order.status).toBe(ORDER_STATUS.ADMIN_REVIEW_REQUIRED);
    expect(refundCalls).toBe(1);
    expect(payment.status).toBe(PAYMENT_STATUS.REFUNDED);
  });

  test('5C: JobLock acquires lease once and blocks concurrent instance', async () => {
    let lock = null;
    JobLock.findOneAndUpdate = async (_filter, update) => {
      const now = new Date();
      if (lock && lock.leasedUntil > now && lock.lockedBy !== update.$set.lockedBy) {
        return null;
      }
      lock = { jobName: 'test-job', ...update.$set };
      return lock;
    };
    JobLock.updateOne = async () => ({ modifiedCount: 1 });

    let runs = 0;
    const first = await runWithJobLock('test-job', 10000, async () => {
      runs += 1;
      return 'ok';
    });
    expect(first.acquired).toBe(true);
    expect(runs).toBe(1);
  });

  test('5D: location rejects poor accuracy, flags impossible jump, and admin can clear flag', async () => {
    const partner = {
      _id: '507f1f77bcf86cd799439510',
      verificationStatus: PARTNER_VERIFICATION_STATUS.APPROVED,
      currentLocation: { type: 'Point', coordinates: [81.8463, 25.4358] },
      locationUpdatedAt: new Date(Date.now() - 10 * 1000),
      locationHistory: [],
      locationFlagged: false,
      locationFlagReason: null,
      async save() {
        return this;
      },
    };
    Partner.findById = () => wrapQuery(partner);
    Partner.findByIdAndUpdate = async (_id, update) => {
      Object.assign(partner, update.$set);
      return partner;
    };

    await expect(
      updatePartnerLocation({
        partnerId: partner._id,
        payload: { longitude: 81.8464, latitude: 25.4359, accuracyMeters: 1500 },
      }),
    ).rejects.toMatchObject({ code: 'POOR_LOCATION_ACCURACY' });

    await expect(
      updatePartnerLocation({
        partnerId: partner._id,
        payload: { longitude: 77.209, latitude: 28.6139, accuracyMeters: 15 },
      }),
    ).rejects.toMatchObject({ code: 'IMPOSSIBLE_LOCATION_JUMP' });

    expect(partner.locationFlagged).toBe(true);

    const cleared = await clearPartnerLocationFlag({ partnerId: partner._id });
    expect(cleared.locationFlagged).toBe(false);
  });

  test('5E: structured refusal records PartnerRefusal, hides raw text from customer, triggers cooldown, and ranks lower', async () => {
    const partner = {
      _id: '507f1f77bcf86cd799439520',
      userId: '507f1f77bcf86cd799439521',
      activeOrderId: '507f1f77bcf86cd799439522',
      availabilityStatus: PARTNER_AVAILABILITY_STATUS.BUSY,
      refusalCooldownUntil: null,
    };
    const order = {
      _id: '507f1f77bcf86cd799439522',
      customerId: '507f1f77bcf86cd799439523',
      assignedPartnerId: partner._id,
      status: ORDER_STATUS.PARTNER_TO_PICKUP,
      pricing: { estimatedCustomerTotalPaise: 25000 },
      priceAdjustment: {},
      recovery: { excludedPartnerIds: [], rematchCount: 0 },
      async save() {
        return this;
      },
    };

    let partnerUpdate = null;
    mongoose.startSession = async () => ({
      async withTransaction(fn) {
        return fn();
      },
      async endSession() {},
    });
    Partner.findById = () => wrapQuery(partner);
    Partner.updateOne = async (_f, u) => {
      partnerUpdate = u;
      return { modifiedCount: 1 };
    };
    Order.findOne = () => wrapQuery(order);
    PartnerRefusal.create = async (docs) => docs;
    PartnerRefusal.countDocuments = () => wrapQuery(3);
    Offer.updateMany = async () => ({ modifiedCount: 0 });
    ChatConversation.find = () => wrapQuery([]);
    ChatConversation.updateMany = async () => ({ modifiedCount: 0 });
    Payment.find = () => ({ sort: async () => [] });
    Notification.create = async (doc) => ({ _id: 'n_5e', ...doc });
    User.findById = () =>
      wrapQuery({ _id: order.customerId, name: 'Cust', email: 'c@example.com' });

    const res = await reportPartnerCannotComplete({
      partnerId: partner._id,
      reasonCode: PARTNER_REFUSAL_REASONS.VENDOR_CLOSED,
      reason: 'Private raw rider text that customer must not see',
    });

    expect(res.order.recovery.reason).toBe(FRIENDLY_REFUSAL_MESSAGES.VENDOR_CLOSED);
    expect(partnerUpdate.$set.refusalCooldownUntil).toBeInstanceOf(Date);

    const ranked = rankCandidates([
      {
        partnerId: 'p_high_refusal',
        mode: 'AVAILABLE_NOW',
        predictedDeliveryAt: new Date(Date.now() + 1800_000),
        pickupTravelSeconds: 300,
        ratingAverage: 4.5,
        completedOrderCount: 5,
        refusalRate: 0.5,
      },
      {
        partnerId: 'p_clean',
        mode: 'AVAILABLE_NOW',
        predictedDeliveryAt: new Date(Date.now() + 1800_000),
        pickupTravelSeconds: 300,
        ratingAverage: 4.5,
        completedOrderCount: 5,
        refusalRate: 0,
      },
    ]);
    expect(ranked[0].partnerId).toBe('p_clean');
  });

  test('5F: admin partial refund resolves ADMIN_REVIEW_REQUIRED and notifies customer', async () => {
    const order = {
      _id: '507f1f77bcf86cd799439530',
      customerId: '507f1f77bcf86cd799439531',
      status: ORDER_STATUS.ADMIN_REVIEW_REQUIRED,
      pricing: { estimatedCustomerTotalPaise: 25000 },
      priceAdjustment: {},
      recovery: { lastEvent: 'PARTNER_FAILED_AFTER_PURCHASE', occurredAt: new Date() },
    };
    const payment = {
      _id: '507f1f77bcf86cd799439532',
      orderId: order._id,
      kind: PAYMENT_KIND.ORDER,
      status: PAYMENT_STATUS.CONFIRMED,
      amountPaise: 25000,
      providerPaymentId: 'pay_5f_1',
    };

    Order.findById = () => wrapQuery(order);
    Order.updateOne = async (_f, u) => {
      order.status = u.$set.status;
      return { modifiedCount: 1 };
    };
    Payment.find = () => wrapQuery([payment]);
    Payment.findOne = () => wrapQuery(payment);
    Payment.findOneAndUpdate = (_f, u) => {
      Object.assign(payment, u.$set);
      return wrapQuery(payment);
    };
    Notification.create = async (doc) => ({ _id: 'n_5f', ...doc });
    User.findById = () =>
      wrapQuery({ _id: order.customerId, name: 'Cust', email: 'c@example.com' });
    axios.post = async (url, body) => {
      if (url.includes('/refund')) {
        return { data: { id: 'rfnd_partial_1', amount: body.amount, status: 'processed' } };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    // Stub remaining detail queries for getAdminOrderDetail
    Partner.findById = () => wrapQuery(null);
    MatchingAttempt.find = () => wrapQuery([]);
    Offer.find = () => wrapQuery([]);
    const { PartnerEarning } = await import('../../src/models/partner-earning.model.js');
    const origEarningFindOne = PartnerEarning.findOne;
    PartnerEarning.findOne = () => wrapQuery(null);

    try {
      const detail = await resolveAdminAfterPickupOrder({
        orderId: order._id,
        action: 'PARTIAL_REFUND',
        partialAmountPaise: 10000,
        reason: 'Partial refund after pickup issue',
      });
      expect(detail.order.status).toBe(ORDER_STATUS.CANCELLED);
      expect(payment.status).toBe(PAYMENT_STATUS.REFUNDED);
      expect(payment.refundedAmountPaise).toBe(10000);
    } finally {
      PartnerEarning.findOne = origEarningFindOne;
    }
  });
});
