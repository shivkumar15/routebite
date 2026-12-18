import mongoose from 'mongoose';

const rateLimitSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
    },
    count: {
      type: Number,
      required: true,
      default: 1,
      min: 0,
    },
    resetAt: {
      type: Date,
      required: true,
    },
  },
  { versionKey: false },
);

rateLimitSchema.index({ resetAt: 1 }, { expireAfterSeconds: 0 });

export const RateLimitBucket = mongoose.model('RateLimitBucket', rateLimitSchema);
