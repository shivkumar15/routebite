process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';

const { BANK_VERIFICATION_STATUS } = await import('../../src/constants/partner.constants.js');
const { PAYOUT_STATUS } = await import('../../src/constants/payout.constants.js');
const { Notification } = await import('../../src/models/notification.model.js');
const { Order } = await import('../../src/models/order.model.js');
const { Partner } = await import('../../src/models/partner.model.js');
const { PartnerPayout } = await import('../../src/models/partner-payout.model.js');
const { UploadAsset } = await import('../../src/models/upload-asset.model.js');
const { User } = await import('../../src/models/user.model.js');
const { adminListPayouts, adminRetryPayout } = await import(
  '../../src/services/admin-operations.service.js'
);
const {
  disputePartnerPayout,
  generatePartnerPayoutsCsv,
  getPartnerPayoutDetail,
  getPartnerPayoutSummary,
  listPartnerPayouts,
} = await import('../../src/services/partner-payout-query.service.js');

function makeChain(rowsOrFn) {
  let _filter = {};
  const chain = {
    sort() { return chain; },
    skip() { return chain; },
    limit() { return chain; },
    select() { return chain; },
    populate() { return chain; },
    lean: async () => (typeof rowsOrFn === 'function' ? rowsOrFn(_filter) : rowsOrFn),
    then: (resolve, reject) =>
      Promise.resolve(typeof rowsOrFn === 'function' ? rowsOrFn(_filter) : rowsOrFn).then(resolve, reject),
  };
  chain._setFilter = (f) => { _filter = f ?? {}; return chain; };
  return chain;
}

describe('Phase 3: Partner payout transparency & admin payouts', () => {
  const originals = {
    payoutFind: PartnerPayout.find,
    payoutFindOne: PartnerPayout.findOne,
    payoutFindOneAndUpdate: PartnerPayout.findOneAndUpdate,
    payoutCountDocuments: PartnerPayout.countDocuments,
    orderFind: Order.find,
    orderFindById: Order.findById,
    partnerFindById: Partner.findById,
    uploadAssetFindById: UploadAsset.findById,
    userFind: User.find,
    userFindById: User.findById,
    notifCreate: Notification.create,
  };

  let payouts;
  let orders;
  let partners;
  let notifications;

  const partnerA = '65f500000000000000000011';
  const partnerB = '65f500000000000000000022';
  const order1 = '65f500000000000000000101';
  const order2 = '65f500000000000000000102';
  const orderB = '65f500000000000000000103';

  beforeEach(() => {
    const now = new Date();
    notifications = [];
    partners = [
      {
        _id: partnerA,
        userId: '65f500000000000000000001',
        fullName: 'Aarav Rider',
        bankDetails: {
          last4: '1234',
          ifsc: 'HDFC0001234',
          verificationStatus: BANK_VERIFICATION_STATUS.VERIFIED,
        },
      },
      {
        _id: partnerB,
        userId: '65f500000000000000000002',
        fullName: 'Vikram Rider',
        bankDetails: {
          last4: '5678',
          ifsc: 'ICIC0005678',
          verificationStatus: BANK_VERIFICATION_STATUS.VERIFIED,
        },
      },
    ];

    orders = [
      {
        _id: order1,
        vendorDisplayName: 'Chai Point',
        priceAdjustment: {},
      },
      {
        _id: order2,
        vendorDisplayName: 'Biryani House',
        priceAdjustment: {},
      },
      {
        _id: orderB,
        vendorDisplayName: 'Other Partner Shop',
        priceAdjustment: {},
      },
    ];

    payouts = [
      {
        _id: '65f500000000000000000201',
        orderId: order1,
        partnerId: partnerA,
        status: PAYOUT_STATUS.PAID,
        foodReimbursementPaise: 90000,
        deliveryEarningPaise: 6000,
        incentivePaise: 1000,
        tipPaise: 500,
        adjustmentPaise: 0,
        totalPaise: 97500,
        bankLast4: '1234',
        bankIfsc: 'HDFC0001234',
        utr: 'UTR-TEST-001',
        paidAt: now,
        createdAt: now,
        dispute: { status: 'NONE' },
        auditLog: [],
      },
      {
        _id: '65f500000000000000000202',
        orderId: order2,
        partnerId: partnerA,
        status: PAYOUT_STATUS.FAILED,
        foodReimbursementPaise: 25000,
        deliveryEarningPaise: 4000,
        incentivePaise: 0,
        tipPaise: 0,
        adjustmentPaise: -500,
        adjustmentReason: 'Late fee adjustment',
        totalPaise: 28500,
        bankLast4: '1234',
        bankIfsc: 'HDFC0001234',
        failureReason: 'Simulated bank failure',
        createdAt: new Date(now.getTime() - 24 * 60 * 60 * 1000),
        dispute: { status: 'NONE' },
        auditLog: [],
      },
      {
        _id: '65f500000000000000000203',
        orderId: orderB,
        partnerId: partnerB,
        status: PAYOUT_STATUS.PENDING,
        foodReimbursementPaise: 15000,
        deliveryEarningPaise: 4000,
        incentivePaise: 0,
        tipPaise: 0,
        adjustmentPaise: 0,
        totalPaise: 19000,
        bankLast4: '5678',
        bankIfsc: 'ICIC0005678',
        createdAt: now,
        dispute: { status: 'NONE' },
        auditLog: [],
      },
    ];

    const matchPayout = (row, filter = {}) => {
      if (Array.isArray(filter.$or)) {
        return filter.$or.some((sub) => matchPayout(row, sub));
      }
      if (filter._id && row._id.toString() !== filter._id.toString()) return false;
      if (filter.partnerId && row.partnerId.toString() !== filter.partnerId.toString()) return false;
      if (filter.status) {
        if (typeof filter.status === 'object' && Array.isArray(filter.status.$in)) {
          if (!filter.status.$in.includes(row.status)) return false;
        } else if (row.status !== filter.status) {
          return false;
        }
      }
      if (filter.orderId && row.orderId.toString() !== filter.orderId.toString()) return false;
      return true;
    };

    PartnerPayout.find = (filter = {}) =>
      makeChain(() =>
        payouts
          .filter((r) => matchPayout(r, filter))
          .map((r) => ({
            ...r,
            orderId: orders.find((o) => o._id === r.orderId) ?? r.orderId,
            partnerId: partners.find((p) => p._id === r.partnerId) ?? r.partnerId,
          })),
      );
    // Keep partner-payout-query queries clean when orderId/partnerId aren't populated
    PartnerPayout.find = (filter = {}) => {
      let populated = false;
      const chain = {
        sort() { return chain; },
        skip() { return chain; },
        limit() { return chain; },
        select() { return chain; },
        populate() { populated = true; return chain; },
        lean: async () =>
          payouts
            .filter((r) => matchPayout(r, filter))
            .map((r) =>
              populated
                ? {
                    ...r,
                    orderId: orders.find((o) => o._id === r.orderId) ?? r.orderId,
                    partnerId: partners.find((p) => p._id === r.partnerId) ?? r.partnerId,
                  }
                : r,
            ),
        then: (res, rej) => chain.lean().then(res, rej),
      };
      return chain;
    };

    PartnerPayout.countDocuments = async (filter = {}) =>
      payouts.filter((r) => matchPayout(r, filter)).length;

    PartnerPayout.findOne = (filter = {}) => ({
      lean: async () => payouts.find((r) => matchPayout(r, filter)) ?? null,
      then: (res, rej) =>
        Promise.resolve(payouts.find((r) => matchPayout(r, filter)) ?? null).then(res, rej),
    });

    PartnerPayout.findOneAndUpdate = async (filter, update) => {
      const idx = payouts.findIndex((r) => matchPayout(r, filter));
      if (idx === -1) return null;
      const row = payouts[idx];
      if (update.$set) Object.assign(row, update.$set);
      if (update.$push?.auditLog) row.auditLog.push(update.$push.auditLog);
      return row;
    };

    Order.find = (filter = {}) => {
      const ids = (filter._id?.$in ?? []).map((x) => x.toString());
      return makeChain(orders.filter((o) => ids.includes(o._id.toString())));
    };
    Order.findById = (id) => makeChain(orders.find((o) => o._id.toString() === id.toString()) ?? null);

    Partner.findById = (id) =>
      makeChain(partners.find((p) => p._id.toString() === id.toString()) ?? null);

    UploadAsset.findById = () => makeChain(null);

    User.find = () => makeChain([{ _id: '65f500000000000000000099', role: 'ADMIN' }]);
    User.findById = () => makeChain({ _id: '65f500000000000000000001', email: 'partner@test.com', name: 'Aarav' });

    Notification.create = async (doc) => {
      const saved = { _id: `notif_${notifications.length + 1}`, createdAt: new Date(), ...doc };
      notifications.push(saved);
      return saved;
    };
  });

  afterAll(() => {
    PartnerPayout.find = originals.payoutFind;
    PartnerPayout.findOne = originals.payoutFindOne;
    PartnerPayout.findOneAndUpdate = originals.payoutFindOneAndUpdate;
    PartnerPayout.countDocuments = originals.payoutCountDocuments;
    Order.find = originals.orderFind;
    Order.findById = originals.orderFindById;
    Partner.findById = originals.partnerFindById;
    UploadAsset.findById = originals.uploadAssetFindById;
    User.find = originals.userFind;
    User.findById = originals.userFindById;
    Notification.create = originals.notifCreate;
  });

  test('payout detail lines always sum to total and food is separate from earnings', async () => {
    const detail = await getPartnerPayoutDetail({ partnerId: partnerA, orderId: order1 });
    const l = detail.lines;
    expect(l.foodReimbursementPaise).toBe(90000);
    expect(l.deliveryEarningPaise).toBe(6000);
    expect(l.incentivePaise).toBe(1000);
    expect(l.tipPaise).toBe(500);
    expect(l.adjustmentPaise).toBe(0);
    expect(
      l.foodReimbursementPaise + l.deliveryEarningPaise + l.incentivePaise + l.tipPaise + l.adjustmentPaise,
    ).toBe(l.totalPaise);
    expect(l.totalPaise).toBe(97500);
    expect(detail.maskedBankAccount).toBe('XXXXXX1234');
  });

  test('summary split equals sum of partner rows', async () => {
    const [{ payouts: rows }, summary] = await Promise.all([
      listPartnerPayouts({ partnerId: partnerA }),
      getPartnerPayoutSummary(partnerA),
    ]);

    const rowFoodSum = rows.reduce((acc, r) => acc + r.lines.foodReimbursementPaise, 0);
    const rowEarningsSum = rows.reduce(
      (acc, r) =>
        acc +
        r.lines.deliveryEarningPaise +
        r.lines.incentivePaise +
        r.lines.tipPaise +
        r.lines.adjustmentPaise,
      0,
    );
    const rowTotalSum = rows.reduce((acc, r) => acc + r.lines.totalPaise, 0);

    expect(summary.allTime.foodReimbursementPaise).toBe(rowFoodSum);
    expect(summary.allTime.earningsTotalPaise).toBe(rowEarningsSum);
    expect(summary.allTime.totalPaise).toBe(rowTotalSum);
    expect(summary.byStatus.paidPaise).toBe(97500);
    expect(summary.byStatus.failedPaise).toBe(28500);
  });

  test('CSV matches screen rows and only shows masked bank data', async () => {
    const csv = await generatePartnerPayoutsCsv({ partnerId: partnerA });
    expect(csv).toContain('Order ID,Shop,Date,Status,Food Paid Returned (INR)');
    expect(csv).toContain('Chai Point');
    expect(csv).toContain('900.00,60.00,10.00,5.00,0.00');
    expect(csv).toContain('975.00');
    expect(csv).toContain('XXXXXX1234');
    expect(csv).not.toContain('Other Partner Shop');
  });

  test('partner cannot read another partner payout detail', async () => {
    await expect(
      getPartnerPayoutDetail({ partnerId: partnerA, orderId: orderB }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'PAYOUT_NOT_FOUND' });
  });

  test('partner dispute notifies admin and records dispute status', async () => {
    const result = await disputePartnerPayout({
      partnerId: partnerA,
      partnerUserId: '65f500000000000000000001',
      orderId: order1,
      reason: 'Tip amount looks lower than expected.',
    });
    expect(result.dispute.status).toBe('OPEN');
    expect(notifications.some((n) => n.type === 'PAYOUT_DISPUTE_SUBMITTED')).toBe(true);
  });

  test('admin payouts list returns masked bank only and retry re-executes FAILED payout', async () => {
    const listResult = await adminListPayouts({ status: 'FAILED' });
    expect(listResult.payouts).toHaveLength(1);
    expect(listResult.payouts[0].partner.maskedAccountNumber).toBe('XXXXXX1234');
    expect(JSON.stringify(listResult)).not.toContain('encryptedAccountNumber');

    const retried = await adminRetryPayout({
      orderId: order2,
      adminUserId: '65f500000000000000000099',
      reason: 'Bank details verified, retry simulated transfer',
    });
    expect(retried.status).toBe(PAYOUT_STATUS.PAID);
    expect(retried.auditLog.some((e) => e.action === 'ADMIN_PAYOUT_RETRIED')).toBe(true);
  });
});
