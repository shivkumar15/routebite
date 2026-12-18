import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { RateLimitBucket } from '../models/rate-limit.model.js';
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
  keyGenerator = null,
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

  return async function rateLimiter(req, res, next) {
    if (skipInTest && env.nodeEnv === 'test') {
      return next();
    }

    const now = Date.now();
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const rawKey = typeof keyGenerator === 'function' ? keyGenerator(req) : clientIp;
    const key = `${keyPrefix}:${rawKey || clientIp}`;

    if (mongoose.connection.readyState === 1) {
      try {
        const nowDate = new Date(now);
        const resetDate = new Date(now + windowMs);
        let bucket = await RateLimitBucket.findOneAndUpdate(
          { key, resetAt: { $gt: nowDate } },
          { $inc: { count: 1 } },
          { returnDocument: 'after' },
        );

        if (!bucket) {
          bucket = await RateLimitBucket.findOneAndUpdate(
            { key },
            { $set: { count: 1, resetAt: resetDate } },
            { upsert: true, returnDocument: 'after' },
          );
        }

        if (bucket.count > max) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((bucket.resetAt.getTime() - now) / 1000),
          );
          res.setHeader('Retry-After', String(retryAfterSeconds));
          return next(
            new AppError('Too many requests. Please wait a moment and try again.', {
              statusCode: 429,
              code: 'RATE_LIMIT_EXCEEDED',
            }),
          );
        }

        return next();
      } catch {
        // Fall through to in-memory limiter if shared store fails transiently.
      }
    }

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
