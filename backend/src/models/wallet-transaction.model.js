import mongoose from 'mongoose';

/**
 * NOTE ON STORED-VALUE / WALLET COMPLIANCE:
 * Wallet credits represent stored value held on behalf of users. Before
 * deploying this feature in production, review and comply with applicable
 * prepaid payment instrument (PPI) / stored-value regulations in the target
 * jurisdiction (e.g., RBI Master Directions in India, KYC/limits, expiry,
 * and reconciliation requirements).
 */
const walletTransactionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ['CREDIT', 'DEBIT'],
      required: true,
    },
    amountPaise: {
      type: Number,
      required: true,
      min: 1,
    },
    reason: {
      type: String,
      required: true,
      trim: true,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

walletTransactionSchema.index({ orderId: 1, reason: 1 }, { unique: true });
walletTransactionSchema.index({ userId: 1, createdAt: -1 });

export const WalletTransaction = mongoose.model('WalletTransaction', walletTransactionSchema);
