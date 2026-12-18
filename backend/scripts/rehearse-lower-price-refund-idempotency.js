import assert from 'node:assert/strict';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-rehearse';
process.env.JWT_SECRET ??= 'rehearsal-jwt-secret-that-is-long-enough-for-tests';

const { ORDER_STATUS } = await import('../src/constants/order.constants.js');
const { PAYMENT_PROVIDER, PAYMENT_STATUS } = await import('../src/constants/payment.constants.js');
const { Notification } = await import('../src/models/notification.model.js');
const { Order } = await import('../src/models/order.model.js');
const { Payment } = await import('../src/models/payment.model.js');
const { User } = await import('../src/models/user.model.js');
const { WalletTransaction } = await import('../src/models/wallet-transaction.model.js');
const { applyDifferenceRefundChoice } = await import('../src/services/difference-refund.service.js');

async function main() {
  const order = {
    _id: '65f000000000000000000901',
    customerId: '65f000000000000000000902',
    status: ORDER_STATUS.COMPLETED,
    pricing: { estimatedCustomerTotalPaise: 105000, finalCustomerTotalPaise: 95000 },
    priceAdjustment: {
      status: 'AUTO_DECREASED',
      refundDuePaise: 10000,
      refundChoice: 'NONE',
      refundedOrCreditedPaise: 0,
    },
  };
  const walletLedger = [];

  mongoose.startSession = async () => ({
    async withTransaction(fn) {
      return fn();
    },
    async endSession() {},
  });
  Notification.create = async (doc) => ({ _id: 'n1', ...doc });
  User.findById = () => ({ select: () => ({ lean: async () => ({ email: 'rehearse@example.com' }) }) });
  Order.findById = async () => order;
  Order.findOneAndUpdate = async (filter, update) => {
    if (order.priceAdjustment.refundChoice !== filter['priceAdjustment.refundChoice']) return null;
    order.priceAdjustment.refundChoice = update.$set['priceAdjustment.refundChoice'];
    order.priceAdjustment.refundChoiceAt = update.$set['priceAdjustment.refundChoiceAt'];
    return order;
  };
  Order.updateOne = async (_f, update) => {
    if (update.$set?.['priceAdjustment.refundedOrCreditedPaise'] != null) {
      order.priceAdjustment.refundedOrCreditedPaise = update.$set['priceAdjustment.refundedOrCreditedPaise'];
    }
    return { modifiedCount: 1 };
  };
  Payment.find = () => ({
    lean: async () => [
      {
        _id: 'pay_1',
        provider: PAYMENT_PROVIDER.RAZORPAY,
        status: PAYMENT_STATUS.CONFIRMED,
        amountPaise: 105000,
        walletAppliedPaise: 0,
      },
    ],
  });
  WalletTransaction.findOne = ({ orderId, reason }) => ({
    session: async () => walletLedger.find((r) => r.orderId === orderId && r.reason === reason) ?? null,
  });
  WalletTransaction.create = async (docs) => {
    walletLedger.push(...docs);
    return docs;
  };
  WalletTransaction.aggregate = () => {
    const credits = walletLedger.reduce((s, r) => s + (r.type === 'CREDIT' ? r.amountPaise : 0), 0);
    const res = [{ _id: null, credits, debits: 0 }];
    return { session: () => Promise.resolve(res), then: (fn) => Promise.resolve(res).then(fn) };
  };

  const [first, second] = await Promise.all([
    applyDifferenceRefundChoice({
      orderId: order._id,
      customerId: order.customerId,
      method: 'WALLET_CREDIT',
    }),
    applyDifferenceRefundChoice({
      orderId: order._id,
      customerId: order.customerId,
      method: 'WALLET_CREDIT',
    }),
  ]);

  assert.equal(walletLedger.length, 1, 'Concurrent choice calls must produce exactly one wallet credit');
  assert.equal(first.alreadyProcessed || second.alreadyProcessed, true);
  console.log('Rehearsal passed: concurrent difference refund choice produced 1 credit of 10000 paise.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
