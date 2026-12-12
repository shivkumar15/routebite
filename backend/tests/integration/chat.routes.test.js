import jwt from 'jsonwebtoken';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';
process.env.CLIENT_ORIGIN ??= 'http://localhost:5173';

const { AUTH_COOKIE_NAME } = await import('../../src/constants/auth.constants.js');
const { User } = await import('../../src/models/user.model.js');
const { default: app } = await import('../../src/app.js');

describe('Phase 17 chat route contract', () => {
  const orderId = '507f1f77bcf86cd799439011';

  test('chat endpoints require authentication', async () => {
    const [conv, msgs, send, read] = await Promise.all([
      request(app).get(`/api/v1/orders/${orderId}/chat`),
      request(app).get(`/api/v1/orders/${orderId}/chat/messages`),
      request(app).post(`/api/v1/orders/${orderId}/chat/messages`).send({ message: 'Hi' }),
      request(app).post(`/api/v1/orders/${orderId}/chat/read`),
    ]);

    for (const res of [conv, msgs, send, read]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('AUTH_REQUIRED');
    }
  });

  test('rejects invalid orderId, empty messages, and messages over 2000 chars', async () => {
    const userId = '507f1f77bcf86cd799439022';
    const token = jwt.sign(
      { sub: userId, role: 'USER', tokenVersion: 0 },
      process.env.JWT_SECRET,
      { expiresIn: '1h' },
    );

    const originalFindById = User.findById;
    User.findById = () => ({
      select: async () => ({
        _id: userId,
        role: 'USER',
        tokenVersion: 0,
      }),
    });

    try {
      const cookie = `${AUTH_COOKIE_NAME}=${token}`;

      const invalidIdRes = await request(app)
        .get('/api/v1/orders/not-a-valid-id/chat')
        .set('Cookie', cookie);
      expect(invalidIdRes.status).toBe(400);
      expect(invalidIdRes.body.error.code).toBe('VALIDATION_ERROR');

      const emptyRes = await request(app)
        .post(`/api/v1/orders/${orderId}/chat/messages`)
        .set('Cookie', cookie)
        .send({ message: '   ' });
      expect(emptyRes.status).toBe(400);
      expect(emptyRes.body.error.code).toBe('VALIDATION_ERROR');

      const tooLongRes = await request(app)
        .post(`/api/v1/orders/${orderId}/chat/messages`)
        .set('Cookie', cookie)
        .send({ message: 'a'.repeat(2001) });
      expect(tooLongRes.status).toBe(400);
      expect(tooLongRes.body.error.code).toBe('VALIDATION_ERROR');
    } finally {
      User.findById = originalFindById;
    }
  });
});
