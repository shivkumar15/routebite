import mongoose from 'mongoose';
import { PRICE_ADJUSTMENT_STATUS } from '../constants/delivery.constants.js';
import { DELIVERY_TYPE, ORDER_STATUS } from '../constants/order.constants.js';
import { RECOVERY_ACTOR, RECOVERY_EVENT } from '../constants/recovery.constants.js';

const pointSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['Point'],
      default: 'Point',
      required: true,
    },
    coordinates: {
      type: [Number],
      required: true,
      validate: {
        validator(value) {
          return (
            Array.isArray(value) &&
            value.length === 2 &&
            Number.isFinite(value[0]) &&
            Number.isFinite(value[1]) &&
            value[0] >= -180 &&
            value[0] <= 180 &&
            value[1] >= -90 &&
            value[1] <= 90
          );
        },
        message: 'Location coordinates must be [longitude, latitude].',
      },
    },
  },
  { _id: false },
);

function moneyField({ required = true, defaultValue } = {}) {
  const field = {
    type: Number,
    required,
    min: 0,
    validate: {
      validator(value) {
        return value == null || Number.isSafeInteger(value);
      },
      message: 'Money values must be integer paise.',
    },
  };

  if (defaultValue !== undefined) field.default = defaultValue;
  return field;
}

const pricingSchema = new mongoose.Schema(
  {
    estimatedFoodCostPaise: moneyField(),
    customerDeliveryChargePaise: moneyField({ defaultValue: 0 }),
    partnerBaseEarningPaise: moneyField({ defaultValue: 0 }),
    platformFeePaise: moneyField({ defaultValue: 0 }),
    estimatedCustomerTotalPaise: moneyField({ defaultValue: 0 }),
    finalCustomerTotalPaise: moneyField({ required: false }),
  },
  { _id: false },
);

const priceAdjustmentSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: Object.values(PRICE_ADJUSTMENT_STATUS),
      default: PRICE_ADJUSTMENT_STATUS.NONE,
      required: true,
    },
    actualFoodCostPaise: moneyField({ required: false }),
    differencePaise: {
      type: Number,
      default: null,
      validate: {
        validator(value) {
          return value == null || Number.isSafeInteger(value);
        },
        message: 'Price difference must be integer paise.',
      },
    },
    receiptAssetId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'UploadAsset',
      default: null,
    },
    quoteAssetId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'UploadAsset',
      default: null,
    },
    quotedAt: { type: Date, default: null },
    quotePaise: moneyField({ required: false }),
    paymentProofAssetId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'UploadAsset',
      default: null,
    },
    paymentProofSubmittedAt: { type: Date, default: null },
    amountPaidPaise: moneyField({ required: false }),
    finalChargedPaise: moneyField({ required: false }),
    differenceToPayPaise: moneyField({ required: false }),
    approvedAt: { type: Date, default: null },
    topupStatus: {
      type: String,
      enum: ['NONE', 'PENDING', 'PAID', 'FAILED', 'EXPIRED'],
      default: 'NONE',
    },
    topupDueAt: { type: Date, default: null },
    topupReminderSentAt: { type: Date, default: null },
    topupHalfwayReminderSentAt: { type: Date, default: null },
    topupFinalReminderSentAt: { type: Date, default: null },
    reportedProblemAt: { type: Date, default: null },
    reportedProblemMessage: { type: String, default: null, trim: true, maxlength: 500 },
    topupPausedAt: { type: Date, default: null },
    topupRemainingMs: { type: Number, default: null, min: 0 },
    foodPurchaseCommitted: { type: Boolean, default: false },
    reportedAt: { type: Date, default: null },
    approvalExpiresAt: { type: Date, default: null },
    resolvedAt: { type: Date, default: null },
    waivedDifferencePaise: { type: Number, default: 0, min: 0 },
    refundDuePaise: { type: Number, default: 0, min: 0 },
    refundDueAt: { type: Date, default: null },
    refundChoiceExpiresAt: { type: Date, default: null },
    refundChoice: {
      type: String,
      enum: ['NONE', 'REFUND_TO_ORIGINAL', 'WALLET_CREDIT', 'TIP_PARTNER'],
      default: 'NONE',
    },
    refundChoiceAt: { type: Date, default: null },
    refundedOrCreditedPaise: { type: Number, default: 0, min: 0 },
    disputedAt: { type: Date, default: null },
    disputeReason: { type: String, default: null, trim: true },
  },
  { _id: false },
);

const deliveryOtpSchema = new mongoose.Schema(
  {
    hash: { type: String, default: null, select: false },
    generatedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
    attempts: { type: Number, default: 0, min: 0 },
    usedAt: { type: Date, default: null },
  },
  { _id: false },
);

const recoverySchema = new mongoose.Schema(
  {
    lastEvent: {
      type: String,
      enum: Object.values(RECOVERY_EVENT),
      default: RECOVERY_EVENT.NONE,
      required: true,
    },
    lastActor: {
      type: String,
      enum: Object.values(RECOVERY_ACTOR),
      default: null,
    },
    reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
    foodReimbursementOnHold: { type: Boolean, default: false },
    occurredAt: { type: Date, default: null },
    rematchCount: { type: Number, default: 0, min: 0 },
    rematchDecisionExpiresAt: { type: Date, default: null },
    excludedPartnerIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Partner' }],
      default: [],
    },
  },
  { _id: false },
);

const orderSchema = new mongoose.Schema(
  {
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: Object.values(ORDER_STATUS),
      default: ORDER_STATUS.DRAFT,
      required: true,
      index: true,
    },
    vendorDisplayName: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 120,
    },
    requestedItems: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 2000,
    },
    pickupInstructions: {
      type: String,
      trim: true,
      maxlength: 500,
      default: '',
    },
    pickup: { type: pointSchema, required: true },
    pickupText: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 180,
    },
    drop: { type: pointSchema, required: true },
    dropText: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 180,
    },
    deliveryType: {
      type: String,
      enum: Object.values(DELIVERY_TYPE),
      required: true,
    },
    deliveryWindowStart: { type: Date, required: true },
    deliveryWindowEnd: { type: Date, required: true },
    assignedPartnerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Partner',
      default: null,
    },
    assignedTripId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Trip',
      default: null,
    },
    pricing: { type: pricingSchema, required: true },
    priceAdjustment: {
      type: priceAdjustmentSchema,
      default: () => ({}),
      required: true,
    },
    deliveryOtp: {
      type: deliveryOtpSchema,
      default: () => ({}),
      required: true,
    },
    recovery: {
      type: recoverySchema,
      default: () => ({}),
      required: true,
    },
    pickupStartedAt: { type: Date, default: null },
    pickedUpAt: { type: Date, default: null },
    deliveryStartedAt: { type: Date, default: null },
    deliveryOtpRequestedAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

orderSchema.index({ customerId: 1, createdAt: -1 });
orderSchema.index({ pickup: '2dsphere' });
orderSchema.index({ drop: '2dsphere' });
orderSchema.index({ status: 1, deliveryWindowStart: 1 });
orderSchema.index({ status: 1, 'priceAdjustment.approvalExpiresAt': 1 });
orderSchema.index({ status: 1, 'recovery.rematchDecisionExpiresAt': 1 });
orderSchema.index({ status: 1, 'deliveryOtp.expiresAt': 1 });
orderSchema.index({ 'recovery.excludedPartnerIds': 1 });

export const Order = mongoose.model('Order', orderSchema);
