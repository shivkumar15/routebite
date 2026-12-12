import { Router } from 'express';
import {
  login,
  logout,
  me,
  register,
  requestEmailVerification,
  requestPhoneVerification,
  verifyEmailVerification,
  verifyPhoneVerification,
} from '../controllers/auth.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { createRateLimiter } from '../middleware/security.middleware.js';
import { validateRequest } from '../middleware/validate.middleware.js';
import {
  emailOtpValidators,
  loginValidators,
  phoneOtpValidators,
  registerValidators,
} from '../validators/auth.validators.js';

const router = Router();
const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyPrefix: 'auth',
});
const otpRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyPrefix: 'auth-otp',
});

router.post('/register', authRateLimiter, registerValidators, validateRequest, register);
router.post('/login', authRateLimiter, loginValidators, validateRequest, login);
router.post('/logout', logout);
router.get('/me', requireAuth, me);

router.post('/email-otp/request', otpRateLimiter, requireAuth, requestEmailVerification);
router.post(
  '/email-otp/verify',
  otpRateLimiter,
  requireAuth,
  emailOtpValidators,
  validateRequest,
  verifyEmailVerification,
);

// Kept for future SMS-provider integration. The prototype UI uses email verification.
router.post('/phone-otp/request', requireAuth, requestPhoneVerification);
router.post(
  '/phone-otp/verify',
  requireAuth,
  phoneOtpValidators,
  validateRequest,
  verifyPhoneVerification,
);

export default router;
