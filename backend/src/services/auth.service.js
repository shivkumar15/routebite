import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { User } from '../models/user.model.js';
import {
  USER_ROLES,
  AUTH_TOKEN_TTL,
  LOGIN_LOCKOUT_DURATION_MS,
  LOGIN_MAX_FAILED_ATTEMPTS,
} from '../constants/auth.constants.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/app-error.js';
import {
  sendEmailVerificationOtp,
  sendRegistrationWelcomeEmail,
} from './email.service.js';
import {
  createSession,
  disconnectUserSockets,
  revokeAllUserSessions,
  revokeSessionById,
} from './session.service.js';

const BCRYPT_ROUNDS = 12;
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

function toSafeUser(user) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    phone: user.phone,
    phoneVerified: user.phoneVerified,
    role: user.role,
  };
}

function signAuthToken(user, sessionId) {
  return jwt.sign(
    {
      sub: user._id.toString(),
      tokenVersion: user.tokenVersion,
      sid: sessionId,
    },
    env.jwtSecret,
    { expiresIn: AUTH_TOKEN_TTL },
  );
}

function hashPhoneOtp(userId, otp) {
  return crypto
    .createHmac('sha256', env.jwtSecret)
    .update(`${userId}:${otp}`)
    .digest('hex');
}

function hashEmailOtp(userId, otp) {
  return crypto
    .createHmac('sha256', env.jwtSecret)
    .update(`email:${userId}:${otp}`)
    .digest('hex');
}

function otpMatches(storedHash, suppliedHash) {
  return crypto.timingSafeEqual(
    Buffer.from(suppliedHash, 'hex'),
    Buffer.from(storedHash, 'hex'),
  );
}

function assertOtpCanBeRequested(requestedAt) {
  const now = Date.now();
  const lastRequestedAt = requestedAt?.getTime?.() ?? 0;

  if (lastRequestedAt && now - lastRequestedAt < OTP_COOLDOWN_MS) {
    throw new AppError('Please wait before requesting another verification code.', {
      statusCode: 429,
      code: 'OTP_REQUEST_TOO_SOON',
    });
  }

  return now;
}

function assertOtpIsUsable(verification) {
  if (!verification?.otpHash || !verification.expiresAt) {
    throw new AppError('Request a verification code first.', {
      statusCode: 422,
      code: 'OTP_NOT_REQUESTED',
    });
  }

  if (verification.expiresAt.getTime() <= Date.now()) {
    throw new AppError('The verification code has expired.', {
      statusCode: 422,
      code: 'OTP_EXPIRED',
    });
  }

  if (verification.attempts >= OTP_MAX_ATTEMPTS) {
    throw new AppError('Too many incorrect verification attempts.', {
      statusCode: 429,
      code: 'OTP_TOO_MANY_ATTEMPTS',
    });
  }
}

export async function registerUser({ name, email, phone, password, userAgent, ip }) {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedPhone = phone.trim();

  const existing = await User.findOne({
    $or: [{ email: normalizedEmail }, { phone: normalizedPhone }],
  }).lean();

  if (existing) {
    throw new AppError('An account already exists with this email or phone.', {
      statusCode: 409,
      code: 'ACCOUNT_ALREADY_EXISTS',
    });
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  let user;
  try {
    user = await User.create({
      name: name.trim(),
      email: normalizedEmail,
      phone: normalizedPhone,
      passwordHash,
      role: USER_ROLES.USER,
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw new AppError('An account already exists with this email or phone.', {
        statusCode: 409,
        code: 'ACCOUNT_ALREADY_EXISTS',
      });
    }
    throw error;
  }

  let welcomeEmailDelivery = 'failed';
  try {
    const emailResult = await sendRegistrationWelcomeEmail({
      email: user.email,
      name: user.name,
    });
    welcomeEmailDelivery = emailResult.delivery;
  } catch (error) {
    console.warn('Welcome email could not be sent after registration:', error?.message);
  }

  const { sessionId } = await createSession({ user, userAgent, ip });

  return {
    user: toSafeUser(user),
    token: signAuthToken(user, sessionId),
    welcomeEmailDelivery,
  };
}

export async function loginUser({ emailOrPhone, password, userAgent, ip }) {
  const identity = emailOrPhone.trim();
  const lookup = identity.includes('@')
    ? { email: identity.toLowerCase() }
    : { phone: identity };

  const user = await User.findOne(lookup).select('+passwordHash');

  if (!user) {
    throw new AppError('Invalid email/phone or password.', {
      statusCode: 401,
      code: 'INVALID_CREDENTIALS',
    });
  }

  const now = new Date();
  const lockedUntil = user.loginSecurity?.lockedUntil;
  if (lockedUntil && lockedUntil.getTime() > now.getTime()) {
    throw new AppError('Too many failed login attempts. Please try again later.', {
      statusCode: 429,
      code: 'ACCOUNT_LOCKED',
    });
  }

  const passwordMatches = await bcrypt.compare(password, user.passwordHash);

  if (!passwordMatches) {
    const previousFailures =
      lockedUntil && lockedUntil.getTime() <= now.getTime()
        ? 0
        : (user.loginSecurity?.failedAttempts ?? 0);
    const nextFailures = previousFailures + 1;
    const isNowLocked = nextFailures >= LOGIN_MAX_FAILED_ATTEMPTS;

    user.loginSecurity = {
      failedAttempts: nextFailures,
      lastFailedAt: now,
      lockedUntil: isNowLocked
        ? new Date(now.getTime() + LOGIN_LOCKOUT_DURATION_MS)
        : null,
    };
    await user.save();

    if (isNowLocked) {
      throw new AppError('Too many failed login attempts. Please try again later.', {
        statusCode: 429,
        code: 'ACCOUNT_LOCKED',
      });
    }

    throw new AppError('Invalid email/phone or password.', {
      statusCode: 401,
      code: 'INVALID_CREDENTIALS',
    });
  }

  if (user.loginSecurity?.failedAttempts || user.loginSecurity?.lockedUntil) {
    user.loginSecurity = {
      failedAttempts: 0,
      lastFailedAt: null,
      lockedUntil: null,
    };
    await user.save();
  }

  const { sessionId } = await createSession({ user, userAgent, ip, now });

  return {
    user: toSafeUser(user),
    token: signAuthToken(user, sessionId),
  };
}

export async function logoutByToken(token) {
  if (!token) return;
  try {
    const payload = jwt.verify(token, env.jwtSecret);
    if (payload?.sub && payload?.sid) {
      await revokeSessionById({ sessionId: payload.sid, userId: payload.sub });
      disconnectUserSockets({ userId: String(payload.sub), sessionId: payload.sid });
    }
  } catch {
    // Token already invalid/expired; cookie will still be cleared.
  }
}

export async function logoutAllSessionsForUser(userId) {
  const revokedCount = await revokeAllUserSessions(userId);
  disconnectUserSockets({ userId: String(userId) });
  return { revokedCount };
}

export async function getCurrentUser(userId) {
  const user = await User.findById(userId);

  if (!user) {
    throw new AppError('User account no longer exists.', {
      statusCode: 401,
      code: 'AUTH_USER_NOT_FOUND',
    });
  }

  return toSafeUser(user);
}

export async function requestEmailOtp(userId) {
  const user = await User.findById(userId);

  if (!user) {
    throw new AppError('User account no longer exists.', {
      statusCode: 401,
      code: 'AUTH_USER_NOT_FOUND',
    });
  }

  if (user.emailVerified) {
    return { alreadyVerified: true, expiresAt: null, delivery: null };
  }

  const now = assertOtpCanBeRequested(user.emailVerification?.requestedAt);
  const otp = String(crypto.randomInt(100000, 1000000));
  const expiresAt = new Date(now + OTP_TTL_MS);
  const otpHash = hashEmailOtp(user._id.toString(), otp);

  user.emailVerification = {
    otpHash,
    requestedAt: new Date(now),
    expiresAt,
    attempts: 0,
  };
  await user.save();

  try {
    const { delivery } = await sendEmailVerificationOtp({
      email: user.email,
      otp,
    });

    return { alreadyVerified: false, expiresAt, delivery };
  } catch (error) {
    user.emailVerification = {
      otpHash: null,
      requestedAt: null,
      expiresAt: null,
      attempts: 0,
    };
    await user.save().catch(() => {});
    throw error;
  }
}

export async function verifyEmailOtp({ userId, otp }) {
  const user = await User.findById(userId).select('+emailVerification.otpHash');

  if (!user) {
    throw new AppError('User account no longer exists.', {
      statusCode: 401,
      code: 'AUTH_USER_NOT_FOUND',
    });
  }

  if (user.emailVerified) return toSafeUser(user);

  const verification = user.emailVerification;
  assertOtpIsUsable(verification);

  const suppliedHash = hashEmailOtp(user._id.toString(), otp);

  if (!otpMatches(verification.otpHash, suppliedHash)) {
    verification.attempts += 1;
    await user.save();

    throw new AppError('Incorrect verification code.', {
      statusCode: 422,
      code: 'OTP_INVALID',
    });
  }

  user.emailVerified = true;
  user.emailVerification = {
    otpHash: null,
    requestedAt: null,
    expiresAt: null,
    attempts: 0,
  };
  await user.save();

  return toSafeUser(user);
}

export async function requestPhoneOtp(userId) {
  if (env.nodeEnv === 'production' && !env.allowDevFallbacks) {
    throw new AppError('SMS delivery is not configured yet.', {
      statusCode: 503,
      code: 'SMS_PROVIDER_NOT_CONFIGURED',
    });
  }

  const user = await User.findById(userId);

  if (!user) {
    throw new AppError('User account no longer exists.', {
      statusCode: 401,
      code: 'AUTH_USER_NOT_FOUND',
    });
  }

  if (user.phoneVerified) {
    return { alreadyVerified: true, expiresAt: null };
  }

  const now = assertOtpCanBeRequested(user.phoneVerification?.requestedAt);
  const otp = String(crypto.randomInt(100000, 1000000));
  const expiresAt = new Date(now + OTP_TTL_MS);

  user.phoneVerification = {
    otpHash: hashPhoneOtp(user._id.toString(), otp),
    requestedAt: new Date(now),
    expiresAt,
    attempts: 0,
  };
  await user.save();

  const maskedPhone = `${user.phone.slice(0, 3)}******${user.phone.slice(-2)}`;
  console.log(`RouteBite development phone OTP for ${maskedPhone}: ${otp}`);

  return { alreadyVerified: false, expiresAt };
}

export async function verifyPhoneOtp({ userId, otp }) {
  const user = await User.findById(userId).select('+phoneVerification.otpHash');

  if (!user) {
    throw new AppError('User account no longer exists.', {
      statusCode: 401,
      code: 'AUTH_USER_NOT_FOUND',
    });
  }

  if (user.phoneVerified) return toSafeUser(user);

  const verification = user.phoneVerification;
  assertOtpIsUsable(verification);

  const suppliedHash = hashPhoneOtp(user._id.toString(), otp);

  if (!otpMatches(verification.otpHash, suppliedHash)) {
    verification.attempts += 1;
    await user.save();

    throw new AppError('Incorrect verification code.', {
      statusCode: 422,
      code: 'OTP_INVALID',
    });
  }

  user.phoneVerified = true;
  user.phoneVerification = {
    otpHash: null,
    requestedAt: null,
    expiresAt: null,
    attempts: 0,
  };
  await user.save();

  return toSafeUser(user);
}
