import {
  AUTH_COOKIE_MAX_AGE_MS,
  AUTH_COOKIE_NAME,
} from '../constants/auth.constants.js';
import { env } from '../config/env.js';
import {
  getCurrentUser,
  loginUser,
  logoutAllSessionsForUser,
  logoutByToken,
  registerUser,
  requestEmailOtp,
  requestPhoneOtp,
  verifyEmailOtp,
  verifyPhoneOtp,
} from '../services/auth.service.js';
import { getPartnerCapabilityForUser } from '../services/partner.service.js';
import {
  disconnectUserSockets,
  listUserSessions,
  revokeSessionByObjectId,
} from '../services/session.service.js';

function cookieOptions() {
  return {
    httpOnly: true,
    secure: env.nodeEnv === 'production',
    sameSite: 'lax',
    maxAge: AUTH_COOKIE_MAX_AGE_MS,
    path: '/',
  };
}

function setAuthCookie(res, token) {
  res.cookie(AUTH_COOKIE_NAME, token, cookieOptions());
}

export async function register(req, res, next) {
  try {
    const result = await registerUser({
      ...req.body,
      userAgent: req.get('user-agent'),
      ip: req.ip,
    });
    setAuthCookie(res, result.token);

    res.status(201).json({
      success: true,
      message: 'Account registered successfully.',
      data: {
        user: result.user,
        welcomeEmailDelivery: result.welcomeEmailDelivery,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function login(req, res, next) {
  try {
    const result = await loginUser({
      ...req.body,
      userAgent: req.get('user-agent'),
      ip: req.ip,
    });
    setAuthCookie(res, result.token);

    res.status(200).json({
      success: true,
      data: { user: result.user },
    });
  } catch (error) {
    next(error);
  }
}

export async function logout(req, res, next) {
  try {
    await logoutByToken(req.cookies?.[AUTH_COOKIE_NAME]);
    res.clearCookie(AUTH_COOKIE_NAME, {
      httpOnly: true,
      secure: env.nodeEnv === 'production',
      sameSite: 'lax',
      path: '/',
    });

    res.status(200).json({
      success: true,
      data: null,
    });
  } catch (error) {
    next(error);
  }
}

export async function logoutAll(req, res, next) {
  try {
    const result = await logoutAllSessionsForUser(req.auth.userId);
    res.clearCookie(AUTH_COOKIE_NAME, {
      httpOnly: true,
      secure: env.nodeEnv === 'production',
      sameSite: 'lax',
      path: '/',
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function sessions(req, res, next) {
  try {
    const items = await listUserSessions({
      userId: req.auth.userId,
      currentSessionId: req.auth.sessionId,
      role: req.auth.role,
      isPartner: req.auth.isPartner,
    });

    res.status(200).json({
      success: true,
      data: { sessions: items },
    });
  } catch (error) {
    next(error);
  }
}

export async function revokeSession(req, res, next) {
  try {
    const revoked = await revokeSessionByObjectId({
      id: req.params.sessionId,
      userId: req.auth.userId,
    });

    if (revoked && req.params.sessionId === req.auth.sessionDbId) {
      disconnectUserSockets({ userId: req.auth.userId, sessionId: req.auth.sessionId });
      res.clearCookie(AUTH_COOKIE_NAME, {
        httpOnly: true,
        secure: env.nodeEnv === 'production',
        sameSite: 'lax',
        path: '/',
      });
    }

    res.status(200).json({
      success: true,
      data: { revoked: Boolean(revoked) },
    });
  } catch (error) {
    next(error);
  }
}

export async function me(req, res, next) {
  try {
    const [user, partner] = await Promise.all([
      getCurrentUser(req.auth.userId),
      getPartnerCapabilityForUser(req.auth.userId),
    ]);

    res.status(200).json({
      success: true,
      data: { user, partner },
    });
  } catch (error) {
    next(error);
  }
}

export async function requestEmailVerification(req, res, next) {
  try {
    const result = await requestEmailOtp(req.auth.userId);

    res.status(200).json({
      success: true,
      message: result.alreadyVerified
        ? 'Email is already verified.'
        : 'Verification OTP sent to your registered email.',
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function verifyEmailVerification(req, res, next) {
  try {
    const user = await verifyEmailOtp({
      userId: req.auth.userId,
      otp: req.body.otp,
    });

    res.status(200).json({
      success: true,
      data: { user },
    });
  } catch (error) {
    next(error);
  }
}

export async function requestPhoneVerification(req, res, next) {
  try {
    const result = await requestPhoneOtp(req.auth.userId);

    res.status(200).json({
      success: true,
      message: result.alreadyVerified
        ? 'Email is already verified.'
        : 'Verification OTP sent to your registered email.',
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function verifyPhoneVerification(req, res, next) {
  try {
    const user = await verifyPhoneOtp({
      userId: req.auth.userId,
      otp: req.body.otp,
    });

    res.status(200).json({
      success: true,
      data: { user },
    });
  } catch (error) {
    next(error);
  }
}
