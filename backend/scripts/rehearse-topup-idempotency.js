import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import axios from 'axios';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-rehearse';
process.env.JWT_SECRET ??= 'rehearsal-jwt-secret-that-is-long-enough-for-tests';
process.env.RAZORPAY_KEY_ID ??= 'rzp_test_key_id';
process.env.RAZORPAY_KEY_SECRET ??= 'rzp_test_key_secret';

const { ORDER_STATUS } = await import('../src/constants/order.constants.js');
const { PAYMENT_KIND, PAYMENT_STATUS } = await import('../src/constants/payment.constants.js');
const { TOPUP_STATUS } = await import('../src/constants/delivery.constants.js');
const { Order } = await import('../src/models/order.model.js');
const { Payment } = await import('../src/models/payment.model.js');
const { User } = await import('../src/models/user.model.js');
const {
  createOrReuseTopupPayment,
  verifyAndConfirmPayment,
} = await import('../src/services/payment.service.js');

async function main() {
  const order = {
    _id: '65f300000000000000000991',
    customerId: '65f300000000000000000992',
    assignedPartnerId: '65f300000000000000000993',
    status: ORDER_STATUS.AWAITING_CUSTOMER_TOPUP,
    pricing: { customerDeliveryChargePaise: 4000, platformFeePaise: 1000 },
    priceAdjustment: {
      amountPaidPaise: 25000,
      differenceToPayPaise: 5000,
      topupStatus: TOPUP_STATUS.PENDING,
      topupDueAt: new Date(Date.now() + 10 * 60 * 1000),
    },
  };
  const payments = [];
  let rzpOrderCalls = 0;

  mongoose.startSession = async () => ({
    async withTransaction(fn) {
      return fn();
    },
    async endSession() {},
  });
  axios.post = async (_url, body) => {
    rzpOrderCalls += 1;
    return { data: { id: 'order_rzp_rehearse_1', receipt: body.receipt } };
  };
  Order.findOne = () => ({
    session: async () => order,
    then: (fn) => Promise.resolve(order).then(fn),
  });
  Order.findById = () => ({
    select: () => ({ lean: async () => order, then: (fn) => Promise.resolve(order).then(fn) }),
    then: (fn) => Promise.resolve(order).then(fn),
  });
  Order.findOneAndUpdate = async (_f, update) => {
    if (update.$set) Object.assign(order, update.$set);
    return order;
  };
  User.updateOne = async () => ({ modifiedCount: 1 });
  Payment.create = async (doc) => {
    const p = { _id: `pay_${payments.length + 1}`, ...doc };
    payments.push(p);
    return p;
  };
  Payment.findOne = (filter) => {
    const match = filter?.providerOrderId
      ? payments.find((p) => p.providerOrderId === filter.providerOrderId)
      : payments.find((p) => p.activeAttempt && p.kind === PAYMENT_KIND.TOPUP) ?? payments[0] ?? null;
    return {
      session: async () => match,
      sort: () => ({ session: async () => match, then: (fn) => Promise.resolve(match).then(fn) }),
      then: (fn) => Promise.resolve(match).then(fn),
    };
  };
  Payment.findOneAndUpdate = async (_f, update) => {
    if (update.$set) Object.assign(payments[0], update.$set);
    return payments[0];
  };

  const c1 = await createOrReuseTopupPayment({ customerId: order.customerId, orderId: order._id });
  const c2 = await createOrReuseTopupPayment({ customerId: order.customerId, orderId: order._id });
  assert.equal(rzpOrderCalls, 1, 'Duplicate checkout calls must reuse single Razorpay order');
  assert.equal(c1.checkout.providerOrderId, c2.checkout.providerOrderId);

  const sig = createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${c1.checkout.providerOrderId}|pay_rehearse_1`)
    .digest('hex');

  const v1 = await verifyAndConfirmPayment({
    customerId: order.customerId,
    orderId: order._id,
    providerOrderId: c1.checkout.providerOrderId,
    providerPaymentId: 'pay_rehearse_1',
    providerSignature: sig,
  });
  const v2 = await verifyAndConfirmPayment({
    customerId: order.customerId,
    orderId: order._id,
    providerOrderId: c1.checkout.providerOrderId,
    providerPaymentId: 'pay_rehearse_1',
    providerSignature: sig,
  });

  assert.equal(v1.orderStatus, ORDER_STATUS.PARTNER_TO_PICKUP);
  assert.equal(v2.orderStatus, ORDER_STATUS.PARTNER_TO_PICKUP);
  assert.equal(payments.length, 1);
  assert.equal(payments[0].status, PAYMENT_STATUS.CONFIRMED);
  console.log('Rehearsal passed: duplicate top-up checkout and verify produced 1 Payment & 1 confirmation.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
