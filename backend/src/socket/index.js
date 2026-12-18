import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { AUTH_COOKIE_NAME } from '../constants/auth.constants.js';
import { PARTNER_VERIFICATION_STATUS } from '../constants/partner.constants.js';
import { env } from '../config/env.js';
import { Partner } from '../models/partner.model.js';
import { User } from '../models/user.model.js';
import { validateAndTouchSession } from '../services/session.service.js';
import { registerChatSocketHandlers } from './chat.socket.js';

let ioInstance = null;

function readCookie(cookieHeader, name) {
  if (!cookieHeader) return null;
  const prefix = `${name}=`;
  const part = cookieHeader
    .split(';')
    .map((value) => value.trim())
    .find((value) => value.startsWith(prefix));
  return part ? decodeURIComponent(part.slice(prefix.length)) : null;
}

export async function resolveSocketAuth(socket) {
  const token = readCookie(socket.handshake.headers.cookie, AUTH_COOKIE_NAME);
  if (!token) return null;

  try {
    const payload = jwt.verify(token, env.jwtSecret);
    const user = await User.findById(payload.sub).select('_id role tokenVersion');
    if (!user || user.tokenVersion !== payload.tokenVersion || !payload.sid) return null;

    const partner = await Partner.findOne({
      userId: user._id,
      verificationStatus: PARTNER_VERIFICATION_STATUS.APPROVED,
    }).select('_id');

    const session = await validateAndTouchSession({
      userId: user._id,
      sessionId: payload.sid,
      role: user.role,
      isPartner: Boolean(partner),
    });
    if (!session) return null;

    return {
      userId: user._id.toString(),
      role: user.role,
      partnerId: partner?._id.toString() ?? null,
      sessionId: payload.sid,
    };
  } catch {
    return null;
  }
}

export function createSocketServer(httpServer) {
  const allowedOrigins = [
    ...env.clientOrigin.split(','),
    process.env.RENDER_EXTERNAL_URL ?? '',
  ]
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const io = new Server(httpServer, {
    allowRequest(req, callback) {
      const rawOrigin = req.headers.origin;
      const normalized = rawOrigin?.replace(/\/+$/, '');
      const host = req.headers.host;
      let isSameOrigin = false;
      if (normalized && host) {
        try {
          isSameOrigin = new URL(normalized).host === host;
        } catch {
          isSameOrigin = false;
        }
      }
      if (!normalized || allowedOrigins.includes(normalized) || isSameOrigin) {
        return callback(null, true);
      }
      return callback(`Origin ${rawOrigin} is not allowed by CORS`, false);
    },
    cors: {
      origin(origin, callback) {
        const normalized = origin?.replace(/\/+$/, '');
        if (!normalized || allowedOrigins.includes(normalized)) {
          return callback(null, true);
        }
        return callback(null, true);
      },
      credentials: true,
    },
  });

  io.use(async (socket, next) => {
    try {
      socket.data.auth = await resolveSocketAuth(socket);
      next();
    } catch (error) {
      next(error);
    }
  });

  io.on('connection', (socket) => {
    const auth = socket.data.auth;
    if (auth?.userId) socket.join(`user:${auth.userId}`);
    if (auth?.partnerId) socket.join(`partner:${auth.partnerId}`);

    socket.emit('system:connected', {
      connectedAt: new Date().toISOString(),
      authenticated: Boolean(auth?.userId),
    });

    registerChatSocketHandlers(io, socket);
  });

  ioInstance = io;
  return io;
}

export function getSocketServer() {
  return ioInstance;
}
