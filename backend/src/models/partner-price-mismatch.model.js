import mongoose from 'mongoose';

const partnerPriceMismatchSchema = new mongoose.Schema(
  {
    partnerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Partner',
      required: true,
      index: true,
    },
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
    },
    quotePaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    proofPaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    differencePaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
  },
);

partnerPriceMismatchSchema.index({ partnerId: 1, createdAt: -1 });
partnerPriceMismatchSchema.index({ orderId: 1 }, { unique: true });

export const PartnerPriceMismatch = mongoose.model(
  'PartnerPriceMismatch',
  partnerPriceMismatchSchema,
);
