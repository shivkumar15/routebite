import mongoose from 'mongoose';
import { PARTNER_REFUSAL_REASONS } from '../constants/recovery.constants.js';

const partnerRefusalSchema = new mongoose.Schema(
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
      index: true,
    },
    reasonCode: {
      type: String,
      enum: Object.values(PARTNER_REFUSAL_REASONS),
      required: true,
    },
    rawReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
    orderStatusAtRefusal: {
      type: String,
      required: true,
    },
    createdAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
  },
  { versionKey: false },
);

partnerRefusalSchema.index({ partnerId: 1, createdAt: -1 });

export const PartnerRefusal = mongoose.model('PartnerRefusal', partnerRefusalSchema);
