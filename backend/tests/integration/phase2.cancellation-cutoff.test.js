import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';

const { PRICE_ADJUSTMENT_STATUS } = await import('../../src/constants/delivery.constants.js');
const { ORDER_STATUS } = await import('../../src/constants/order.constants.js');
const { UPLOAD_PURPOSE } = await import('../../src/constants/partner.constants.js');
const { PARTNER_REFUSAL_REASONS, RECOVERY_EVENT } = await import('../../src/constants/recovery.constants.js');
const { ChatConversation } = await import('../../src/models/chat-conversation.model.js');
const { MatchingAttempt } = await import('../../src/models/matching-attempt.model.js');
const { Notification } = await import('../../src/models/notification.model.js');
const { Offer } = await import('../../src/models/offer.model.js');
const { Order } = await import('../../src/models/order.model.js');
const { Partner } = await import('../../src/models/partner.model.js');
const { PartnerPayout } = await import('../../src/models/partner-payout.model.js');
const { PartnerRefusal } = await import('../../src/models/partner-refusal.model.js');
const { Payment } = await import('../../src/models/payment.model.js');
const { UploadAsset } = await import('../../src/models/upload-asset.model.js');
const { User } = await import('../../src/models/user.model.js');
const { submitPaymentProof, resolveCustomerPriceDecision } = await import('../../src/services/delivery.service.js');
const { cancelCustomerOrder, reportPartnerCannotComplete } = await import('../../src/services/recovery.service.js');
const { getCustomerCancellationEligibility } = await import('../../src/utils/order-rules.js');

function makeSessionStub() {
  return {
    async withTransaction(fn) {
      return fn();
    },
    async endSession() {},
  };
}

describe('Phase 2: Cancellation cutoff & race protection', () => {
  const originals = {
    startSession: mongoose.startSession,
    orderFindOne: Order.findOne,
    orderFindOneAndUpdate: Order.findOneAndUpdate,
    orderFindById: Order.findById,
    partnerFindById: Partner.findById,
    partnerUpdateOne: Partner.updateOne,
    payoutUpdateOne: PartnerPayout.updateOne,
    refusalCreate: PartnerRefusal.create,
    refusalCount: PartnerRefusal.countDocuments,
    offerUpdateMany: Offer.updateMany,
    attemptDeleteMany: MatchingAttempt.deleteMany,
    convUpdateMany: ChatConversation.updateMany,
    convFind: ChatConversation.find,
    notifCreate: Notification.create,
    userFindById: User.findById,
    paymentFind: Payment.find,
    paymentFindOne: Payment.findOne,
    uploadFindOne: UploadAsset.findOne,
  };

  let partnerDoc;
  let orderDoc;

  beforeEach(() => {
    mongoose.startSession = async () => makeSessionStub();

    partnerDoc = {
      _id: '65f200000000000000000001',
      userId: '65f200000000000000000002',
      activeOrderId: '65f200000000000000000010',
      availabilityStatus: 'AVAILABLE_NOW',
    };

    orderDoc = {
      _id: '65f200000000000000000010',
      customerId: '65f200000000000000000003',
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
        status: PRICE_ADJUSTMENT_STATUS.NONE,
        actualFoodCostPaise: 20000,
        quotePaise: 20000,
        quotedAt: new Date(),
        paymentProofAssetId: null,
        paymentProofSubmittedAt: null,
        foodPurchaseCommitted: false,
      },
      recovery: { excludedPartnerIds: [] },
      async save() {
        return this;
      },
    };

    Partner.findById = () => ({
      session: async () => partnerDoc,
      then: (fn) => Promise.resolve(partnerDoc).then(fn),
    });
    Partner.updateOne = async (_f, update) => {
      if (update.$set) Object.assign(partnerDoc, update.$set);
      return { modifiedCount: 1 };
    };
    PartnerPayout.updateOne = async () => ({ modifiedCount: 1 });
    Order.findOne = () => ({
      session: async () => orderDoc,
      then: (fn) => Promise.resolve(orderDoc).then(fn),
    });
    Order.findById = async () => orderDoc;
    Order.findOneAndUpdate = async (filter, update) => {
      // Simulate MongoDB atomic filter check
      if (filter.status) {
        const allowed = Array.isArray(filter.status.$in) ? filter.status.$in : [filter.status];
        if (!allowed.includes(orderDoc.status)) return null;
      }
      if (filter['priceAdjustment.paymentProofSubmittedAt'] === null && orderDoc.priceAdjustment.paymentProofSubmittedAt != null) {
        return null;
      }
      if (filter['priceAdjustment.foodPurchaseCommitted']?.$ne === true && orderDoc.priceAdjustment.foodPurchaseCommitted === true) {
        return null;
      }
      if (update.$set) {
        for (const [key, val] of Object.entries(update.$set)) {
          if (key.startsWith('priceAdjustment.')) {
            orderDoc.priceAdjustment[key.replace('priceAdjustment.', '')] = val;
          } else if (key.startsWith('recovery.')) {
            orderDoc.recovery[key.replace('recovery.', '')] = val;
          } else if (key.startsWith('pricing.')) {
            orderDoc.pricing[key.replace('pricing.', '')] = val;
          } else {
            orderDoc[key] = val;
          }
        }
      }
      return orderDoc;
    };
    PartnerRefusal.create = async (docs) => docs;
    PartnerRefusal.countDocuments = () => ({ session: async () => 1 });
    Offer.updateMany = async () => ({ modifiedCount: 1 });
    MatchingAttempt.deleteMany = async () => ({ deletedCount: 0 });
    ChatConversation.updateMany = async () => ({ modifiedCount: 1 });
    ChatConversation.find = () => ({ session: async () => [] });
    Notification.create = async (doc) => ({ _id: 'n_1', ...doc });
    User.findById = () => ({ select: () => ({ lean: async () => ({ email: 'c@example.com' }) }) });
    Payment.find = () => ({ sort: async () => [] });
    Payment.findOne = () => ({ sort: async () => null });
    UploadAsset.findOne = (q) => ({
      session: async () => ({ _id: q._id, ownerUserId: q.ownerUserId, purpose: UPLOAD_PURPOSE.PAYMENT_PROOF }),
    });
  });

  afterEach(() => {
    mongoose.startSession = originals.startSession;
    Order.findOne = originals.orderFindOne;
    Order.findOneAndUpdate = originals.orderFindOneAndUpdate;
    Order.findById = originals.orderFindById;
    Partner.findById = originals.partnerFindById;
    Partner.updateOne = originals.partnerUpdateOne;
    PartnerPayout.updateOne = originals.payoutUpdateOne;
    PartnerRefusal.create = originals.refusalCreate;
    PartnerRefusal.countDocuments = originals.refusalCount;
    Offer.updateMany = originals.offerUpdateMany;
    MatchingAttempt.deleteMany = originals.attemptDeleteMany;
    ChatConversation.updateMany = originals.convUpdateMany;
    ChatConversation.find = originals.convFind;
    Notification.create = originals.notifCreate;
    User.findById = originals.userFindById;
    Payment.find = originals.paymentFind;
    Payment.findOne = originals.paymentFindOne;
    UploadAsset.findOne = originals.uploadFindOne;
  });

  test('cancellable flag matches server rules across statuses', () => {
    expect(getCustomerCancellationEligibility({ status: ORDER_STATUS.DRAFT }).cancellable).toBe(true);
    expect(getCustomerCancellationEligibility({ status: ORDER_STATUS.PARTNER_TO_PICKUP }).cancellable).toBe(true);
    expect(getCustomerCancellationEligibility({ status: ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED }).cancellable).toBe(false);
    expect(
      getCustomerCancellationEligibility({
        status: ORDER_STATUS.PARTNER_TO_PICKUP,
        priceAdjustment: { paymentProofSubmittedAt: new Date() },
      }).cancellable,
    ).toBe(false);
    expect(getCustomerCancellationEligibility({ status: ORDER_STATUS.PICKED_UP }).cancellable).toBe(false);
  });

  test('cancel allowed before payment proof, blocked with 409 after payment proof and PICKED_UP', async () => {
    // Allowed before proof
    const cancelled = await cancelCustomerOrder({
      customerId: orderDoc.customerId,
      orderId: orderDoc._id,
      reason: 'Changed my mind',
    });
    expect(cancelled.status).toBe(ORDER_STATUS.CANCELLED);

    // Blocked after payment proof
    orderDoc.status = ORDER_STATUS.PARTNER_TO_PICKUP;
    orderDoc.priceAdjustment.paymentProofSubmittedAt = new Date();
    orderDoc.priceAdjustment.foodPurchaseCommitted = true;

    await expect(
      cancelCustomerOrder({
        customerId: orderDoc.customerId,
        orderId: orderDoc._id,
        reason: 'Too late',
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'CANCELLATION_AFTER_PURCHASE_REQUIRES_REVIEW',
    });

    // Blocked at PICKED_UP
    orderDoc.status = ORDER_STATUS.PICKED_UP;
    await expect(
      cancelCustomerOrder({
        customerId: orderDoc.customerId,
        orderId: orderDoc._id,
        reason: 'Too late',
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'CANCELLATION_AFTER_PURCHASE_REQUIRES_REVIEW',
    });
  });

  test('race: customer cancel and partner payment proof at same instant — only one wins', async () => {
    const [cancelOutcome, proofOutcome] = await Promise.allSettled([
      cancelCustomerOrder({
        customerId: orderDoc.customerId,
        orderId: orderDoc._id,
        reason: 'Race cancel',
      }),
      submitPaymentProof({
        partnerId: partnerDoc._id,
        amountPaidPaise: 20000,
        paymentProofAssetId: '65f200000000000000000099',
      }),
    ]);

    const fulfilledCount = [cancelOutcome, proofOutcome].filter((r) => r.status === 'fulfilled').length;
    const rejectedCount = [cancelOutcome, proofOutcome].filter((r) => r.status === 'rejected').length;
    expect(fulfilledCount).toBe(1);
    expect(rejectedCount).toBe(1);
  });

  test('partner failure after payment proof goes to ADMIN_REVIEW_REQUIRED with foodReimbursementOnHold', async () => {
    orderDoc.priceAdjustment.paymentProofSubmittedAt = new Date();
    orderDoc.priceAdjustment.foodPurchaseCommitted = true;

    const result = await reportPartnerCannotComplete({
      partnerId: partnerDoc._id,
      reasonCode: PARTNER_REFUSAL_REASONS.VEHICLE_ISSUE,
      reason: 'Bike broke down after paying shop',
    });

    expect(result.rematching).toBe(false);
    expect(result.order.status).toBe(ORDER_STATUS.ADMIN_REVIEW_REQUIRED);
    expect(result.order.recovery.lastEvent).toBe(RECOVERY_EVENT.PARTNER_FAILED_AFTER_PURCHASE);
    expect(result.order.recovery.foodReimbursementOnHold).toBe(true);
    expect(partnerDoc.activeOrderId).toBeNull();
  });

  test('cancel blocked with CANCELLATION_AFTER_APPROVAL after approvedAt and race between cancel vs approve', async () => {
    orderDoc.status = ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED;
    orderDoc.priceAdjustment.status = PRICE_ADJUSTMENT_STATUS.PENDING_CUSTOMER_APPROVAL;
    orderDoc.priceAdjustment.quotePaise = 25000;
    orderDoc.priceAdjustment.differencePaise = 5000;
    orderDoc.priceAdjustment.approvalExpiresAt = new Date(Date.now() + 60000);
    orderDoc.priceAdjustment.approvedAt = null;

    const [cancelOutcome, approveOutcome] = await Promise.allSettled([
      cancelCustomerOrder({
        customerId: orderDoc.customerId,
        orderId: orderDoc._id,
        reason: 'Race cancel vs approve',
      }),
      resolveCustomerPriceDecision({
        customerId: orderDoc.customerId,
        orderId: orderDoc._id,
        decision: 'APPROVE',
      }),
    ]);

    const fulfilled = [cancelOutcome, approveOutcome].filter((r) => r.status === 'fulfilled');
    const rejected = [cancelOutcome, approveOutcome].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    // Explicitly verify CANCELLATION_AFTER_APPROVAL when approvedAt is set
    orderDoc.status = ORDER_STATUS.PARTNER_TO_PICKUP;
    orderDoc.priceAdjustment.approvedAt = new Date();
    orderDoc.priceAdjustment.paymentProofSubmittedAt = null;
    orderDoc.priceAdjustment.foodPurchaseCommitted = false;

    await expect(
      cancelCustomerOrder({
        customerId: orderDoc.customerId,
        orderId: orderDoc._id,
        reason: 'Cancel after approval',
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'CANCELLATION_AFTER_APPROVAL',
    });
  });

  test('AFTER_PROOF payment proof transitions higher-price order to AWAITING_CUSTOMER_TOPUP', async () => {
    orderDoc.status = ORDER_STATUS.PARTNER_TO_PICKUP;
    orderDoc.priceAdjustment.status = PRICE_ADJUSTMENT_STATUS.APPROVED;
    orderDoc.priceAdjustment.quotePaise = 25000;
    orderDoc.priceAdjustment.approvedAt = new Date();
    orderDoc.priceAdjustment.paymentProofSubmittedAt = null;

    const proofed = await submitPaymentProof({
      partnerId: partnerDoc._id,
      amountPaidPaise: 24000,
      paymentProofAssetId: '65f200000000000000000099',
    });

    expect(proofed.status).toBe(ORDER_STATUS.AWAITING_CUSTOMER_TOPUP);
    expect(proofed.priceAdjustment.amountPaidPaise).toBe(24000);
    expect(proofed.priceAdjustment.differenceToPayPaise).toBe(4000);
    expect(proofed.priceAdjustment.topupStatus).toBe('PENDING');
  });
});
