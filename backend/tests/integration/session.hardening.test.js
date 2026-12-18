import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';
process.env.CLIENT_ORIGIN ??= 'http://localhost:5173';

const {
  AUTH_COOKIE_NAME,
  ADMIN_SESSION_IDLE_TIMEOUT_MS,
  PARTNER_SESSION_IDLE_TIMEOUT_MS,
  SESSION_IDLE_TIMEOUT_MS,
} = await import('../../src/constants/auth.constants.js');
const { Partner } = await import('../../src/models/partner.model.js');
const { Session } = await import('../../src/models/session.model.js');
const { User } = await import('../../src/models/user.model.js');
const { hashSessionId } = await import('../../src/services/session.service.js');
const { resolveSocketAuth } = await import('../../src/socket/index.js');
const { default: app } = await import('../../src/app.js');

function createInMemoryAuthStore() {
  const users = new Map();
  const sessions = new Map();
  let partnerUserIds = new Set();
  let seq = 1;

  const originals = {
    userFindOne: User.findOne,
    userFindById: User.findById,
    userUpdateOne: User.updateOne,
    partnerExists: Partner.exists,
    partnerFindOne: Partner.findOne,
    sessionCreate: Session.create,
    sessionFindOne: Session.findOne,
    sessionFind: Session.find,
    sessionFindOneAndUpdate: Session.findOneAndUpdate,
    sessionUpdateOne: Session.updateOne,
    sessionUpdateMany: Session.updateMany,
  };

  function seedUser({ id, name, email, phone, passwordHash, role = 'USER' }) {
    const user = {
      _id: id,
      name,
      email,
      emailVerified: true,
      phone,
      phoneVerified: true,
      passwordHash,
      role,
      tokenVersion: 0,
      loginSecurity: { failedAttempts: 0, lastFailedAt: null, lockedUntil: null },
      async save() {
        users.set(this._id, this);
        return this;
      },
    };
    users.set(id, user);
    return user;
  }

  function install() {
    User.findOne = (query) => ({
      select: async () => {
        for (const u of users.values()) {
          if (query.email && u.email === query.email) return u;
          if (query.phone && u.phone === query.phone) return u;
        }
        return null;
      },
    });
    User.findById = (id) => {
      const u = users.get(String(id)) ?? null;
      const chain = Promise.resolve(u);
      chain.select = async () => u;
      return chain;
    };
    User.updateOne = async (filter, update) => {
      const u = users.get(String(filter._id));
      if (u && update.$inc?.tokenVersion) {
        u.tokenVersion += update.$inc.tokenVersion;
      }
      return { modifiedCount: u ? 1 : 0 };
    };
    Partner.exists = async (filter) =>
      partnerUserIds.has(String(filter.userId)) ? { _id: 'partner-1' } : null;
    Partner.findOne = (filter) => ({
      select: async () =>
        partnerUserIds.has(String(filter.userId)) ? { _id: 'partner-1' } : null,
      lean: async () => null,
    });
    Session.create = async (doc) => {
      const id = `607f1f77bcf86cd7994390${String(seq++).padStart(2, '0')}`;
      const record = { ...doc, _id: id, userId: String(doc.userId) };
      sessions.set(id, record);
      return record;
    };
    Session.findOne = async (filter) => {
      for (const s of sessions.values()) {
        if (filter.userId && String(s.userId) !== String(filter.userId)) continue;
        if (filter.sessionIdHash && s.sessionIdHash !== filter.sessionIdHash) continue;
        return s;
      }
      return null;
    };
    Session.find = (filter) => {
      const matches = [...sessions.values()].filter((s) => {
        if (filter.userId && String(s.userId) !== String(filter.userId)) return false;
        if (filter.revokedAt === null && s.revokedAt !== null) return false;
        if (filter.expiresAt?.$gt && !(s.expiresAt > filter.expiresAt.$gt)) return false;
        if (filter.lastSeenAt?.$gte && !(s.lastSeenAt >= filter.lastSeenAt.$gte)) return false;
        return true;
      });
      return {
        sort() {
          return this;
        },
        lean: async () => matches,
      };
    };
    Session.findOneAndUpdate = async (filter, update) => {
      for (const s of sessions.values()) {
        if (filter._id && String(s._id) !== String(filter._id)) continue;
        if (filter.userId && String(s.userId) !== String(filter.userId)) continue;
        if (filter.sessionIdHash && s.sessionIdHash !== filter.sessionIdHash) continue;
        if (filter.revokedAt === null && s.revokedAt !== null) continue;
        Object.assign(s, update.$set);
        return s;
      }
      return null;
    };
    Session.updateOne = async (filter, update) => {
      const s = sessions.get(String(filter._id));
      if (s && (filter.revokedAt !== null || s.revokedAt === null)) {
        Object.assign(s, update.$set);
        return { modifiedCount: 1 };
      }
      return { modifiedCount: 0 };
    };
    Session.updateMany = async (filter, update) => {
      let modifiedCount = 0;
      for (const s of sessions.values()) {
        if (filter.userId && String(s.userId) !== String(filter.userId)) continue;
        if (filter.revokedAt === null && s.revokedAt !== null) continue;
        Object.assign(s, update.$set);
        modifiedCount += 1;
      }
      return { modifiedCount };
    };
  }

  function restore() {
    User.findOne = originals.userFindOne;
    User.findById = originals.userFindById;
    User.updateOne = originals.userUpdateOne;
    Partner.exists = originals.partnerExists;
    Partner.findOne = originals.partnerFindOne;
    Session.create = originals.sessionCreate;
    Session.findOne = originals.sessionFindOne;
    Session.find = originals.sessionFind;
    Session.findOneAndUpdate = originals.sessionFindOneAndUpdate;
    Session.updateOne = originals.sessionUpdateOne;
    Session.updateMany = originals.sessionUpdateMany;
  }

  return { users, sessions, partnerUserIds, seedUser, install, restore };
}

function extractAuthCookie(res) {
  const header = res.headers['set-cookie']?.[0] ?? '';
  return header.split(';')[0];
}

describe('Phase 1: Session and login hardening', () => {
  let store;
  let passwordHash;

  beforeAll(async () => {
    passwordHash = await bcrypt.hash('CorrectPass123!', 4);
  });

  beforeEach(() => {
    store = createInMemoryAuthStore();
    store.install();
  });

  afterEach(() => {
    store.restore();
  });

  test('logout invalidates old cookie on /api/v1/auth/me and on socket connect', async () => {
    const userId = '507f1f77bcf86cd799439011';
    store.seedUser({
      id: userId,
      name: 'Rider One',
      email: 'rider1@example.com',
      phone: '+919876543211',
      passwordHash,
    });

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ emailOrPhone: 'rider1@example.com', password: 'CorrectPass123!' });
    expect(loginRes.status).toBe(200);
    const cookie = extractAuthCookie(loginRes);
    expect(cookie).toContain(`${AUTH_COOKIE_NAME}=`);

    const meBefore = await request(app).get('/api/v1/auth/me').set('Cookie', cookie);
    expect(meBefore.status).toBe(200);

    const socketAuthBefore = await resolveSocketAuth({
      handshake: { headers: { cookie } },
    });
    expect(socketAuthBefore?.userId).toBe(userId);

    const logoutRes = await request(app).post('/api/v1/auth/logout').set('Cookie', cookie);
    expect(logoutRes.status).toBe(200);

    const meAfter = await request(app).get('/api/v1/auth/me').set('Cookie', cookie);
    expect(meAfter.status).toBe(401);
    expect(meAfter.body.error.code).toBe('INVALID_SESSION');

    const socketAuthAfter = await resolveSocketAuth({
      handshake: { headers: { cookie } },
    });
    expect(socketAuthAfter).toBeNull();
  });

  test('logout-all revokes all sessions and invalidates every device cookie', async () => {
    const userId = '507f1f77bcf86cd799439012';
    store.seedUser({
      id: userId,
      name: 'User Two',
      email: 'user2@example.com',
      phone: '+919876543212',
      passwordHash,
    });

    const login1 = await request(app)
      .post('/api/v1/auth/login')
      .set('User-Agent', 'Device-One')
      .send({ emailOrPhone: 'user2@example.com', password: 'CorrectPass123!' });
    const login2 = await request(app)
      .post('/api/v1/auth/login')
      .set('User-Agent', 'Device-Two')
      .send({ emailOrPhone: 'user2@example.com', password: 'CorrectPass123!' });

    const cookie1 = extractAuthCookie(login1);
    const cookie2 = extractAuthCookie(login2);

    const listRes = await request(app).get('/api/v1/auth/sessions').set('Cookie', cookie1);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.sessions).toHaveLength(2);

    const logoutAllRes = await request(app)
      .post('/api/v1/auth/logout-all')
      .set('Cookie', cookie1);
    expect(logoutAllRes.status).toBe(200);
    expect(logoutAllRes.body.data.revokedCount).toBe(2);

    const me1 = await request(app).get('/api/v1/auth/me').set('Cookie', cookie1);
    const me2 = await request(app).get('/api/v1/auth/me').set('Cookie', cookie2);
    expect(me1.status).toBe(401);
    expect(me2.status).toBe(401);
  });

  test('rejects expired, idle-expired (including shorter partner/admin idle), and revoked sessions', async () => {
    const userId = '507f1f77bcf86cd799439013';
    const user = store.seedUser({
      id: userId,
      name: 'Partner User',
      email: 'partner@example.com',
      phone: '+919876543213',
      passwordHash,
      role: 'USER',
    });
    store.partnerUserIds.add(userId);

    const sid = 'sid-idle-test';
    const session = await Session.create({
      userId,
      sessionIdHash: hashSessionId(sid),
      userAgent: 'TestBrowser',
      ip: '127.0.0.1',
      createdAt: new Date(),
      lastSeenAt: new Date(Date.now() - PARTNER_SESSION_IDLE_TIMEOUT_MS - 60_000),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      revokedAt: null,
    });

    const token = jwt.sign(
      { sub: userId, tokenVersion: user.tokenVersion, sid },
      process.env.JWT_SECRET,
      { expiresIn: '7d' },
    );
    const cookie = `${AUTH_COOKIE_NAME}=${token}`;

    // Partner idle window (12h) exceeded
    const idleRes = await request(app).get('/api/v1/auth/me').set('Cookie', cookie);
    expect(idleRes.status).toBe(401);
    expect(idleRes.body.error.code).toBe('INVALID_SESSION');

    // Refresh lastSeenAt within 12h but expire hard cap
    session.lastSeenAt = new Date();
    session.expiresAt = new Date(Date.now() - 1000);
    const expiredRes = await request(app).get('/api/v1/auth/me').set('Cookie', cookie);
    expect(expiredRes.status).toBe(401);

    // Valid expiresAt but revoked
    session.expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    session.revokedAt = new Date();
    const revokedRes = await request(app).get('/api/v1/auth/me').set('Cookie', cookie);
    expect(revokedRes.status).toBe(401);

    expect(ADMIN_SESSION_IDLE_TIMEOUT_MS).toBeLessThan(PARTNER_SESSION_IDLE_TIMEOUT_MS);
    expect(PARTNER_SESSION_IDLE_TIMEOUT_MS).toBeLessThan(SESSION_IDLE_TIMEOUT_MS);
  });

  test('locks account temporarily after repeated failed login attempts', async () => {
    const userId = '507f1f77bcf86cd799439014';
    store.seedUser({
      id: userId,
      name: 'Locked User',
      email: 'locked@example.com',
      phone: '+919876543214',
      passwordHash,
    });

    for (let i = 0; i < 4; i += 1) {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({ emailOrPhone: 'locked@example.com', password: 'WrongPassword!' });
      expect(res.status).toBe(401);
    }

    const fifthRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ emailOrPhone: 'locked@example.com', password: 'WrongPassword!' });
    expect(fifthRes.status).toBe(429);
    expect(fifthRes.body.error.code).toBe('ACCOUNT_LOCKED');

    // Even the correct password is blocked during lockout
    const lockedRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ emailOrPhone: 'locked@example.com', password: 'CorrectPass123!' });
    expect(lockedRes.status).toBe(429);
    expect(lockedRes.body.error.code).toBe('ACCOUNT_LOCKED');
  });
});
