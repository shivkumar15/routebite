import mongoose from 'mongoose';

const sessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    sessionIdHash: {
      type: String,
      required: true,
      unique: true,
    },
    userAgent: {
      type: String,
      default: 'Unknown device',
      maxlength: 512,
    },
    ip: {
      type: String,
      default: 'unknown',
      maxlength: 128,
    },
    createdAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    lastSeenAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
  },
  {
    versionKey: false,
  },
);

sessionSchema.index({ userId: 1, revokedAt: 1 });
sessionSchema.index({ expiresAt: 1 });

export const Session = mongoose.model('Session', sessionSchema);
