import bcrypt from 'bcrypt';
import { createHmac } from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';

const { BANK_VERIFICATION_STATUS, TEST_FAILING_BANK_ACCOUNT_NUMBER } = await import(
  '../../src/constants/partner.constants.js'
);
const { Notification } = await import('../../src/models/notification.model.js');
const { Partner } = await import('../../src/models/partner.model.js');
const { User } = await import('../../src/models/user.model.js');
const {
  addPartnerBankDetails,
  adminVerifyPartnerBankDetails,
  changePartnerBankDetails,
  getPartnerBankDetails,
  toSafeBankDetails,
} = await import('../../src/services/partner-bank.service.js');
const {
  decryptAccountNumber,
  encryptAccountNumber,
} = await import('../../src/utils/bank-crypto.js');
const { migratePlainBankAccounts } = await import(
  '../../scripts/migrate-bank-details-encryption.js'
);

function hashEmailOtp(userId, otp) {
  return createHmac('sha256', process.env.JWT_SECRET)
    .update(`email:${userId}:${otp}`)
    .digest('hex');
}

describe('Phase 1: Partner bank details & encryption', () => {
  const originals = {
    partnerFindById: Partner.findById,
    partnerFind: Partner.find,
    partnerUpdateOne: Partner.updateOne,
    userFindById: User.findById,
    userUpdateOne: User.updateOne,
    notifCreate: Notification.create,
  };

  let partnerDoc;
  let userDoc;
  let notifications;

  beforeEach(async () => {
    notifications = [];
    const passwordHash = await bcrypt.hash('SecretPass123!', 4);
    userDoc = {
      _id: '65f400000000000000000002',
      name: 'Rahul Sharma',
      email: 'rahul@example.com',
      passwordHash,
      emailVerification: {
        otpHash: hashEmailOtp('65f400000000000000000002', '123456'),
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
        attempts: 0,
      },
      async save() {
        return this;
      },
    };

    partnerDoc = {
      _id: '65f400000000000000000001',
      userId: userDoc._id,
      bankDetails: {},
      async save() {
        return this;
      },
    };

    Partner.findById = () => ({
      select: () => ({
        lean: async () => partnerDoc,
        then: (fn) => Promise.resolve(partnerDoc).then(fn),
      }),
      lean: async () => partnerDoc,
      then: (fn) => Promise.resolve(partnerDoc).then(fn),
    });
    User.findById = () => ({
      select: () => ({
        lean: async () => userDoc,
        then: (fn) => Promise.resolve(userDoc).then(fn),
      }),
      then: (fn) => Promise.resolve(userDoc).then(fn),
    });
    User.updateOne = async () => ({ modifiedCount: 1 });
    Notification.create = async (doc) => {
      notifications.push(doc);
      return { _id: `n_${notifications.length}`, ...doc };
    };
  });

  afterEach(() => {
    Partner.findById = originals.partnerFindById;
    Partner.find = originals.partnerFind;
    Partner.updateOne = originals.partnerUpdateOne;
    User.findById = originals.userFindById;
    User.updateOne = originals.userUpdateOne;
    Notification.create = originals.notifCreate;
  });

  test('AES-256-GCM encryption roundtrip and plain number never appears in API responses', async () => {
    const plain = '123456789012';
    const encrypted = encryptAccountNumber(plain);
    expect(encrypted).not.toContain(plain);
    expect(decryptAccountNumber(encrypted)).toBe(plain);

    const added = await addPartnerBankDetails({
      partnerId: partnerDoc._id,
      userId: userDoc._id,
      accountHolderName: 'Rahul Sharma',
      accountNumber: plain,
      confirmAccountNumber: plain,
      ifsc: 'hdfc0001234',
      bankName: 'HDFC Bank',
    });

    expect(added.maskedAccountNumber).toBe('XXXXXX9012');
    expect(added.verificationStatus).toBe(BANK_VERIFICATION_STATUS.VERIFIED);
    expect(JSON.stringify(added)).not.toContain(plain);

    const fetched = await getPartnerBankDetails(partnerDoc._id);
    expect(fetched.maskedAccountNumber).toBe('XXXXXX9012');
    expect(JSON.stringify(fetched)).not.toContain(plain);

    const adminSafe = toSafeBankDetails(partnerDoc.bankDetails);
    expect(JSON.stringify(adminSafe)).not.toContain(plain);
  });

  test('validates IFSC, account boundaries, confirm match, and flags name mismatch', async () => {
    await expect(
      addPartnerBankDetails({
        partnerId: partnerDoc._id,
        userId: userDoc._id,
        accountHolderName: 'Rahul Sharma',
        accountNumber: '12345678', // 8 digits (too short)
        confirmAccountNumber: '12345678',
        ifsc: 'HDFC0001234',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_ACCOUNT_NUMBER', statusCode: 422 });

    await expect(
      addPartnerBankDetails({
        partnerId: partnerDoc._id,
        userId: userDoc._id,
        accountHolderName: 'Rahul Sharma',
        accountNumber: '123456789012',
        confirmAccountNumber: '123456789012',
        ifsc: 'BADIFSC',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_IFSC', statusCode: 422 });

    // Name mismatch flagged, not blocked
    const added = await addPartnerBankDetails({
      partnerId: partnerDoc._id,
      userId: userDoc._id,
      accountHolderName: 'Priya Verma',
      accountNumber: '987654321098',
      confirmAccountNumber: '987654321098',
      ifsc: 'SBIN0004321',
    });
    expect(added.nameMismatchFlag).toBe(true);
  });

  test('documented failing test account marks bank details FAILED', async () => {
    const res = await addPartnerBankDetails({
      partnerId: partnerDoc._id,
      userId: userDoc._id,
      accountHolderName: 'Rahul Sharma',
      accountNumber: TEST_FAILING_BANK_ACCOUNT_NUMBER,
      confirmAccountNumber: TEST_FAILING_BANK_ACCOUNT_NUMBER,
      ifsc: 'HDFC0001234',
    });

    expect(res.verificationStatus).toBe(BANK_VERIFICATION_STATUS.FAILED);
    expect(res.failureReason).toBeTruthy();
  });

  test('change bank account requires password and OTP, resets to PENDING, and notifies', async () => {
    await addPartnerBankDetails({
      partnerId: partnerDoc._id,
      userId: userDoc._id,
      accountHolderName: 'Rahul Sharma',
      accountNumber: '123456789012',
      confirmAccountNumber: '123456789012',
      ifsc: 'HDFC0001234',
    });

    await expect(
      changePartnerBankDetails({
        partnerId: partnerDoc._id,
        userId: userDoc._id,
        password: 'WrongPassword',
        otp: '123456',
        accountHolderName: 'Rahul Sharma',
        accountNumber: '999888777666',
        confirmAccountNumber: '999888777666',
        ifsc: 'ICIC0005678',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PASSWORD', statusCode: 401 });

    const changed = await changePartnerBankDetails({
      partnerId: partnerDoc._id,
      userId: userDoc._id,
      password: 'SecretPass123!',
      otp: '123456',
      accountHolderName: 'Rahul Sharma',
      accountNumber: '999888777666',
      confirmAccountNumber: '999888777666',
      ifsc: 'ICIC0005678',
    });

    expect(changed.verificationStatus).toBe(BANK_VERIFICATION_STATUS.PENDING);
    expect(changed.maskedAccountNumber).toBe('XXXXXX7666');
    expect(changed.changeHistory).toHaveLength(2);
    expect(notifications.some((n) => n.body.includes('ending 7666'))).toBe(true);

    const adminVerified = await adminVerifyPartnerBankDetails({
      partnerId: partnerDoc._id,
      adminUserId: 'admin_1',
      status: BANK_VERIFICATION_STATUS.VERIFIED,
    });
    expect(adminVerified.verificationStatus).toBe(BANK_VERIFICATION_STATUS.VERIFIED);
  });

  test('migration script encrypts legacy plain account numbers and unsets plain field', async () => {
    const legacyPartner = {
      _id: 'legacy_p1',
      bankDetails: { accountNumberPlain: '112233445566', last4: '' },
    };
    let updatedQuery = null;
    Partner.find = () => ({ select: async () => [legacyPartner] });
    Partner.updateOne = async (_filter, update) => {
      updatedQuery = update;
      return { modifiedCount: 1 };
    };

    const res = await migratePlainBankAccounts();
    expect(res.migrated).toBe(1);
    expect(updatedQuery.$unset['bankDetails.accountNumberPlain']).toBe('');
    expect(decryptAccountNumber(updatedQuery.$set['bankDetails.accountNumberEncrypted'])).toBe(
      '112233445566',
    );
  });
});
