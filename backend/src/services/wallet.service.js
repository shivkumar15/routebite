import mongoose from 'mongoose';
import { WalletTransaction } from '../models/wallet-transaction.model.js';
import { AppError } from '../utils/app-error.js';
import { emitToCustomer } from './realtime.service.js';

/**
 * Compute user wallet balance solely from the sum of WalletTransaction rows.
 * No stored balance field is kept on User to prevent drift.
 *
 * NOTE: Wallet balance is stored value; legal/regulatory compliance (e.g.,
 * prepaid payment instrument rules in the target country) must be verified
 * before production launch.
 */
export async function getWalletBalance(userId, session = null) {
  const objectUserId =
    typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;

  const agg = WalletTransaction.aggregate([
    { $match: { userId: objectUserId } },
    {
      $group: {
        _id: null,
        credits: {
          $sum: {
            $cond: [{ $eq: ['$type', 'CREDIT'] }, '$amountPaise', 0],
          },
        },
        debits: {
          $sum: {
            $cond: [{ $eq: ['$type', 'DEBIT'] }, '$amountPaise', 0],
          },
        },
      },
    },
  ]);

  if (session) {
    agg.session(session);
  }

  const rows = await agg;
  if (!rows.length) return 0;
  return Math.max(0, (rows[0].credits ?? 0) - (rows[0].debits ?? 0));
}

export async function getWalletSummary(userId, limit = 50) {
  const [balancePaise, transactions] = await Promise.all([
    getWalletBalance(userId),
    WalletTransaction.find({ userId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean(),
  ]);

  return {
    balancePaise,
    transactions,
  };
}

export async function creditWallet({
  userId,
  orderId,
  amountPaise,
  reason,
  session = null,
  emitEvent = true,
}) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new AppError('Wallet credit amount must be positive integer paise.', {
      statusCode: 400,
      code: 'INVALID_WALLET_AMOUNT',
    });
  }

  const existing = await WalletTransaction.findOne({ orderId, reason }).session(session);
  if (existing) {
    const balancePaise = await getWalletBalance(userId, session);
    return { transaction: existing, alreadyApplied: true, balancePaise };
  }

  let transaction;
  try {
    const [created] = await WalletTransaction.create(
      [
        {
          userId,
          orderId,
          type: 'CREDIT',
          amountPaise,
          reason,
        },
      ],
      session ? { session } : undefined,
    );
    transaction = created;
  } catch (error) {
    if (error?.code === 11000) {
      const dup = await WalletTransaction.findOne({ orderId, reason }).session(session);
      const balancePaise = await getWalletBalance(userId, session);
      return { transaction: dup, alreadyApplied: true, balancePaise };
    }
    throw error;
  }

  const balancePaise = await getWalletBalance(userId, session);

  if (emitEvent) {
    emitToCustomer(userId.toString(), 'wallet:credited', {
      orderId: orderId.toString(),
      amountPaise,
      balancePaise,
      reason,
      createdAt: transaction.createdAt,
    });
  }

  return { transaction, alreadyApplied: false, balancePaise };
}

export async function debitWallet({
  userId,
  orderId,
  amountPaise,
  reason,
  session = null,
}) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new AppError('Wallet debit amount must be positive integer paise.', {
      statusCode: 400,
      code: 'INVALID_WALLET_AMOUNT',
    });
  }

  const existing = await WalletTransaction.findOne({ orderId, reason }).session(session);
  if (existing) {
    const balancePaise = await getWalletBalance(userId, session);
    return { transaction: existing, alreadyApplied: true, balancePaise };
  }

  const currentBalance = await getWalletBalance(userId, session);
  if (currentBalance < amountPaise) {
    throw new AppError('Insufficient wallet balance for this payment.', {
      statusCode: 409,
      code: 'INSUFFICIENT_WALLET_BALANCE',
    });
  }

  let transaction;
  try {
    const [created] = await WalletTransaction.create(
      [
        {
          userId,
          orderId,
          type: 'DEBIT',
          amountPaise,
          reason,
        },
      ],
      session ? { session } : undefined,
    );
    transaction = created;
  } catch (error) {
    if (error?.code === 11000) {
      const dup = await WalletTransaction.findOne({ orderId, reason }).session(session);
      const balancePaise = await getWalletBalance(userId, session);
      return { transaction: dup, alreadyApplied: true, balancePaise };
    }
    throw error;
  }

  const balancePaise = await getWalletBalance(userId, session);
  return { transaction, alreadyApplied: false, balancePaise };
}
