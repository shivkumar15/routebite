import mongoose from 'mongoose';
import { PAYOUT_STATUS } from '../constants/payout.constants.js';

function nonNegIntField(defaultValue = 0) {
  return {
    type: Number,
    default: defaultValue,
    required: true,
    min: 0,
    validate: {
      validator: Number.isSafeInteger,
      message: 'Amount must be a non-negative integer number of paise.',
    },
  };
}

const partnerPayoutSchema = new mongoose.Schema(
  {
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
      unique: true,
    },
    partnerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Partner',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: Object.values(PAYOUT_STATUS),
      default: PAYOUT_STATUS.PENDING,
      required: true,
      index: true,
    },
    foodReimbursementPaise: nonNegIntField(0),
    deliveryEarningPaise: nonNegIntField(0),
    incentivePaise: nonNegIntField(0),
    tipPaise: nonNegIntField(0),
    adjustmentPaise: {
      type: Number,
      default: 0,
      required: true,
      validate: {
        validator: Number.isSafeInteger,
        message: 'Adjustment must be an integer number of paise.',
      },
    },
    adjustmentReason: {
      type: String,
      trim: true,
      maxlength: 400,
      default: null,
    },
    totalPaise: nonNegIntField(0),
    bankLast4: {
      type: String,
      trim: true,
      maxlength: 4,
      default: null,
    },
    bankIfsc: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: 11,
      default: null,
    },
    provider: {
      type: String,
      default: 'SIMULATED',
      trim: true,
    },
    providerPayoutId: {
      type: String,
      trim: true,
      default: null,
    },
    utr: {
      type: String,
      trim: true,
      default: null,
    },
    retryCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    nextRetryAt: {
      type: Date,
      default: null,
    },
    processedAt: {
      type: Date,
      default: null,
    },
    paidAt: {
      type: Date,
      default: null,
    },
    failureReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
    auditLog: {
      type: [
        new mongoose.Schema(
          {
            action: { type: String, required: true },
            actor: { type: String, required: true },
            reason: { type: String, default: null },
            at: { type: Date, required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    dispute: {
      type: new mongoose.Schema(
        {
          disputedAt: { type: Date, default: null },
          reason: { type: String, trim: true, maxlength: 500, default: null },
          status: { type: String, enum: ['NONE', 'OPEN', 'RESOLVED'], default: 'NONE' },
        },
        { _id: false },
      ),
      default: () => ({ status: 'NONE' }),
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

partnerPayoutSchema.pre('validate', function enforceTotalInvariant(next) {
  const expectedTotal =
    Number(this.foodReimbursementPaise ?? 0) +
    Number(this.deliveryEarningPaise ?? 0) +
    Number(this.incentivePaise ?? 0) +
    Number(this.tipPaise ?? 0) +
    Number(this.adjustmentPaise ?? 0);

  if (this.totalPaise == null) {
    this.totalPaise = expectedTotal;
  }

  if (this.totalPaise !== expectedTotal) {
    return next(
      new Error(`PartnerPayout totalPaise (${this.totalPaise}) must equal sum of lines (${expectedTotal}).`),
    );
  }
  return next();
});

partnerPayoutSchema.index(
  { providerPayoutId: 1 },
  { unique: true, partialFilterExpression: { providerPayoutId: { $type: 'string' } } },
);
partnerPayoutSchema.index({ partnerId: 1, createdAt: -1 });
partnerPayoutSchema.index({ status: 1, createdAt: 1 });

export const PartnerPayout = mongoose.model('PartnerPayout', partnerPayoutSchema);
