import { env } from '../config/env.js';
import { AppError } from '../utils/app-error.js';

export function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(self)');
  next();
}

export function createRateLimiter({
  windowMs = 15 * 60 * 1000,
  max = 30,
  keyPrefix = 'global',
  skipInTest = true,
} = {}) {
  const hits = new Map();

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (now >= entry.resetAt) {
        hits.delete(key);
      }
    }
  }, windowMs);
  cleanupTimer.unref?.();

  return function rateLimiter(req, res, next) {
    if (skipInTest && env.nodeEnv === 'test') {
      return next();
    }

    const now = Date.now();
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${clientIp}`;
    const existing = hits.get(key);

    if (!existing || now >= existing.resetAt) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    existing.count += 1;

    if (existing.count > max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return next(
        new AppError('Too many requests. Please wait a moment and try again.', {
          statusCode: 429,
          code: 'RATE_LIMIT_EXCEEDED',
        }),
      );
    }

    return next();
  };
}
