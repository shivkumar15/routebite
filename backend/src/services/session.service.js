import crypto from 'node:crypto';
import {
  ADMIN_SESSION_IDLE_TIMEOUT_MS,
  AUTH_COOKIE_MAX_AGE_MS,
  PARTNER_SESSION_IDLE_TIMEOUT_MS,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_TOUCH_INTERVAL_MS,
  USER_ROLES,
} from '../constants/auth.constants.js';
import { Session } from '../models/session.model.js';
import { User } from '../models/user.model.js';
import { getSocketServer } from '../socket/index.js';

export function hashSessionId(sessionId) {
  return crypto.createHash('sha256').update(String(sessionId)).digest('hex');
}

export function getIdleTimeoutMs(role, isPartner = false) {
  if (role === USER_ROLES.ADMIN) return ADMIN_SESSION_IDLE_TIMEOUT_MS;
  if (isPartner) return PARTNER_SESSION_IDLE_TIMEOUT_MS;
  return SESSION_IDLE_TIMEOUT_MS;
}

function normalizeUserAgent(userAgent) {
  const value = String(userAgent ?? '').trim();
  return value ? value.slice(0, 512) : 'Unknown device';
}

function normalizeIp(ip) {
  const value = String(ip ?? '').trim();
  return value ? value.slice(0, 128) : 'unknown';
}

export async function createSession({ user, userAgent, ip, now = new Date() }) {
  const sessionId = crypto.randomBytes(32).toString('hex');
  const session = await Session.create({
    userId: user._id,
    sessionIdHash: hashSessionId(sessionId),
    userAgent: normalizeUserAgent(userAgent),
    ip: normalizeIp(ip),
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + AUTH_COOKIE_MAX_AGE_MS),
    revokedAt: null,
  });

  return { session, sessionId };
}

export async function validateAndTouchSession({
  userId,
  sessionId,
  role,
  isPartner = false,
  now = new Date(),
  touch = true,
}) {
  if (!userId || !sessionId) return null;

  const session = await Session.findOne({
    userId,
    sessionIdHash: hashSessionId(sessionId),
  });

  if (!session || session.revokedAt) return null;
  if (session.expiresAt && session.expiresAt.getTime() <= now.getTime()) return null;

  const idleMs = getIdleTimeoutMs(role, isPartner);
  if (now.getTime() - session.lastSeenAt.getTime() > idleMs) {
    return null;
  }

  if (touch && now.getTime() - session.lastSeenAt.getTime() >= SESSION_TOUCH_INTERVAL_MS) {
    await Session.updateOne(
      { _id: session._id, revokedAt: null },
      { $set: { lastSeenAt: now } },
    );
    session.lastSeenAt = now;
  }

  return session;
}

export async function revokeSessionById({ sessionId, userId = null, now = new Date() }) {
  if (!sessionId) return null;

  const filter = {
    sessionIdHash: hashSessionId(sessionId),
    revokedAt: null,
  };
  if (userId) filter.userId = userId;

  return Session.findOneAndUpdate(
    filter,
    { $set: { revokedAt: now } },
    { returnDocument: 'after' },
  );
}

export async function revokeSessionByObjectId({ id, userId, now = new Date() }) {
  return Session.findOneAndUpdate(
    { _id: id, userId, revokedAt: null },
    { $set: { revokedAt: now } },
    { returnDocument: 'after' },
  );
}

export async function revokeAllUserSessions(userId, now = new Date()) {
  const result = await Session.updateMany(
    { userId, revokedAt: null },
    { $set: { revokedAt: now } },
  );
  await User.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
  return result.modifiedCount ?? 0;
}

export async function listUserSessions({
  userId,
  currentSessionId = null,
  role = USER_ROLES.USER,
  isPartner = false,
  now = new Date(),
}) {
  const idleCutoff = new Date(now.getTime() - getIdleTimeoutMs(role, isPartner));
  const currentHash = currentSessionId ? hashSessionId(currentSessionId) : null;

  const sessions = await Session.find({
    userId,
    revokedAt: null,
    expiresAt: { $gt: now },
    lastSeenAt: { $gte: idleCutoff },
  })
    .sort({ lastSeenAt: -1 })
    .lean();

  return sessions.map((session) => ({
    id: session._id.toString(),
    userAgent: session.userAgent,
    ip: session.ip,
    createdAt: session.createdAt,
    lastSeenAt: session.lastSeenAt,
    expiresAt: session.expiresAt,
    isCurrent: Boolean(currentHash && session.sessionIdHash === currentHash),
  }));
}

export function disconnectUserSockets({ userId, sessionId = null }) {
  const io = getSocketServer();
  if (!io || !userId) return 0;

  const room = io.sockets.adapter.rooms.get(`user:${userId}`);
  if (!room) return 0;

  let disconnected = 0;
  for (const socketId of room) {
    const socket = io.sockets.sockets.get(socketId);
    if (!socket) continue;
    if (sessionId && socket.data?.auth?.sessionId !== sessionId) continue;
    socket.disconnect(true);
    disconnected += 1;
  }

  return disconnected;
}
