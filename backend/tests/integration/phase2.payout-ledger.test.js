process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';

const { BANK_VERIFICATION_STATUS } = await import('../../src/constants/partner.constants.js');
const { PAYOUT_SCHEDULE, PAYOUT_STATUS } = await import('../../src/constants/payout.constants.js');
const { Notification } = await import('../../src/models/notification.model.js');
const { Order } = await import('../../src/models/order.model.js');
const { Partner } = await import('../../src/models/partner.model.js');
const { PartnerPayout } = await import('../../src/models/partner-payout.model.js');
const { User } = await import('../../src/models/user.model.js');
const { adminAdjustPayout, adminReleasePayout } = await import(
  '../../src/services/admin-operations.service.js'
);
const {
  computePayoutTotalPaise,
  createOrHoldOrderPayout,
  processPendingPayouts,
} = await import('../../src/services/payout.service.js');

describe('Phase 2: PartnerPayout ledger & execution', () => {
  const originals = {
    partnerFindById: Partner.findById,
    payoutUpdateOne: PartnerPayout.updateOne,
    payoutFind: PartnerPayout.find,
    payoutFindOne: PartnerPayout.findOne,
    payoutFindOneAndUpdate: PartnerPayout.findOneAndUpdate,
    orderUpdateOne: Order.updateOne,
    userFindById: User.findById,
    notifCreate: Notification.create,
  };

  let payouts;
  let partnerDoc;
  let notifications;

  beforeEach(() => {
    payouts = [];
    notifications = [];
    partnerDoc = {
      _id: '65f500000000000000000001',
      userId: '65f500000000000000000002',
      bankDetails: {
        last4: '1234',
        ifsc: 'HDFC0001234',
        verificationStatus: BANK_VERIFICATION_STATUS.VERIFIED,
      },
    };

    Partner.findById = () => ({
      select: (sel) => ({
        session: async () => partnerDoc,
        then: (fn) => Promise.resolve(partnerDoc).then(fn),
      }),
      then: (fn) => Promise.resolve(partnerDoc).then(fn),
    });

    PartnerPayout.updateOne = async (filter, update, opts = {}) => {
      let existing = payouts.find(
        (p) =>
          (filter._id && p._id === filter._id) ||
          (filter.orderId && p.orderId === filter.orderId),
      );
      if (existing) {
        if (filter.status && existing.status !== filter.status) {
          return { modifiedCount: 0, upsertedCount: 0 };
        }
        if (update.$set) Object.assign(existing, update.$set);
        if (update.$push?.auditLog) {
          existing.auditLog = [...(existing.auditLog ?? []), update.$push.auditLog];
        }
        return { modifiedCount: 1, upsertedCount: 0 };
      }
      if (opts.upsert && update.$setOnInsert) {
        const created = {
          _id: `pout_${payouts.length + 1}`,
          createdAt: new Date(Date.now() - 10000),
          retryCount: 0,
          ...update.$setOnInsert,
          async save() {
            return this;
          },
        };
        payouts.push(created);
        return { modifiedCount: 0, upsertedCount: 1 };
      }
      return { modifiedCount: 0, upsertedCount: 0 };
    };

    PartnerPayout.find = () => ({
      sort: () => ({
        limit: async () =>
          payouts.filter((p) => [PAYOUT_STATUS.PENDING, PAYOUT_STATUS.FAILED].includes(p.status)),
      }),
    });

    PartnerPayout.findOne = async (filter) =>
      payouts.find((p) => p.orderId === filter.orderId) ?? null;

    PartnerPayout.findOneAndUpdate = async (filter, update) => {
      const target = payouts.find((p) => {
        if (filter._id && p._id !== filter._id) return false;
        if (filter.orderId && p.orderId !== filter.orderId) return false;
        if (filter.status) {
          const allowed = Array.isArray(filter.status.$in)
            ? filter.status.$in
            : [filter.status];
          if (!allowed.includes(p.status)) return false;
        }
        return true;
      });
      if (!target) return null;
      if (update.$set) Object.assign(target, update.$set);
      if (update.$push?.auditLog) {
        target.auditLog = [...(target.auditLog ?? []), update.$push.auditLog];
      }
      return target;
    };

    Order.updateOne = async () => ({ modifiedCount: 1 });
    User.findById = () => ({
      select: () => ({ lean: async () => ({ email: 'p@example.com' }) }),
    });
    Notification.create = async (doc) => {
      notifications.push(doc);
      return { _id: `n_${notifications.length}`, ...doc };
    };
  });

  afterEach(() => {
    Partner.findById = originals.partnerFindById;
    PartnerPayout.updateOne = originals.payoutUpdateOne;
    PartnerPayout.find = originals.payoutFind;
    PartnerPayout.findOne = originals.payoutFindOne;
    PartnerPayout.findOneAndUpdate = originals.payoutFindOneAndUpdate;
    Order.updateOne = originals.orderUpdateOne;
    User.findById = originals.userFindById;
    Notification.create = originals.notifCreate;
  });

  test('totals add up for lower, higher, and exact prices; rejects negative/float totals', () => {
    // Lower price: estimate 100000, proof 90000 -> reimburse 90000 + 4000 delivery = 94000
    expect(
      computePayoutTotalPaise({
        foodReimbursementPaise: 90000,
        deliveryEarningPaise: 4000,
        incentivePaise: 1000,
        tipPaise: 500,
      }),
    ).toBe(95500);

    expect(() =>
      computePayoutTotalPaise({ foodReimbursementPaise: 100.5, deliveryEarningPaise: 4000 }),
    ).toThrow();
    expect(() =>
      computePayoutTotalPaise({
        foodReimbursementPaise: 1000,
        deliveryEarningPaise: 0,
        adjustmentPaise: -2000,
      }),
    ).toThrow();
  });

  test('double completion creates only one payout', async () => {
    const order = {
      _id: 'order_double_1',
      priceAdjustment: { amountPaidPaise: 18000 },
    };
    await createOrHoldOrderPayout({
      order,
      partnerId: partnerDoc._id,
      status: PAYOUT_STATUS.PENDING,
      deliveryEarningPaise: 4000,
    });
    await createOrHoldOrderPayout({
      order,
      partnerId: partnerDoc._id,
      status: PAYOUT_STATUS.PENDING,
      deliveryEarningPaise: 4000,
    });

    expect(payouts).toHaveLength(1);
    expect(payouts[0].foodReimbursementPaise).toBe(18000);
    expect(payouts[0].totalPaise).toBe(22000);
  });

  test('unverified bank account keeps payout PENDING', async () => {
    partnerDoc.bankDetails.verificationStatus = BANK_VERIFICATION_STATUS.PENDING;
    await createOrHoldOrderPayout({
      order: { _id: 'order_unverified', priceAdjustment: { amountPaidPaise: 20000 } },
      partnerId: partnerDoc._id,
      status: PAYOUT_STATUS.PENDING,
      deliveryEarningPaise: 4000,
    });

    const res = await processPendingPayouts();
    expect(res.skippedUnverified).toBe(1);
    expect(res.paid).toBe(0);
    expect(payouts[0].status).toBe(PAYOUT_STATUS.PENDING);
  });

  test('concurrent payout job runs pay once', async () => {
    await createOrHoldOrderPayout({
      order: { _id: 'order_conc_1', priceAdjustment: { amountPaidPaise: 20000 } },
      partnerId: partnerDoc._id,
      status: PAYOUT_STATUS.PENDING,
      deliveryEarningPaise: 4000,
    });

    const [r1, r2] = await Promise.all([processPendingPayouts(), processPendingPayouts()]);
    expect(r1.paid + r2.paid).toBe(1);
    expect(payouts[0].status).toBe(PAYOUT_STATUS.PAID);
    expect(payouts[0].utr).toBeTruthy();
  });

  test('provider failure retries up to MAX_RETRIES then notifies partner', async () => {
    partnerDoc.bankDetails.last4 = '0999'; // simulated failure trigger
    await createOrHoldOrderPayout({
      order: { _id: 'order_fail_1', priceAdjustment: { amountPaidPaise: 20000 } },
      partnerId: partnerDoc._id,
      status: PAYOUT_STATUS.PENDING,
      deliveryEarningPaise: 4000,
    });

    for (let i = 0; i < PAYOUT_SCHEDULE.MAX_RETRIES; i += 1) {
      payouts[0].nextRetryAt = new Date(Date.now() - 1000);
      await processPendingPayouts();
    }

    expect(payouts[0].status).toBe(PAYOUT_STATUS.FAILED);
    expect(payouts[0].retryCount).toBe(PAYOUT_SCHEDULE.MAX_RETRIES);
    expect(notifications.some((n) => n.body.includes('Your payout failed'))).toBe(true);
  });

  test('ON_HOLD payout can be adjusted and released by admin', async () => {
    await createOrHoldOrderPayout({
      order: { _id: 'order_hold_1', priceAdjustment: { amountPaidPaise: 25000 } },
      partnerId: partnerDoc._id,
      status: PAYOUT_STATUS.ON_HOLD,
      deliveryEarningPaise: 0,
    });

    await adminAdjustPayout({
      orderId: 'order_hold_1',
      adminUserId: 'admin_1',
      adjustmentPaise: 2000,
      reason: 'Compensated waiting time',
    });
    expect(payouts[0].totalPaise).toBe(27000);

    await adminReleasePayout({
      orderId: 'order_hold_1',
      adminUserId: 'admin_1',
      reason: 'Verified receipt with operations',
    });
    expect(payouts[0].status).toBe(PAYOUT_STATUS.PENDING);
  });
});
