import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';

const { PRICE_ADJUSTMENT_STATUS } = await import('../../src/constants/delivery.constants.js');
const { ORDER_STATUS } = await import('../../src/constants/order.constants.js');
const { UPLOAD_PURPOSE } = await import('../../src/constants/partner.constants.js');
const { RECOVERY_EVENT } = await import('../../src/constants/recovery.constants.js');
const { ChatConversation } = await import('../../src/models/chat-conversation.model.js');
const { Notification } = await import('../../src/models/notification.model.js');
const { Offer } = await import('../../src/models/offer.model.js');
const { Order } = await import('../../src/models/order.model.js');
const { Partner } = await import('../../src/models/partner.model.js');
const { PartnerPriceMismatch } = await import('../../src/models/partner-price-mismatch.model.js');
const { UploadAsset } = await import('../../src/models/upload-asset.model.js');
const { User } = await import('../../src/models/user.model.js');
const {
  confirmFoodPickup,
  expireDuePriceConfirmations,
  reportActualFoodPrice,
  resolveCustomerPriceDecision,
  submitPaymentProof,
  submitPriceQuote,
} = await import('../../src/services/delivery.service.js');
const { migrateInFlightOrderPriceAdjustment } = await import('../../src/utils/order-rules.js');

function makeSessionStub() {
  return {
    async withTransaction(fn) {
      return fn();
    },
    async endSession() {},
  };
}

describe('Phase 1: Quote vs Payment Proof split', () => {
  const originals = {
    startSession: mongoose.startSession,
    partnerFindById: Partner.findById,
    partnerUpdateOne: Partner.updateOne,
    mismatchCreate: PartnerPriceMismatch.create,
    mismatchCount: PartnerPriceMismatch.countDocuments,
    orderFindOne: Order.findOne,
    orderFind: Order.find,
    orderFindOneAndUpdate: Order.findOneAndUpdate,
    uploadFindOne: UploadAsset.findOne,
    offerUpdateMany: Offer.updateMany,
    convUpdateMany: ChatConversation.updateMany,
    convFind: ChatConversation.find,
    notifCreate: Notification.create,
    userFindById: User.findById,
  };

  let partnerDoc;
  let orderDoc;
  let offersCancelled = 0;

  beforeEach(() => {
    offersCancelled = 0;
    mongoose.startSession = async () => makeSessionStub();

    partnerDoc = {
      _id: '65f100000000000000000001',
      userId: '65f100000000000000000002',
      activeOrderId: '65f100000000000000000010',
      availabilityStatus: 'AVAILABLE_NOW',
    };

    orderDoc = {
      _id: '65f100000000000000000010',
      customerId: '65f100000000000000000003',
      assignedPartnerId: partnerDoc._id,
      status: ORDER_STATUS.PARTNER_TO_PICKUP,
      pricing: {
        estimatedFoodCostPaise: 20000,
        customerDeliveryChargePaise: 4000,
        platformFeePaise: 1000,
        estimatedCustomerTotalPaise: 25000,
        finalCustomerTotalPaise: null,
      },
      priceAdjustment: {
        status: PRICE_ADJUSTMENT_STATUS.NONE,
        actualFoodCostPaise: null,
        quotePaise: null,
        quotedAt: null,
        quoteAssetId: null,
        paymentProofAssetId: null,
        paymentProofSubmittedAt: null,
        amountPaidPaise: null,
        foodPurchaseCommitted: false,
        differencePaise: null,
        receiptAssetId: null,
        reportedAt: null,
        approvalExpiresAt: null,
        resolvedAt: null,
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
    PartnerPriceMismatch.create = async (doc) => doc;
    PartnerPriceMismatch.countDocuments = async () => 1;
    Order.findOne = () => ({
      session: async () => orderDoc,
      then: (fn) => Promise.resolve(orderDoc).then(fn),
    });
    Order.find = () => ({
      sort: () => ({ limit: async () => [orderDoc] }),
    });
    Order.findOneAndUpdate = async (_filter, update) => {
      if (update.$set) {
        for (const [key, val] of Object.entries(update.$set)) {
          if (key.startsWith('priceAdjustment.')) {
            orderDoc.priceAdjustment[key.replace('priceAdjustment.', '')] = val;
          } else if (key.startsWith('recovery.')) {
            orderDoc.recovery[key.replace('recovery.', '')] = val;
          } else {
            orderDoc[key] = val;
          }
        }
      }
      return orderDoc;
    };
    UploadAsset.findOne = (query) => ({
      session: async () => ({
        _id: query._id,
        ownerUserId: query.ownerUserId,
        purpose: UPLOAD_PURPOSE.PAYMENT_PROOF,
      }),
    });
    Offer.updateMany = async () => {
      offersCancelled += 1;
      return { modifiedCount: 1 };
    };
    ChatConversation.updateMany = async () => ({ modifiedCount: 1 });
    ChatConversation.find = () => ({ session: async () => [] });
    Notification.create = async (doc) => ({ _id: 'n_1', ...doc });
    User.findById = () => ({ select: () => ({ lean: async () => ({ email: 'c@example.com' }) }) });
  });

  afterEach(() => {
    mongoose.startSession = originals.startSession;
    Partner.findById = originals.partnerFindById;
    Partner.updateOne = originals.partnerUpdateOne;
    PartnerPriceMismatch.create = originals.mismatchCreate;
    PartnerPriceMismatch.countDocuments = originals.mismatchCount;
    Order.findOne = originals.orderFindOne;
    Order.find = originals.orderFind;
    Order.findOneAndUpdate = originals.orderFindOneAndUpdate;
    UploadAsset.findOne = originals.uploadFindOne;
    Offer.updateMany = originals.offerUpdateMany;
    ChatConversation.updateMany = originals.convUpdateMany;
    ChatConversation.find = originals.convFind;
    Notification.create = originals.notifCreate;
    User.findById = originals.userFindById;
  });

  test('lower price quote needs no approval and allows payment proof then pickup', async () => {
    const quoted = await submitPriceQuote({
      partnerId: partnerDoc._id,
      quotePaise: 18000,
      receiptAssetId: '65f100000000000000000099',
    });

    expect(quoted.status).toBe(ORDER_STATUS.PARTNER_TO_PICKUP);
    expect(quoted.priceAdjustment.status).toBe(PRICE_ADJUSTMENT_STATUS.AUTO_DECREASED);
    expect(quoted.priceAdjustment.quotePaise).toBe(18000);
    expect(quoted.priceAdjustment.foodPurchaseCommitted).toBe(false);

    // Pickup blocked before payment proof
    await expect(confirmFoodPickup({ partnerId: partnerDoc._id })).rejects.toMatchObject({
      code: 'PAYMENT_PROOF_REQUIRED',
      statusCode: 409,
    });

    const proofed = await submitPaymentProof({
      partnerId: partnerDoc._id,
      amountPaidPaise: 18000,
      paymentProofAssetId: '65f100000000000000000098',
    });
    expect(proofed.priceAdjustment.foodPurchaseCommitted).toBe(true);
    expect(proofed.priceAdjustment.paymentProofSubmittedAt).toBeTruthy();

    const pickedUp = await confirmFoodPickup({ partnerId: partnerDoc._id });
    expect(pickedUp.status).toBe(ORDER_STATUS.PICKED_UP);
  });

  test('higher price quote blocks payment proof until approved; paying above quote is rejected', async () => {
    await submitPriceQuote({
      partnerId: partnerDoc._id,
      quotePaise: 25000,
      receiptAssetId: '65f100000000000000000099',
    });

    expect(orderDoc.status).toBe(ORDER_STATUS.PRICE_CONFIRMATION_REQUIRED);

    await expect(
      submitPaymentProof({
        partnerId: partnerDoc._id,
        amountPaidPaise: 25000,
        paymentProofAssetId: '65f100000000000000000098',
      }),
    ).rejects.toMatchObject({ code: 'PRICE_APPROVAL_REQUIRED', statusCode: 409 });

    // Simulate customer approval completed
    orderDoc.status = ORDER_STATUS.PARTNER_TO_PICKUP;
    orderDoc.priceAdjustment.status = PRICE_ADJUSTMENT_STATUS.APPROVED;

    await expect(
      submitPaymentProof({
        partnerId: partnerDoc._id,
        amountPaidPaise: 26000,
        paymentProofAssetId: '65f100000000000000000098',
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_PROOF_AMOUNT_EXCEEDS_QUOTE', statusCode: 422 });

    // Paying less than approved quote is allowed and sets AUTO_DECREASED
    const proofed = await submitPaymentProof({
      partnerId: partnerDoc._id,
      amountPaidPaise: 19000,
      paymentProofAssetId: '65f100000000000000000098',
    });
    expect(proofed.priceAdjustment.status).toBe(PRICE_ADJUSTMENT_STATUS.AUTO_DECREASED);
    expect(proofed.priceAdjustment.amountPaidPaise).toBe(19000);
  });

  test('rejecting quote releases partner, records PRICE_REJECTED_BY_CUSTOMER, and enters rematch choice', async () => {
    await submitPriceQuote({
      partnerId: partnerDoc._id,
      quotePaise: 25000,
      receiptAssetId: '65f100000000000000000099',
    });

    const rejected = await resolveCustomerPriceDecision({
      customerId: orderDoc.customerId,
      orderId: orderDoc._id,
      decision: 'REJECT',
    });

    expect(rejected.order.status).toBe(ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION);
    expect(rejected.order.priceAdjustment.status).toBe(PRICE_ADJUSTMENT_STATUS.REJECTED);
    expect(rejected.order.recovery.lastEvent).toBe(RECOVERY_EVENT.PRICE_REJECTED_BY_CUSTOMER);
    expect(rejected.order.recovery.excludedPartnerIds).toContain(partnerDoc._id);
    expect(partnerDoc.activeOrderId).toBeNull();
    expect(offersCancelled).toBe(1);
  });

  test('timeout behaves as rejection (releases partner, enters rematch choice)', async () => {
    await submitPriceQuote({
      partnerId: partnerDoc._id,
      quotePaise: 25000,
      receiptAssetId: '65f100000000000000000099',
    });
    orderDoc.priceAdjustment.approvalExpiresAt = new Date(Date.now() - 5000);

    const { expired } = await expireDuePriceConfirmations(new Date());
    expect(expired).toBe(1);
    expect(orderDoc.status).toBe(ORDER_STATUS.AWAITING_CUSTOMER_REMATCH_DECISION);
    expect(orderDoc.priceAdjustment.status).toBe(PRICE_ADJUSTMENT_STATUS.TIMED_OUT);
    expect(partnerDoc.activeOrderId).toBeNull();
  });

  test('legacy reportActualFoodPrice endpoint and in-flight migration stay backward compatible', async () => {
    const legacy = await reportActualFoodPrice({
      partnerId: partnerDoc._id,
      actualFoodCostPaise: 20000,
      receiptAssetId: null,
    });
    expect(legacy.priceAdjustment.quotePaise).toBe(20000);

    const inFlight = migrateInFlightOrderPriceAdjustment({
      status: ORDER_STATUS.PICKED_UP,
      priceAdjustment: {
        actualFoodCostPaise: 20000,
        reportedAt: new Date(),
        receiptAssetId: '65f100000000000000000099',
      },
    });
    expect(inFlight.priceAdjustment.quotePaise).toBe(20000);
    expect(inFlight.priceAdjustment.foodPurchaseCommitted).toBe(true);
  });
});
