import { createHmac } from 'node:crypto';
import axios from 'axios';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';
process.env.RAZORPAY_KEY_ID ??= 'rzp_test_key_id';
process.env.RAZORPAY_KEY_SECRET ??= 'rzp_test_key_secret';

const { PRICE_ADJUSTMENT_STATUS, TOPUP_STATUS, TOPUP_TIMING_MODES } = await import(
  '../../src/constants/delivery.constants.js'
);
const { ORDER_STATUS } = await import('../../src/constants/order.constants.js');
const { UPLOAD_PURPOSE } = await import('../../src/constants/partner.constants.js');
const { PAYMENT_KIND, PAYMENT_STATUS } = await import('../../src/constants/payment.constants.js');
const { RECOVERY_EVENT } = await import('../../src/constants/recovery.constants.js');
const { Notification } = await import('../../src/models/notification.model.js');
const { MatchingAttempt } = await import('../../src/models/matching-attempt.model.js');
const { Offer } = await import('../../src/models/offer.model.js');
const { Order } = await import('../../src/models/order.model.js');
const { Partner } = await import('../../src/models/partner.model.js');
const { PartnerEarning } = await import('../../src/models/partner-earning.model.js');
const { PartnerPayout } = await import('../../src/models/partner-payout.model.js');
const { PartnerPriceMismatch } = await import('../../src/models/partner-price-mismatch.model.js');
const { Payment } = await import('../../src/models/payment.model.js');
const { UploadAsset } = await import('../../src/models/upload-asset.model.js');
const { User } = await import('../../src/models/user.model.js');
const { createDraftOrder } = await import('../../src/services/order.service.js');
const {
  confirmFoodPickup,
  reportTopupProblem,
  submitPaymentProof,
  submitPriceQuote,
} = await import('../../src/services/delivery.service.js');
const { resolveAdminTopupOrder } = await import('../../src/services/admin-operations.service.js');
const {
  createOrReuseTopupPayment,
  verifyAndConfirmPayment,
} = await import('../../src/services/payment.service.js');
const {
  expireDueTopupWindows,
  sendDueTopupReminders,
} = await import('../../src/services/topup-window.service.js');

function signPayment(orderId, paymentId) {
  return createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

function makeSessionStub() {
  return {
    async withTransaction(fn) {
      return fn();
    },
    async endSession() {},
  };
}

describe('Phase 3: Top-up window, fraud protection & mismatch tracking', () => {
  const originals = {
    startSession: mongoose.startSession,
    axiosPost: axios.post,
    orderFindOne: Order.findOne,
    orderFind: Order.find,
    orderFindById: Order.findById,
    orderFindOneAndUpdate: Order.findOneAndUpdate,
    orderUpdateOne: Order.updateOne,
    partnerFindById: Partner.findById,
    partnerUpdateOne: Partner.updateOne,
    payoutUpdateOne: PartnerPayout.updateOne,
    paymentCreate: Payment.create,
    paymentFindOne: Payment.findOne,
    paymentFindOneAndUpdate: Payment.findOneAndUpdate,
    paymentExists: Payment.exists,
    mismatchCreate: PartnerPriceMismatch.create,
    mismatchCount: PartnerPriceMismatch.countDocuments,
    uploadFindOne: UploadAsset.findOne,
    userFindById: User.findById,
    userUpdateOne: User.updateOne,
    notifCreate: Notification.create,
  };

  let orderDoc;
  let partnerDoc;
  let userDoc;
  let payments;
  let mismatchRows;
  let razorpayRefundCalls;

  beforeEach(() => {
    mongoose.startSession = async () => makeSessionStub();
    payments = [];
    mismatchRows = [];
    razorpayRefundCalls = 0;

    userDoc = {
      _id: '65f300000000000000000003',
      email: 'cust@example.com',
      orderingBlockedReason: null,
    };

    partnerDoc = {
      _id: '65f300000000000000000001',
      userId: '65f300000000000000000002',
      activeOrderId: '65f300000000000000000010',
      priceMismatchFlagged: false,
      priceIncreaseBlocked: false,
    };

    orderDoc = {
      _id: '65f300000000000000000010',
      customerId: userDoc._id,
      assignedPartnerId: partnerDoc._id,
      status: ORDER_STATUS.PARTNER_TO_PICKUP,
      pricing: {
        estimatedFoodCostPaise: 20000,
        customerDeliveryChargePaise: 4000,
        platformFeePaise: 1000,
        estimatedCustomerTotalPaise: 25000,
        finalCustomerTotalPaise: 25000,
      },
      priceAdjustment: {
        status: PRICE_ADJUSTMENT_STATUS.APPROVED,
        quotePaise: 30000,
        quotedAt: new Date(),
        approvedAt: new Date(),
        actualFoodCostPaise: 30000,
        differencePaise: 10000,
        differenceToPayPaise: 10000,
        topupStatus: TOPUP_STATUS.PENDING,
        refundedOrCreditedPaise: 0,
      },
      recovery: { excludedPartnerIds: [] },
      async save() {
        return this;
      },
    };

    axios.post = async (url, body) => {
      const target = String(url);
      if (target.includes('/orders')) {
        return { data: { id: 'order_rzp_topup_1', receipt: body.receipt } };
      }
      if (target.includes('/refund')) {
        razorpayRefundCalls += 1;
        return { data: { id: `rfnd_${razorpayRefundCalls}`, amount: body.amount, status: 'processed' } };
      }
      throw new Error('Mocked external HTTP');
    };

    Partner.findById = () => ({
      session: async () => partnerDoc,
      lean: async () => partnerDoc,
      then: (fn) => Promise.resolve(partnerDoc).then(fn),
    });
    Partner.updateOne = async (_f, update) => {
      if (update.$set) Object.assign(partnerDoc, update.$set);
      return { modifiedCount: 1 };
    };
    PartnerPayout.updateOne = async () => ({ modifiedCount: 1 });
    Order.findById = () => ({
      session: async () => orderDoc,
      lean: async () => orderDoc,
      select: () => ({ lean: async () => orderDoc, then: (fn) => Promise.resolve(orderDoc).then(fn) }),
      then: (fn) => Promise.resolve(orderDoc).then(fn),
    });
    Order.findOne = () => ({
      session: async () => orderDoc,
      then: (fn) => Promise.resolve(orderDoc).then(fn),
    });
    Order.find = () => ({
      sort: () => ({ limit: async () => [orderDoc] }),
    });
    Order.findOneAndUpdate = async (filter, update) => {
      if (filter['priceAdjustment.refundedOrCreditedPaise'] === 0 && orderDoc.priceAdjustment.refundedOrCreditedPaise !== 0) {
        return null;
      }
      if (filter['priceAdjustment.topupHalfwayReminderSentAt'] === null && orderDoc.priceAdjustment.topupHalfwayReminderSentAt != null) {
        return null;
      }
      if (update.$set) {
        for (const [k, v] of Object.entries(update.$set)) {
          if (k.startsWith('priceAdjustment.')) orderDoc.priceAdjustment[k.replace('priceAdjustment.', '')] = v;
          else if (k.startsWith('recovery.')) orderDoc.recovery[k.replace('recovery.', '')] = v;
          else if (k.startsWith('pricing.')) orderDoc.pricing[k.replace('pricing.', '')] = v;
          else orderDoc[k] = v;
        }
      }
      return orderDoc;
    };
    Order.updateOne = async (_f, update) => {
      if (update.$set) {
        for (const [k, v] of Object.entries(update.$set)) {
          if (k.startsWith('priceAdjustment.')) orderDoc.priceAdjustment[k.replace('priceAdjustment.', '')] = v;
          else orderDoc[k] = v;
        }
      }
      return { modifiedCount: 1 };
    };
    Payment.create = async (doc) => {
      const created = { _id: `pay_${payments.length + 1}`, ...doc };
      payments.push(created);
      return created;
    };
    Payment.findOne = (filter) => {
      let match = null;
      if (filter?.providerOrderId) {
        match = payments.find((p) => p.providerOrderId === filter.providerOrderId) ?? null;
      } else if (filter?._id) {
        match = payments.find((p) => p._id === filter._id) ?? null;
      } else if (filter?.activeAttempt) {
        match = payments.find((p) => p.activeAttempt && p.kind === filter.kind) ?? null;
      } else if (filter?.status === PAYMENT_STATUS.CONFIRMED) {
        match = payments.find((p) => p.status === PAYMENT_STATUS.CONFIRMED) ?? null;
      }
      return {
        session: async () => match,
        sort: () => ({ session: async () => match, then: (fn) => Promise.resolve(match).then(fn) }),
        then: (fn) => Promise.resolve(match).then(fn),
      };
    };
    Payment.findOneAndUpdate = async (filter, update) => {
      const target = payments.find((p) => (!filter._id || p._id === filter._id)) ?? payments[0];
      if (!target) return null;
      if (update.$set) Object.assign(target, update.$set);
      return target;
    };
    Payment.exists = async (filter) =>
      payments.some((p) => p.kind === filter.kind && p.status === filter.status);
    PartnerPriceMismatch.create = async (doc) => {
      mismatchRows.push(doc);
      return doc;
    };
    PartnerPriceMismatch.countDocuments = async () => mismatchRows.length;
    UploadAsset.findOne = (q) => ({
      session: async () => ({ _id: q._id, ownerUserId: q.ownerUserId, purpose: UPLOAD_PURPOSE.PAYMENT_PROOF }),
    });
    User.findById = () => ({
      select: () => ({ lean: async () => userDoc }),
    });
    User.updateOne = async (_f, update) => {
      if (update.$set) Object.assign(userDoc, update.$set);
      return { modifiedCount: 1 };
    };
    Notification.create = async (doc) => ({ _id: 'n_1', ...doc });
  });

  afterEach(() => {
    mongoose.startSession = originals.startSession;
    axios.post = originals.axiosPost;
    Order.findOne = originals.orderFindOne;
    Order.find = originals.orderFind;
    Order.findById = originals.orderFindById;
    Order.findOneAndUpdate = originals.orderFindOneAndUpdate;
    Order.updateOne = originals.orderUpdateOne;
    Partner.findById = originals.partnerFindById;
    Partner.updateOne = originals.partnerUpdateOne;
    PartnerPayout.updateOne = originals.payoutUpdateOne;
    Payment.create = originals.paymentCreate;
    Payment.findOne = originals.paymentFindOne;
    Payment.findOneAndUpdate = originals.paymentFindOneAndUpdate;
    Payment.exists = originals.paymentExists;
    PartnerPriceMismatch.create = originals.mismatchCreate;
    PartnerPriceMismatch.countDocuments = originals.mismatchCount;
    UploadAsset.findOne = originals.uploadFindOne;
    User.findById = originals.userFindById;
    User.updateOne = originals.userUpdateOne;
    Notification.create = originals.notifCreate;
  });

  test('AFTER_PROOF: proof -> AWAITING_CUSTOMER_TOPUP -> pickup blocked -> topup paid -> pickup succeeds', async () => {
    const proofed = await submitPaymentProof({
      partnerId: partnerDoc._id,
      amountPaidPaise: 28000,
      paymentProofAssetId: '65f300000000000000000099',
      topupTiming: TOPUP_TIMING_MODES.AFTER_PROOF,
    });

    expect(proofed.status).toBe(ORDER_STATUS.AWAITING_CUSTOMER_TOPUP);
    expect(proofed.priceAdjustment.differenceToPayPaise).toBe(8000);
    expect(proofed.priceAdjustment.topupStatus).toBe(TOPUP_STATUS.PENDING);

    await expect(confirmFoodPickup({ partnerId: partnerDoc._id })).rejects.toMatchObject({
      statusCode: 409,
    });

    const checkout = await createOrReuseTopupPayment({
      customerId: userDoc._id,
      orderId: orderDoc._id,
    });
    expect(checkout.checkout.amountPaise).toBe(8000);

    const verified = await verifyAndConfirmPayment({
      customerId: userDoc._id,
      orderId: orderDoc._id,
      providerOrderId: checkout.checkout.providerOrderId,
      providerPaymentId: 'pay_rzp_topup_1',
      providerSignature: signPayment(checkout.checkout.providerOrderId, 'pay_rzp_topup_1'),
    });
    expect(verified.orderStatus).toBe(ORDER_STATUS.PARTNER_TO_PICKUP);
    expect(orderDoc.priceAdjustment.topupStatus).toBe(TOPUP_STATUS.PAID);

    const picked = await confirmFoodPickup({ partnerId: partnerDoc._id });
    expect(picked.status).toBe(ORDER_STATUS.PICKED_UP);
  });

  test('AT_APPROVAL lower-proof refunds difference immediately and idempotently', async () => {
    payments.push({
      _id: 'pay_orig',
      orderId: orderDoc._id,
      customerId: userDoc._id,
      kind: PAYMENT_KIND.ORDER,
      status: PAYMENT_STATUS.CONFIRMED,
      amountPaise: 20000,
      providerPaymentId: 'pay_rzp_orig',
      refundedAmountPaise: 0,
    });

    await submitPaymentProof({
      partnerId: partnerDoc._id,
      amountPaidPaise: 24000,
      paymentProofAssetId: '65f300000000000000000099',
      topupTiming: TOPUP_TIMING_MODES.AT_APPROVAL,
    });
    // Repeat call should NOT refund a second time
    await submitPaymentProof({
      partnerId: partnerDoc._id,
      amountPaidPaise: 24000,
      paymentProofAssetId: '65f300000000000000000099',
      topupTiming: TOPUP_TIMING_MODES.AT_APPROVAL,
    });

    expect(razorpayRefundCalls).toBe(1);
    expect(orderDoc.priceAdjustment.refundedOrCreditedPaise).toBe(6000);
  });

  test('mismatch tracking ignores < Rs 20 and flags/blocks partner after 3 mismatches >= Rs 20', async () => {
    // Difference 1000 paise (< 2000) -> ignored
    await submitPaymentProof({
      partnerId: partnerDoc._id,
      amountPaidPaise: 29000,
      paymentProofAssetId: '65f300000000000000000099',
      topupTiming: TOPUP_TIMING_MODES.AFTER_PROOF,
    });
    expect(mismatchRows).toHaveLength(0);

    // 3 mismatches >= 2000 paise
    mismatchRows.push({ partnerId: partnerDoc._id }, { partnerId: partnerDoc._id });
    await submitPaymentProof({
      partnerId: partnerDoc._id,
      amountPaidPaise: 25000,
      paymentProofAssetId: '65f300000000000000000099',
      topupTiming: TOPUP_TIMING_MODES.AFTER_PROOF,
    });
    expect(mismatchRows).toHaveLength(3);
    expect(partnerDoc.priceMismatchFlagged).toBe(true);
    expect(partnerDoc.priceIncreaseBlocked).toBe(true);

    // Blocked from submitting new price-increase request
    orderDoc.status = ORDER_STATUS.PARTNER_TO_PICKUP;
    orderDoc.priceAdjustment.quotedAt = null;
    orderDoc.priceAdjustment.reportedAt = null;
    await expect(
      submitPriceQuote({ partnerId: partnerDoc._id, quotePaise: 25000 }),
    ).rejects.toMatchObject({ code: 'PARTNER_PRICE_INCREASE_BLOCKED', statusCode: 403 });
  });

  test('topup window reminders & expiry move order to ADMIN_REVIEW_REQUIRED and block new orders', async () => {
    orderDoc.status = ORDER_STATUS.AWAITING_CUSTOMER_TOPUP;
    orderDoc.priceAdjustment.topupStatus = TOPUP_STATUS.PENDING;
    orderDoc.priceAdjustment.topupPausedAt = null;
    orderDoc.priceAdjustment.topupDueAt = new Date(Date.now() + 5 * 60 * 1000); // within halfway window

    const reminded = await sendDueTopupReminders(new Date());
    expect(reminded.sent).toBe(1);
    expect(orderDoc.priceAdjustment.topupHalfwayReminderSentAt).toBeTruthy();

    // Now expire window
    orderDoc.priceAdjustment.topupDueAt = new Date(Date.now() - 1000);
    const expired = await expireDueTopupWindows(new Date());
    expect(expired.expired).toBe(1);
    expect(orderDoc.status).toBe(ORDER_STATUS.ADMIN_REVIEW_REQUIRED);
    expect(orderDoc.recovery.lastEvent).toBe(RECOVERY_EVENT.TOPUP_NOT_PAID);
    expect(orderDoc.recovery.foodReimbursementOnHold).toBe(true);
    expect(userDoc.orderingBlockedReason).toBeTruthy();

    await expect(
      createDraftOrder({ customerId: userDoc._id, payload: {} }),
    ).rejects.toMatchObject({ code: 'ORDERING_BLOCKED', statusCode: 403 });
  });

  test('report-problem pauses topup window and admin CONFIRM_AMOUNT resumes it', async () => {
    orderDoc.status = ORDER_STATUS.AWAITING_CUSTOMER_TOPUP;
    orderDoc.priceAdjustment.topupStatus = TOPUP_STATUS.PENDING;
    orderDoc.priceAdjustment.topupDueAt = new Date(Date.now() + 10 * 60 * 1000);

    const reported = await reportTopupProblem({
      customerId: userDoc._id,
      orderId: orderDoc._id,
      message: 'Receipt looks blurry',
    });
    expect(reported.status).toBe(ORDER_STATUS.ADMIN_REVIEW_REQUIRED);
    expect(orderDoc.priceAdjustment.topupPausedAt).toBeTruthy();

    const origPaymentFind = Payment.find;
    const origAttemptFind = MatchingAttempt.find;
    const origOfferFind = Offer.find;
    const origEarningFindOne = PartnerEarning.findOne;
    Payment.find = () => ({ sort: () => ({ lean: async () => payments }) });
    MatchingAttempt.find = () => ({ sort: () => ({ lean: async () => [] }) });
    Offer.find = () => ({ sort: () => ({ lean: async () => [] }) });
    PartnerEarning.findOne = () => ({ lean: async () => null });

    try {
      await resolveAdminTopupOrder({
        orderId: orderDoc._id,
        adminUserId: '65f300000000000000000099',
        action: 'CONFIRM_AMOUNT',
        reason: 'Verified receipt matches shop total',
      });
    } finally {
      Payment.find = origPaymentFind;
      MatchingAttempt.find = origAttemptFind;
      Offer.find = origOfferFind;
      PartnerEarning.findOne = origEarningFindOne;
    }
    expect(orderDoc.status).toBe(ORDER_STATUS.AWAITING_CUSTOMER_TOPUP);
    expect(orderDoc.priceAdjustment.topupPausedAt).toBeNull();
  });
});
