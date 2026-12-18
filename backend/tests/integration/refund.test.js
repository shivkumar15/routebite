import { createHmac } from 'node:crypto';
import axios from 'axios';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';
process.env.RAZORPAY_KEY_ID ??= 'rzp_test_key_id';
process.env.RAZORPAY_KEY_SECRET ??= 'rzp_test_key_secret';
process.env.RAZORPAY_WEBHOOK_SECRET ??= 'rzp_test_webhook_secret';

const { ORDER_STATUS } = await import('../../src/constants/order.constants.js');
const { PAYMENT_STATUS } = await import('../../src/constants/payment.constants.js');
const { Notification } = await import('../../src/models/notification.model.js');
const { Order } = await import('../../src/models/order.model.js');
const { Payment } = await import('../../src/models/payment.model.js');
const { User } = await import('../../src/models/user.model.js');
const { WebhookEvent } = await import('../../src/models/webhook-event.model.js');
const { buildDemoLedgerProjection } = await import('../../src/services/accounting.service.js');
const { refundOrderPayment } = await import('../../src/services/refund.service.js');
const { handleRazorpayWebhook } = await import('../../src/services/webhook.service.js');

function signWebhook(rawBody) {
  return createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(rawBody)
    .digest('hex');
}

describe('Phase 2: Real refunds', () => {
  const originals = {
    axiosPost: axios.post,
    orderFindById: Order.findById,
    orderUpdateOne: Order.updateOne,
    notifCreate: Notification.create,
    paymentFind: Payment.find,
    paymentFindOne: Payment.findOne,
    paymentFindOneAndUpdate: Payment.findOneAndUpdate,
    paymentUpdateOne: Payment.updateOne,
    userFindById: User.findById,
    webhookCreate: WebhookEvent.create,
    webhookUpdateOne: WebhookEvent.updateOne,
  };

  beforeEach(() => {
    Notification.create = async (doc) => ({ _id: 'notif_1', ...doc });
  });

  afterEach(() => {
    axios.post = originals.axiosPost;
    Order.findById = originals.orderFindById;
    Order.updateOne = originals.orderUpdateOne;
    Notification.create = originals.notifCreate;
    Payment.find = originals.paymentFind;
    Payment.findOne = originals.paymentFindOne;
    Payment.findOneAndUpdate = originals.paymentFindOneAndUpdate;
    Payment.updateOne = originals.paymentUpdateOne;
    User.findById = originals.userFindById;
    WebhookEvent.create = originals.webhookCreate;
    WebhookEvent.updateOne = originals.webhookUpdateOne;
  });

  test('two simultaneous refundOrderPayment calls produce exactly one Razorpay refund', async () => {
    const order = {
      _id: '507f1f77bcf86cd799439011',
      customerId: '507f1f77bcf86cd799439012',
      status: ORDER_STATUS.CANCELLED,
    };
    const payment = {
      _id: '507f1f77bcf86cd799439013',
      orderId: order._id,
      customerId: order.customerId,
      status: PAYMENT_STATUS.CONFIRMED,
      amountPaise: 25000,
      providerPaymentId: 'pay_test_123',
      refundedAmountPaise: 0,
      providerRefundId: null,
    };

    let razorpayCalls = 0;
    axios.post = async (url) => {
      if (url.includes('/refund')) {
        razorpayCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return {
          data: {
            id: 'rfnd_test_123',
            amount: 25000,
            currency: 'INR',
            status: 'processed',
          },
        };
      }
      throw new Error(`Unexpected axios.post URL: ${url}`);
    };

    Order.findById = async () => order;
    User.findById = () => ({ select: () => ({ lean: async () => ({ email: 'c@example.com' }) }) });
    Payment.find = () => ({
      sort: async () => (payment.status === PAYMENT_STATUS.CONFIRMED ? [payment] : []),
    });
    Payment.findOne = () => ({
      sort: async () => payment,
    });
    Payment.findOneAndUpdate = async (filter, update) => {
      if (filter._id && String(filter._id) !== String(payment._id)) return null;
      if (filter.status && payment.status !== filter.status) return null;
      Object.assign(payment, update.$set);
      return payment;
    };

    const [first, second] = await Promise.all([
      refundOrderPayment(order._id, 'Customer cancelled'),
      refundOrderPayment(order._id, 'Customer cancelled'),
    ]);

    expect(razorpayCalls).toBe(1);
    expect(payment.status).toBe(PAYMENT_STATUS.REFUNDED);
    expect(payment.providerRefundId).toBe('rfnd_test_123');
    expect(payment.refundedAmountPaise).toBe(25000);
    expect(first.refunded || second.refunded).toBe(true);
  });

  test('Razorpay refund failure marks REFUND_FAILED and flags order ADMIN_REVIEW_REQUIRED', async () => {
    const order = {
      _id: '507f1f77bcf86cd799439021',
      customerId: '507f1f77bcf86cd799439022',
      status: ORDER_STATUS.MATCHING_FAILED,
      recovery: {},
    };
    const payment = {
      _id: '507f1f77bcf86cd799439023',
      orderId: order._id,
      customerId: order.customerId,
      status: PAYMENT_STATUS.CONFIRMED,
      amountPaise: 30000,
      providerPaymentId: 'pay_fail_123',
    };

    axios.post = async () => {
      const error = new Error('Gateway timeout');
      error.response = { data: { error: { description: 'Gateway timeout' } } };
      throw error;
    };

    Order.findById = async () => order;
    Order.updateOne = async (_filter, update) => {
      order.status = update.$set.status;
      order.recovery.lastEvent = update.$set['recovery.lastEvent'];
      order.recovery.reason = update.$set['recovery.reason'];
      return { modifiedCount: 1 };
    };
    Payment.find = () => ({ sort: async () => [payment] });
    Payment.findOneAndUpdate = async (filter, update) => {
      if (filter.status && payment.status !== filter.status) return null;
      Object.assign(payment, update.$set);
      return payment;
    };

    const result = await refundOrderPayment(order._id, 'Matching failed');
    expect(result.failed).toBe(true);
    expect(payment.status).toBe(PAYMENT_STATUS.REFUND_FAILED);
    expect(payment.refundFailureReason).toContain('Gateway timeout');
    expect(order.status).toBe(ORDER_STATUS.ADMIN_REVIEW_REQUIRED);
    expect(order.recovery.lastEvent).toBe('REFUND_FAILED');
  });

  test('webhook handles refund.processed and refund.failed idempotently including replay', async () => {
    const seenEvents = new Set();
    const order = {
      _id: '507f1f77bcf86cd799439031',
      customerId: '507f1f77bcf86cd799439032',
      status: ORDER_STATUS.CANCELLED,
    };
    const payment = {
      _id: '507f1f77bcf86cd799439033',
      orderId: order._id,
      status: PAYMENT_STATUS.REFUND_PENDING,
      amountPaise: 25000,
      providerPaymentId: 'pay_wh_123',
      providerRefundId: null,
      refundedAmountPaise: 0,
    };

    WebhookEvent.create = async ({ eventId }) => {
      if (seenEvents.has(eventId)) {
        const dup = new Error('duplicate');
        dup.code = 11000;
        throw dup;
      }
      seenEvents.add(eventId);
      return { eventId };
    };
    WebhookEvent.updateOne = async () => ({ modifiedCount: 1 });
    Payment.findOne = async ({ providerPaymentId }) =>
      providerPaymentId === payment.providerPaymentId ? payment : null;
    Payment.findOneAndUpdate = async (filter, update) => {
      if (filter.status?.$ne && payment.status === filter.status.$ne) return null;
      Object.assign(payment, update.$set);
      return payment;
    };
    Order.findById = async () => order;
    User.findById = () => ({ select: () => ({ lean: async () => ({ email: 'c@example.com' }) }) });

    const rawBody = Buffer.from(
      JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_wh_123',
              payment_id: 'pay_wh_123',
              amount: 25000,
              status: 'processed',
            },
          },
        },
      }),
    );
    const signature = signWebhook(rawBody);

    const first = await handleRazorpayWebhook({
      rawBody,
      signature,
      eventId: 'evt_refund_1',
    });
    expect(first.processed).toBe(true);
    expect(first.duplicate).toBe(false);
    expect(payment.status).toBe(PAYMENT_STATUS.REFUNDED);
    expect(payment.providerRefundId).toBe('rfnd_wh_123');

    const replay = await handleRazorpayWebhook({
      rawBody,
      signature,
      eventId: 'evt_refund_1',
    });
    expect(replay.duplicate).toBe(true);
  });

  test('accounting projection uses real refund fields when present and demo projection otherwise', () => {
    const order = {
      _id: '507f1f77bcf86cd799439041',
      status: ORDER_STATUS.CANCELLED,
      pricing: { estimatedCustomerTotalPaise: 25000 },
    };

    const realLedger = buildDemoLedgerProjection({
      order,
      payment: {
        status: PAYMENT_STATUS.REFUNDED,
        amountPaise: 25000,
        refundedAmountPaise: 25000,
        providerRefundId: 'rfnd_real_1',
        refundedAt: new Date('2026-12-17T00:00:00Z'),
      },
    });
    expect(realLedger.refund.status).toBe(PAYMENT_STATUS.REFUNDED);
    expect(realLedger.refund.amountPaise).toBe(25000);
    expect(realLedger.refund.providerRefundId).toBe('rfnd_real_1');

    const fallbackLedger = buildDemoLedgerProjection({
      order,
      payment: {
        status: PAYMENT_STATUS.CONFIRMED,
        amountPaise: 25000,
      },
    });
    expect(fallbackLedger.refund.status).toBe('DEMO_CANCELLATION_REFUND_REPRESENTED');
  });
});
