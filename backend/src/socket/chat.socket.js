import mongoose from 'mongoose';
import {
  markConversationRead,
  resolveAuthorizedConversation,
} from '../services/chat.service.js';

const onlineSocketsByUser = new Map();

export function isUserOnline(userId) {
  if (!userId) return false;
  const sockets = onlineSocketsByUser.get(userId.toString());
  return Boolean(sockets && sockets.size > 0);
}

export function trackUserSocketConnected(userId, socketId) {
  if (!userId || !socketId) return false;
  const key = userId.toString();
  let sockets = onlineSocketsByUser.get(key);
  const wasOffline = !sockets || sockets.size === 0;
  if (!sockets) {
    sockets = new Set();
    onlineSocketsByUser.set(key, sockets);
  }
  sockets.add(socketId);
  return wasOffline;
}

export function trackUserSocketDisconnected(userId, socketId) {
  if (!userId || !socketId) return false;
  const key = userId.toString();
  const sockets = onlineSocketsByUser.get(key);
  if (!sockets) return false;
  sockets.delete(socketId);
  if (sockets.size === 0) {
    onlineSocketsByUser.delete(key);
    return true;
  }
  return false;
}

function emitSocketChatError(socket, orderId, error) {
  socket.emit('chat:error', {
    orderId: orderId ?? null,
    code: error?.code ?? 'CHAT_SOCKET_ERROR',
    message: error?.message ?? 'Chat operation failed.',
  });
}

function isValidOrderId(orderId) {
  return typeof orderId === 'string' && mongoose.Types.ObjectId.isValid(orderId);
}

export function registerChatSocketHandlers(io, socket) {
  const auth = socket.data.auth;
  const joinedConversations = new Map();

  if (auth?.userId) {
    const becameOnline = trackUserSocketConnected(auth.userId, socket.id);
    if (becameOnline) {
      socket.broadcast.emit('chat:presence:user', {
        online: true,
      });
    }
  }

  socket.on('chat:join', async (payload = {}, ack) => {
    const orderId = payload?.orderId;
    if (!auth?.userId || !isValidOrderId(orderId)) {
      const err = { code: 'CHAT_ACCESS_DENIED', message: 'Authentication and valid orderId are required.' };
      emitSocketChatError(socket, orderId, err);
      ack?.({ ok: false, error: err });
      return;
    }

    try {
      const { conversation, otherUserId } = await resolveAuthorizedConversation({
        orderId,
        userId: auth.userId,
      });

      const convId = conversation._id.toString();
      const room = `chat:conv:${convId}`;
      socket.join(room);
      joinedConversations.set(orderId, { convId, otherUserId });

      socket.emit('chat:presence', {
        orderId,
        conversationId: convId,
        online: isUserOnline(otherUserId),
      });

      io.to(`user:${otherUserId}`).emit('chat:presence', {
        orderId,
        conversationId: convId,
        online: isUserOnline(auth.userId),
      });

      ack?.({ ok: true, conversationId: convId });
    } catch (error) {
      emitSocketChatError(socket, orderId, error);
      ack?.({ ok: false, error: { code: error.code, message: error.message } });
    }
  });

  socket.on('chat:leave', (payload = {}) => {
    const orderId = payload?.orderId;
    const joined = joinedConversations.get(orderId);
    if (joined) {
      socket.leave(`chat:conv:${joined.convId}`);
      joinedConversations.delete(orderId);
    }
  });

  async function handleTyping(payload = {}, typing) {
    const orderId = payload?.orderId;
    if (!auth?.userId || !isValidOrderId(orderId)) return;

    try {
      const { conversation, callerRole, otherUserId } =
        await resolveAuthorizedConversation({
          orderId,
          userId: auth.userId,
          requireActive: true,
        });

      io.to(`user:${otherUserId}`).emit('chat:typing', {
        orderId,
        conversationId: conversation._id.toString(),
        senderRole: callerRole,
        typing,
      });
    } catch (error) {
      emitSocketChatError(socket, orderId, error);
    }
  }

  socket.on('chat:typing:start', (payload) => handleTyping(payload, true));
  socket.on('chat:typing:stop', (payload) => handleTyping(payload, false));

  socket.on('chat:read', async (payload = {}, ack) => {
    const orderId = payload?.orderId;
    if (!auth?.userId || !isValidOrderId(orderId)) return;

    try {
      const result = await markConversationRead({
        orderId,
        userId: auth.userId,
      });
      ack?.({ ok: true, ...result });
    } catch (error) {
      emitSocketChatError(socket, orderId, error);
      ack?.({ ok: false, error: { code: error.code, message: error.message } });
    }
  });

  socket.on('disconnect', () => {
    if (!auth?.userId) return;
    const wentOffline = trackUserSocketDisconnected(auth.userId, socket.id);
    if (wentOffline) {
      for (const [orderId, { convId, otherUserId }] of joinedConversations.entries()) {
        io.to(`user:${otherUserId}`).emit('chat:presence', {
          orderId,
          conversationId: convId,
          online: false,
        });
      }
    }
    joinedConversations.clear();
  });
}
