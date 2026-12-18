import bcrypt from 'bcrypt';
import {
  BANK_VERIFICATION_STATUS,
  TEST_FAILING_BANK_ACCOUNT_NUMBER,
} from '../constants/partner.constants.js';
import { Partner } from '../models/partner.model.js';
import { User } from '../models/user.model.js';
import { AppError } from '../utils/app-error.js';
import {
  encryptAccountNumber,
  maskAccountNumber,
} from '../utils/bank-crypto.js';
import { requestEmailOtp, verifyEmailOtp } from './auth.service.js';
import { notify } from './notification.service.js';

const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const ACCOUNT_REGEX = /^\d{9,18}$/;

export function toSafeBankDetails(bankDetails) {
  const b = bankDetails ?? {};
  const hasBankDetails = Boolean(b.last4 && b.ifsc);
  const verificationStatus = b.verificationStatus ?? BANK_VERIFICATION_STATUS.UNVERIFIED;

  return {
    hasBankDetails,
    accountHolderName: b.accountHolderName ?? null,
    maskedAccountNumber: maskAccountNumber(b.last4),
    last4: b.last4 ?? null,
    ifsc: b.ifsc ?? null,
    bankName: b.bankName ?? null,
    verificationStatus,
    verifiedAt: b.verifiedAt ?? null,
    failureReason: b.failureReason ?? null,
    nameMismatchFlag: Boolean(b.nameMismatchFlag),
    changeHistory: Array.isArray(b.changeHistory)
      ? b.changeHistory.map((h) => ({
          last4: h.last4,
          ifsc: h.ifsc,
          changedAt: h.changedAt,
        }))
      : [],
    requiresBankDetailsBanner: !hasBankDetails || verificationStatus !== BANK_VERIFICATION_STATUS.VERIFIED,
  };
}

function validateBankInputs({
  accountHolderName,
  accountNumber,
  confirmAccountNumber,
  ifsc,
  bankName,
}) {
  const cleanHolder = String(accountHolderName ?? '').trim();
  if (cleanHolder.length < 2 || cleanHolder.length > 80) {
    throw new AppError('Account holder name must be between 2 and 80 characters.', {
      statusCode: 422,
      code: 'INVALID_ACCOUNT_HOLDER_NAME',
    });
  }

  const cleanAccount = String(accountNumber ?? '').trim();
  const cleanConfirm = String(confirmAccountNumber ?? '').trim();
  if (!ACCOUNT_REGEX.test(cleanAccount)) {
    throw new AppError('Account number must contain 9 to 18 digits only.', {
      statusCode: 422,
      code: 'INVALID_ACCOUNT_NUMBER',
    });
  }

  if (cleanAccount !== cleanConfirm) {
    throw new AppError('Account number and confirmation must match.', {
      statusCode: 422,
      code: 'ACCOUNT_NUMBER_MISMATCH',
    });
  }

  const cleanIfsc = String(ifsc ?? '').trim().toUpperCase();
  if (!IFSC_REGEX.test(cleanIfsc)) {
    throw new AppError('IFSC must be 11 characters matching ^[A-Z]{4}0[A-Z0-9]{6}$.', {
      statusCode: 422,
      code: 'INVALID_IFSC',
    });
  }

  const cleanBankName = bankName ? String(bankName).trim().slice(0, 120) : null;
  return {
    accountHolderName: cleanHolder,
    accountNumber: cleanAccount,
    ifsc: cleanIfsc,
    bankName: cleanBankName,
  };
}

function detectHolderNameMismatch(accountHolderName, userName) {
  if (!userName || !accountHolderName) return false;
  const userTokens = String(userName)
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const holderLower = String(accountHolderName).toLowerCase();
  if (!userTokens.length) return false;
  return !userTokens.some((token) => holderLower.includes(token));
}

/**
 * Provider abstraction for bank account verification.
 * PLUG-IN POINT: Replace simulated verification with Razorpay Fund Account
 * Validation (penny-drop) when going live with real payouts.
 */
export async function verifyBankAccountWithProvider({
  accountNumber,
  ifsc,
}) {
  if (accountNumber === TEST_FAILING_BANK_ACCOUNT_NUMBER) {
    return {
      status: BANK_VERIFICATION_STATUS.FAILED,
      reason: 'Simulated bank verification failed for test account ending 0999.',
    };
  }

  if (ACCOUNT_REGEX.test(accountNumber) && IFSC_REGEX.test(ifsc)) {
    return {
      status: BANK_VERIFICATION_STATUS.VERIFIED,
      reason: null,
    };
  }

  return {
    status: BANK_VERIFICATION_STATUS.FAILED,
    reason: 'Invalid account number or IFSC format.',
  };
}

export async function getPartnerBankDetails(partnerId) {
  const partner = await Partner.findById(partnerId).select('bankDetails').lean();
  if (!partner) {
    throw new AppError('Partner profile not found.', {
      statusCode: 404,
      code: 'PARTNER_NOT_FOUND',
    });
  }
  return toSafeBankDetails(partner.bankDetails);
}

export async function addPartnerBankDetails(
  {
    partnerId,
    userId,
    accountHolderName,
    accountNumber,
    confirmAccountNumber,
    ifsc,
    bankName = null,
  },
  now = new Date(),
) {
  const cleaned = validateBankInputs({
    accountHolderName,
    accountNumber,
    confirmAccountNumber,
    ifsc,
    bankName,
  });

  const [partner, user] = await Promise.all([
    Partner.findById(partnerId).select('+bankDetails.accountNumberEncrypted'),
    User.findById(userId).select('name email').lean(),
  ]);

  if (!partner) {
    throw new AppError('Partner profile not found.', {
      statusCode: 404,
      code: 'PARTNER_NOT_FOUND',
    });
  }

  if (partner.bankDetails?.accountNumberEncrypted || partner.bankDetails?.last4) {
    throw new AppError(
      'Bank details are already on file. Use the verified change flow with your password and email OTP.',
      { statusCode: 409, code: 'BANK_CHANGE_REQUIRES_OTP' },
    );
  }

  const encrypted = encryptAccountNumber(cleaned.accountNumber);
  const last4 = cleaned.accountNumber.slice(-4);
  const nameMismatchFlag = detectHolderNameMismatch(cleaned.accountHolderName, user?.name);
  const verification = await verifyBankAccountWithProvider({
    accountNumber: cleaned.accountNumber,
    ifsc: cleaned.ifsc,
  });

  const nextBank = {
    accountHolderName: cleaned.accountHolderName,
    accountNumberEncrypted: encrypted,
    last4,
    ifsc: cleaned.ifsc,
    bankName: cleaned.bankName,
    verificationStatus: verification.status,
    verifiedAt: verification.status === BANK_VERIFICATION_STATUS.VERIFIED ? now : null,
    failureReason: verification.reason ?? null,
    nameMismatchFlag,
    changeHistory: [
      {
        last4,
        ifsc: cleaned.ifsc,
        changedAt: now,
        changedBy: 'PARTNER',
      },
    ],
    auditLog: [
      {
        action: `BANK_ADDED_${verification.status}`,
        actor: `PARTNER:${partner._id.toString()}`,
        reason: verification.reason ?? (nameMismatchFlag ? 'Holder name mismatch flagged' : null),
        at: now,
      },
    ],
  };

  partner.bankDetails = nextBank;
  await partner.save();

  return toSafeBankDetails(partner.bankDetails);
}

export async function requestPartnerBankChangeOtp(userId) {
  return requestEmailOtp(userId);
}

export async function changePartnerBankDetails(
  {
    partnerId,
    userId,
    password,
    otp,
    accountHolderName,
    accountNumber,
    confirmAccountNumber,
    ifsc,
    bankName = null,
  },
  now = new Date(),
) {
  const user = await User.findById(userId).select('+passwordHash name email');
  if (!user) {
    throw new AppError('User account not found.', { statusCode: 404, code: 'USER_NOT_FOUND' });
  }

  const passwordOk = await bcrypt.compare(String(password ?? ''), user.passwordHash);
  if (!passwordOk) {
    throw new AppError('Current password is incorrect.', {
      statusCode: 401,
      code: 'INVALID_PASSWORD',
    });
  }

  await verifyEmailOtp({ userId, otp: String(otp ?? '').trim() });

  const cleaned = validateBankInputs({
    accountHolderName,
    accountNumber,
    confirmAccountNumber,
    ifsc,
    bankName,
  });

  const partner = await Partner.findById(partnerId).select('+bankDetails.accountNumberEncrypted');
  if (!partner) {
    throw new AppError('Partner profile not found.', {
      statusCode: 404,
      code: 'PARTNER_NOT_FOUND',
    });
  }

  const encrypted = encryptAccountNumber(cleaned.accountNumber);
  const last4 = cleaned.accountNumber.slice(-4);
  const nameMismatchFlag = detectHolderNameMismatch(cleaned.accountHolderName, user.name);

  const history = Array.isArray(partner.bankDetails?.changeHistory)
    ? [...partner.bankDetails.changeHistory]
    : [];
  history.push({
    last4,
    ifsc: cleaned.ifsc,
    changedAt: now,
    changedBy: 'PARTNER',
  });

  const auditLog = Array.isArray(partner.bankDetails?.auditLog)
    ? [...partner.bankDetails.auditLog]
    : [];
  auditLog.push({
    action: 'BANK_CHANGED_PENDING_REVERIFICATION',
    actor: `PARTNER:${partner._id.toString()}`,
    reason: nameMismatchFlag ? 'Holder name differs from verified profile' : 'Partner updated payout bank account',
    at: now,
  });

  partner.bankDetails = {
    accountHolderName: cleaned.accountHolderName,
    accountNumberEncrypted: encrypted,
    last4,
    ifsc: cleaned.ifsc,
    bankName: cleaned.bankName,
    verificationStatus: BANK_VERIFICATION_STATUS.PENDING,
    verifiedAt: null,
    failureReason: null,
    nameMismatchFlag,
    changeHistory: history,
    auditLog,
  };
  await partner.save();

  await notify({
    userId: user._id.toString(),
    type: 'BANK_ACCOUNT_CHANGED',
    title: 'Payout bank account changed',
    body: `Your payout bank account was changed to ending ${last4}`,
    sendEmail: true,
  });

  return toSafeBankDetails(partner.bankDetails);
}

export async function adminVerifyPartnerBankDetails(
  { partnerId, adminUserId, status, reason = '' },
  now = new Date(),
) {
  if (![BANK_VERIFICATION_STATUS.VERIFIED, BANK_VERIFICATION_STATUS.FAILED].includes(status)) {
    throw new AppError('Status must be VERIFIED or FAILED.', {
      statusCode: 400,
      code: 'INVALID_BANK_STATUS',
    });
  }

  const cleanReason = String(reason ?? '').trim();
  if (status === BANK_VERIFICATION_STATUS.FAILED && !cleanReason) {
    throw new AppError('A reason is required when marking bank details as FAILED.', {
      statusCode: 400,
      code: 'FAILURE_REASON_REQUIRED',
    });
  }

  const partner = await Partner.findById(partnerId);
  if (!partner || !partner.bankDetails?.last4) {
    throw new AppError('Partner bank details not found.', {
      statusCode: 404,
      code: 'BANK_DETAILS_NOT_FOUND',
    });
  }

  partner.bankDetails.verificationStatus = status;
  partner.bankDetails.verifiedAt = status === BANK_VERIFICATION_STATUS.VERIFIED ? now : null;
  partner.bankDetails.failureReason =
    status === BANK_VERIFICATION_STATUS.FAILED ? cleanReason : null;
  if (status === BANK_VERIFICATION_STATUS.VERIFIED) {
    partner.bankDetails.nameMismatchFlag = false;
  }

  const auditLog = Array.isArray(partner.bankDetails.auditLog)
    ? [...partner.bankDetails.auditLog]
    : [];
  auditLog.push({
    action: `ADMIN_BANK_${status}`,
    actor: `ADMIN:${adminUserId}`,
    reason: cleanReason || null,
    at: now,
  });
  partner.bankDetails.auditLog = auditLog;

  await partner.save();

  await notify({
    userId: partner.userId.toString(),
    type: `BANK_VERIFICATION_${status}`,
    title: status === BANK_VERIFICATION_STATUS.VERIFIED ? 'Bank details verified' : 'Bank verification failed',
    body:
      status === BANK_VERIFICATION_STATUS.VERIFIED
        ? `Your payout bank account ending ${partner.bankDetails.last4} is now verified.`
        : `Your payout bank account ending ${partner.bankDetails.last4} failed verification: ${cleanReason}`,
    sendEmail: true,
  });

  return toSafeBankDetails(partner.bankDetails);
}
