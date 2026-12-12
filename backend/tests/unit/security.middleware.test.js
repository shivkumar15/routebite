import { jest } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';

const { createRateLimiter, securityHeaders } = await import(
  '../../src/middleware/security.middleware.js'
);

describe('security.middleware', () => {
  test('securityHeaders sets defensive HTTP headers', () => {
    const headers = {};
    const res = {
      setHeader(name, value) {
        headers[name] = value;
      },
    };
    const next = jest.fn();

    securityHeaders({}, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['Permissions-Policy']).toBe('geolocation=(self)');
  });

  test('createRateLimiter blocks requests exceeding max within window', () => {
    const limiter = createRateLimiter({
      windowMs: 60_000,
      max: 2,
      keyPrefix: 'test-limiter',
      skipInTest: false,
    });

    const headers = {};
    const req = { ip: '127.0.0.1' };
    const res = {
      setHeader(name, value) {
        headers[name] = value;
      },
    };

    const next1 = jest.fn();
    const next2 = jest.fn();
    const next3 = jest.fn();

    limiter(req, res, next1);
    limiter(req, res, next2);
    limiter(req, res, next3);

    expect(next1).toHaveBeenCalledWith();
    expect(next2).toHaveBeenCalledWith();
    expect(next3).toHaveBeenCalledTimes(1);
    const error = next3.mock.calls[0][0];
    expect(error.statusCode).toBe(429);
    expect(error.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(Number(headers['Retry-After'])).toBeGreaterThanOrEqual(1);
  });
});
