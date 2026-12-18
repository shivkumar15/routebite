import mongoose from 'mongoose';
import { USER_ROLES } from '../constants/auth.constants.js';

const verificationSchema = new mongoose.Schema(
  {
    otpHash: { type: String, default: null, select: false },
    requestedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
    attempts: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
);

const loginSecuritySchema = new mongoose.Schema(
  {
    failedAttempts: { type: Number, default: 0, min: 0 },
    lastFailedAt: { type: Date, default: null },
    lockedUntil: { type: Date, default: null },
  },
  { _id: false },
);

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 80,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    emailVerified: {
      type: Boolean,
      default: false,
    },
    phone: {
      type: String,
      required: true,
      trim: true,
    },
    phoneVerified: {
      type: Boolean,
      default: false,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    role: {
      type: String,
      enum: Object.values(USER_ROLES),
      default: USER_ROLES.USER,
    },
    tokenVersion: {
      type: Number,
      default: 0,
      min: 0,
    },
    emailVerification: {
      type: verificationSchema,
      default: () => ({}),
    },
    phoneVerification: {
      type: verificationSchema,
      default: () => ({}),
    },
    loginSecurity: {
      type: loginSecuritySchema,
      default: () => ({}),
    },
    orderingBlockedReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ phone: 1 }, { unique: true });

export const User = mongoose.model('User', userSchema);
