import axios from 'axios';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';
process.env.RAZORPAY_KEY_ID ??= 'rzp_test_key_id';
process.env.RAZORPAY_KEY_SECRET ??= 'rzp_test_key_secret';

const { env } = await import('../../src/config/env.js');
const { ORDER_STATUS } = await import('../../src/constants/order.constants.js');
const { PAYMENT_PROVIDER, PAYMENT_STATUS } = await import('../../src/constants/payment.constants.js');
const { Notification } = await import('../../src/models/notification.model.js');
const { Order } = await import('../../src/models/order.model.js');
const { Partner } = await import('../../src/models/partner.model.js');
const { PartnerEarning } = await import('../../src/models/partner-earning.model.js');
const { PartnerPayout } = await import('../../src/models/partner-payout.model.js');
const { Payment } = await import('../../src/models/payment.model.js');
const { User } = await import('../../src/models/user.model.js');
const { WalletTransaction } = await import('../../src/models/wallet-transaction.model.js');
const { reportActualFoodPrice, submitPaymentProof } = await import('../../src/services/delivery.service.js');
const {
  applyDifferenceRefundChoice,
  disputeCompletedOrderAmount,
  expireDueDifferenceRefundChoices,
} = await import('../../src/services/difference-refund.service.js');

function makeSessionStub() {
  return {
    async withTransaction(fn) {
      return fn();
    },
    async endSession() {},
  };
}

describe('Lower food price refund & customer choice', () => {
  const originals = {
    startSession: mongoose.startSession,
    axiosPost: axios.post,
    orderFindById: Order.findById,
    orderFindOne: Order.findOne,
    orderFindOneAndUpdate: Order.findOneAndUpdate,
    orderUpdateOne: Order.updateOne,
    orderFind: Order.find,
    paymentFind: Payment.find,
    paymentFindOne: Payment.findOne,
    paymentUpdateOne: Payment.updateOne,
    partnerFindById: Partner.findById,
    earningUpdateOne: PartnerEarning.updateOne,
    payoutUpdateOne: PartnerPayout.updateOne,
    walletFindOne: WalletTransaction.findOne,
    walletCreate: WalletTransaction.create,
    walletAggregate: WalletTransaction.aggregate,
    notifCreate: Notification.create,
    userFindById: User.findById,
    tipFlag: env.features.enableRiderTipRefundChoice,
  };

  let notifications = [];

  beforeEach(() => {
    notifications = [];
    mongoose.startSession = async () => makeSessionStub();
    Notification.create = async (doc) => {
      notifications.push(doc);
      return { _id: `notif_${notifications.length}`, ...doc };
    };
    User.findById = () => ({ select: () => ({ lean: async () => ({ email: 'c@example.com' }) }) });
  });

  afterEach(() => {
    mongoose.startSession = originals.startSession;
    axios.post = originals.axiosPost;
    Order.findById = originals.orderFindById;
    Order.findOne = originals.orderFindOne;
    Order.findOneAndUpdate = originals.orderFindOneAndUpdate;
    Order.updateOne = originals.orderUpdateOne;
    Order.find = originals.orderFind;
    Payment.find = originals.paymentFind;
    Payment.findOne = originals.paymentFindOne;
    Payment.updateOne = originals.paymentUpdateOne;
    Partner.findById = originals.partnerFindById;
    PartnerEarning.updateOne = originals.earningUpdateOne;
    PartnerPayout.updateOne = originals.payoutUpdateOne;
    WalletTransaction.findOne = originals.walletFindOne;
    WalletTransaction.create = originals.walletCreate;
    WalletTransaction.aggregate = originals.walletAggregate;
    Notification.create = originals.notifCreate;
    User.findById = originals.userFindById;
    env.features.enableRiderTipRefundChoice = originals.tipFlag;
  });

  test('submitPaymentProof requires paymentProofAssetId after quote', async () => {
    Partner.findById = () => ({
      session: async () => ({ _id: 'partner_1', userId: 'u_partner', activeOrderId: 'order_1' }),
    });
    Order.findOne = () => ({
      session: async () => ({
        _id: 'order_1',
        customerId: 'u_cust',
        assignedPartnerId: 'partner_1',
        status: ORDER_STATUS.PARTNER_TO_PICKUP,
        pricing: { estimatedFoodCostPaise: 100000 },
        priceAdjustment: { status: 'AUTO_DECREASED', quotePaise: 90000, quotedAt: new Date() },
      }),
    });

    await expect(
      submitPaymentProof({
        partnerId: 'partner_1',
        amountPaidPaise: 90000,
        paymentProofAssetId: null,
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_PROOF_REQUIRED', statusCode: 422 });
  });

  test('REFUND_TO_ORIGINAL creates one partial Razorpay refund and is idempotent on duplicate choice', async () => {
    const orderDoc = {
      _id: '65f000000000000000000001',
      customerId: '65f000000000000000000002',
      status: ORDER_STATUS.COMPLETED,
      pricing: { estimatedCustomerTotalPaise: 105000, finalCustomerTotalPaise: 95000 },
      priceAdjustment: {
        status: 'AUTO_DECREASED',
        refundDuePaise: 10000,
        refundChoice: 'NONE',
        refundedOrCreditedPaise: 0,
      },
    };
    const paymentDoc = {
      _id: '65f000000000000000000010',
      orderId: orderDoc._id,
      customerId: orderDoc.customerId,
      provider: PAYMENT_PROVIDER.RAZORPAY,
      status: PAYMENT_STATUS.CONFIRMED,
      amountPaise: 105000,
      walletAppliedPaise: 0,
      providerPaymentId: 'pay_rzp_123',
      refundedAmountPaise: 0,
    };

    let razorpayCalls = 0;
    axios.post = async (url, body) => {
      if (String(url).includes('razorpay.com')) {
        razorpayCalls += 1;
        return { data: { id: 'rfnd_partial_1', amount: body.amount, status: 'processed' } };
      }
      throw new Error('Non-razorpay HTTP call mocked in test');
    };

    Order.findById = async () => orderDoc;
    Order.findOneAndUpdate = async (filter, update) => {
      if (orderDoc.priceAdjustment.refundChoice !== filter['priceAdjustment.refundChoice']) {
        return null;
      }
      orderDoc.priceAdjustment.refundChoice = update.$set['priceAdjustment.refundChoice'];
      orderDoc.priceAdjustment.refundChoiceAt = update.$set['priceAdjustment.refundChoiceAt'];
      return orderDoc;
    };
    Order.updateOne = async (_filter, update) => {
      if (update.$set?.['priceAdjustment.refundedOrCreditedPaise'] != null) {
        orderDoc.priceAdjustment.refundedOrCreditedPaise = update.$set['priceAdjustment.refundedOrCreditedPaise'];
      }
      return { modifiedCount: 1 };
    };
    Payment.find = () => ({ lean: async () => [paymentDoc] });
    Payment.findOne = () => ({ sort: async () => paymentDoc });
    const { Payment: PaymentModel } = await import('../../src/models/payment.model.js');
    const origPFAU = PaymentModel.findOneAndUpdate;
    PaymentModel.findOneAndUpdate = async (_f, update) => {
      Object.assign(paymentDoc, update.$set);
      return paymentDoc;
    };

    try {
      const first = await applyDifferenceRefundChoice({
        orderId: orderDoc._id,
        customerId: orderDoc.customerId,
        method: 'REFUND_TO_ORIGINAL',
      });
      const second = await applyDifferenceRefundChoice({
        orderId: orderDoc._id,
        customerId: orderDoc.customerId,
        method: 'REFUND_TO_ORIGINAL',
      });

      expect(first.alreadyProcessed).toBe(false);
      expect(first.amountPaise).toBe(10000);
      expect(second.alreadyProcessed).toBe(true);
      expect(razorpayCalls).toBe(1);
      expect(orderDoc.priceAdjustment.refundedOrCreditedPaise).toBe(10000);
    } finally {
      PaymentModel.findOneAndUpdate = origPFAU;
    }
  });

  test('WALLET_CREDIT credits WalletTransaction once and updates balance', async () => {
    const orderDoc = {
      _id: '65f000000000000000000021',
      customerId: '65f000000000000000000022',
      status: ORDER_STATUS.COMPLETED,
      pricing: { estimatedCustomerTotalPaise: 105000, finalCustomerTotalPaise: 95000 },
      priceAdjustment: {
        status: 'AUTO_DECREASED',
        refundDuePaise: 10000,
        refundChoice: 'NONE',
        refundedOrCreditedPaise: 0,
      },
    };
    const walletRows = [];

    Order.findById = async () => orderDoc;
    Order.findOneAndUpdate = async (filter, update) => {
      if (orderDoc.priceAdjustment.refundChoice !== filter['priceAdjustment.refundChoice']) return null;
      orderDoc.priceAdjustment.refundChoice = update.$set['priceAdjustment.refundChoice'];
      return orderDoc;
    };
    Order.updateOne = async (_f, update) => {
      if (update.$set?.['priceAdjustment.refundedOrCreditedPaise'] != null) {
        orderDoc.priceAdjustment.refundedOrCreditedPaise = update.$set['priceAdjustment.refundedOrCreditedPaise'];
      }
      return { modifiedCount: 1 };
    };
    Payment.find = () => ({
      lean: async () => [{ status: PAYMENT_STATUS.CONFIRMED, amountPaise: 105000, walletAppliedPaise: 0 }],
    });
    WalletTransaction.findOne = ({ orderId, reason }) => ({
      session: async () => walletRows.find((r) => r.orderId === orderId && r.reason === reason) ?? null,
    });
    WalletTransaction.create = async (docs) => {
      walletRows.push(...docs);
      return docs;
    };
    WalletTransaction.aggregate = () => {
      const credits = walletRows.reduce((s, r) => s + (r.type === 'CREDIT' ? r.amountPaise : 0), 0);
      const debits = walletRows.reduce((s, r) => s + (r.type === 'DEBIT' ? r.amountPaise : 0), 0);
      const res = [{ _id: null, credits, debits }];
      return { session: () => Promise.resolve(res), then: (fn) => Promise.resolve(res).then(fn) };
    };

    const res = await applyDifferenceRefundChoice({
      orderId: orderDoc._id,
      customerId: orderDoc.customerId,
      method: 'WALLET_CREDIT',
    });
    expect(res.alreadyProcessed).toBe(false);
    expect(res.balancePaise).toBe(10000);
    expect(walletRows).toHaveLength(1);
  });

  test('TIP_PARTNER is gated behind enableRiderTipRefundChoice flag', async () => {
    env.features.enableRiderTipRefundChoice = false;
    await expect(
      applyDifferenceRefundChoice({
        orderId: '65f000000000000000000031',
        customerId: '65f000000000000000000032',
        method: 'TIP_PARTNER',
      }),
    ).rejects.toMatchObject({ code: 'TIP_REFUND_DISABLED', statusCode: 403 });

    env.features.enableRiderTipRefundChoice = true;
    const orderDoc = {
      _id: '65f000000000000000000031',
      customerId: '65f000000000000000000032',
      status: ORDER_STATUS.COMPLETED,
      pricing: { estimatedCustomerTotalPaise: 105000, finalCustomerTotalPaise: 95000 },
      priceAdjustment: {
        status: 'AUTO_DECREASED',
        refundDuePaise: 10000,
        refundChoice: 'NONE',
        refundedOrCreditedPaise: 0,
      },
    };
    let tipAdded = 0;
    Order.findById = async () => orderDoc;
    Order.findOneAndUpdate = async (filter, update) => {
      if (orderDoc.priceAdjustment.refundChoice !== filter['priceAdjustment.refundChoice']) return null;
      orderDoc.priceAdjustment.refundChoice = update.$set['priceAdjustment.refundChoice'];
      return orderDoc;
    };
    Order.updateOne = async () => ({ modifiedCount: 1 });
    Payment.find = () => ({
      lean: async () => [{ status: PAYMENT_STATUS.CONFIRMED, amountPaise: 105000, walletAppliedPaise: 0 }],
    });
    PartnerEarning.updateOne = async (_f, update) => {
      tipAdded += update.$inc.tipPaise;
      return { modifiedCount: 1 };
    };
    PartnerPayout.updateOne = async () => ({ modifiedCount: 1 });

    const tipRes = await applyDifferenceRefundChoice({
      orderId: orderDoc._id,
      customerId: orderDoc.customerId,
      method: 'TIP_PARTNER',
    });
    expect(tipRes.method).toBe('TIP_PARTNER');
    expect(tipAdded).toBe(10000);
  });

  test('Razorpay failure sets REFUND_FAILED, flags ADMIN_REVIEW_REQUIRED, and notifies customer', async () => {
    const orderDoc = {
      _id: '65f000000000000000000041',
      customerId: '65f000000000000000000042',
      status: ORDER_STATUS.COMPLETED,
      pricing: { estimatedCustomerTotalPaise: 105000, finalCustomerTotalPaise: 95000 },
      priceAdjustment: {
        status: 'AUTO_DECREASED',
        refundDuePaise: 10000,
        refundChoice: 'NONE',
        refundedOrCreditedPaise: 0,
      },
    };
    const paymentDoc = {
      _id: '65f000000000000000000043',
      orderId: orderDoc._id,
      provider: PAYMENT_PROVIDER.RAZORPAY,
      status: PAYMENT_STATUS.CONFIRMED,
      amountPaise: 105000,
      walletAppliedPaise: 0,
      providerPaymentId: 'pay_rzp_fail',
      refundedAmountPaise: 0,
    };

    axios.post = async () => {
      throw new Error('Razorpay gateway error');
    };
    Order.findById = async () => orderDoc;
    Order.findOneAndUpdate = async () => orderDoc;
    Order.updateOne = async (_f, update) => {
      if (update.$set?.status) orderDoc.status = update.$set.status;
      return { modifiedCount: 1 };
    };
    Payment.find = () => ({ lean: async () => [paymentDoc] });
    Payment.findOne = () => ({ sort: async () => paymentDoc });
    Payment.updateOne = async (_f, update) => {
      Object.assign(paymentDoc, update.$set);
      return { modifiedCount: 1 };
    };

    const res = await applyDifferenceRefundChoice({
      orderId: orderDoc._id,
      customerId: orderDoc.customerId,
      method: 'REFUND_TO_ORIGINAL',
      retryBackoffMs: 0,
    });

    expect(res.failed).toBe(true);
    expect(paymentDoc.status).toBe(PAYMENT_STATUS.REFUND_FAILED);
    expect(orderDoc.status).toBe(ORDER_STATUS.ADMIN_REVIEW_REQUIRED);
    expect(notifications.some((n) => n.body.includes('We are still working on your Rs 100.00 refund'))).toBe(true);
  });

  test('48h expiry job auto-applies REFUND_TO_ORIGINAL and dispute works within 24h', async () => {
    const expiredOrder = {
      _id: '65f000000000000000000051',
      customerId: '65f000000000000000000052',
      status: ORDER_STATUS.COMPLETED,
      pricing: { estimatedCustomerTotalPaise: 105000, finalCustomerTotalPaise: 95000 },
      priceAdjustment: {
        status: 'AUTO_DECREASED',
        refundDuePaise: 10000,
        refundChoice: 'NONE',
        refundedOrCreditedPaise: 0,
        refundChoiceExpiresAt: new Date(Date.now() - 1000),
      },
      timeline: { completedAt: new Date() },
    };

    Order.find = () => ({ lean: async () => [expiredOrder] });
    Order.findById = async () => expiredOrder;
    Order.findOneAndUpdate = async (filter, update) => {
      if (expiredOrder.priceAdjustment.refundChoice === 'NONE' && filter['priceAdjustment.refundChoice'] === 'NONE') {
        expiredOrder.priceAdjustment.refundChoice = update.$set['priceAdjustment.refundChoice'];
        return expiredOrder;
      }
      if (filter.status === ORDER_STATUS.COMPLETED && update.$set?.status === ORDER_STATUS.ADMIN_REVIEW_REQUIRED) {
        expiredOrder.status = ORDER_STATUS.ADMIN_REVIEW_REQUIRED;
        expiredOrder.priceAdjustment.disputedAt = update.$set['priceAdjustment.disputedAt'];
        return expiredOrder;
      }
      return null;
    };
    Order.updateOne = async () => ({ modifiedCount: 1 });
    Payment.find = () => ({
      lean: async () => [
        {
          _id: 'p_w',
          provider: PAYMENT_PROVIDER.WALLET,
          status: PAYMENT_STATUS.CONFIRMED,
          amountPaise: 0,
          walletAppliedPaise: 105000,
        },
      ],
    });
    Payment.findOne = () => ({
      sort: async () => ({
        _id: 'p_w',
        provider: PAYMENT_PROVIDER.WALLET,
        status: PAYMENT_STATUS.CONFIRMED,
        amountPaise: 0,
        walletAppliedPaise: 105000,
      }),
    });
    WalletTransaction.findOne = () => ({ session: async () => null });
    WalletTransaction.create = async (docs) => docs;
    WalletTransaction.aggregate = () => {
      const res = [{ _id: null, credits: 10000, debits: 0 }];
      return { session: () => Promise.resolve(res), then: (fn) => Promise.resolve(res).then(fn) };
    };

    const expired = await expireDueDifferenceRefundChoices();
    expect(expired).toHaveLength(1);
    expect(expired[0].ok).toBe(true);
    expect(expiredOrder.priceAdjustment.refundChoice).toBe('REFUND_TO_ORIGINAL');

    const dispute = await disputeCompletedOrderAmount({
      orderId: expiredOrder._id,
      customerId: expiredOrder.customerId,
      reason: 'Food quantity did not match receipt',
    });
    expect(dispute.alreadyDisputed).toBe(false);
    expect(expiredOrder.status).toBe(ORDER_STATUS.ADMIN_REVIEW_REQUIRED);
  });
});
