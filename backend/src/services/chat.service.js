import mongoose from 'mongoose';
import {
  CHAT_ACTIVE_ORDER_STATUSES,
  CHAT_CONVERSATION_STATUS,
  CHAT_LIMITS,
  CHAT_SENDER_ROLE,
  CHAT_VISIBLE_ORDER_STATUSES,
} from '../constants/chat.constants.js';
import { ChatConversation } from '../models/chat-conversation.model.js';
import { ChatMessage } from '../models/chat-message.model.js';
import { Order } from '../models/order.model.js';
import { Partner } from '../models/partner.model.js';
import { User } from '../models/user.model.js';
import { getSocketServer } from '../socket/index.js';
import { AppError } from '../utils/app-error.js';

function toFirstName(fullName, fallback = 'Customer') {
  const trimmed = String(fullName ?? '').trim();
  if (!trimmed) return fallback;
  return trimmed.split(/\s+/)[0];
}

function toInitials(name, fallback = 'RB') {
  const parts = String(name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return fallback;
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function toSafeMessage(doc) {
  return {
    id: doc._id.toString(),
    conversationId: doc.conversationId.toString(),
    orderId: doc.orderId.toString(),
    senderRole: doc.senderRole,
    message: doc.message,
    clientMessageId: doc.clientMessageId ?? null,
    readAt: doc.readAt ?? null,
    createdAt: doc.createdAt,
  };
}

function emitToUser(userId, eventName, payload) {
  if (!userId) return;
  getSocketServer()?.to(`user:${userId.toString()}`).emit(eventName, payload);
}

async function buildParticipantProfiles(conversation) {
  const [customerUser, partnerUser] = await Promise.all([
    User.findById(conversation.customerId).select('name').lean(),
    User.findById(conversation.partnerUserId).select('name').lean(),
  ]);

  const customerFirstName = toFirstName(customerUser?.name, 'Customer');
  const partnerName = String(partnerUser?.name ?? '').trim() || 'Delivery Partner';

  return {
    customer: {
      name: customerFirstName,
      initials: toInitials(customerUser?.name, 'CU'),
      roleLabel: 'Customer',
    },
    partner: {
      name: partnerName,
      initials: toInitials(partnerName, 'DP'),
      roleLabel: 'Delivery Partner',
    },
  };
}

function toSafeConversation({
  conversation,
  order,
  callerRole,
  unreadCount = 0,
  participants,
}) {
  const isWritable =
    conversation.status === CHAT_CONVERSATION_STATUS.ACTIVE &&
    CHAT_ACTIVE_ORDER_STATUSES.includes(order.status);

  return {
    id: conversation._id.toString(),
    orderId: conversation.orderId.toString(),
    assignmentNumber: conversation.assignmentNumber,
    status: isWritable ? CHAT_CONVERSATION_STATUS.ACTIVE : CHAT_CONVERSATION_STATUS.CLOSED,
    orderStatus: order.status,
    isWritable,
    closedReason: conversation.closedReason ?? null,
    closedAt: conversation.closedAt ?? null,
    lastMessage: conversation.lastMessage ?? null,
    lastMessageAt: conversation.lastMessageAt ?? null,
    lastMessageSenderRole: conversation.lastMessageSenderRole ?? null,
    customerLastReadAt: conversation.customerLastReadAt ?? null,
    partnerLastReadAt: conversation.partnerLastReadAt ?? null,
    unreadCount,
    callerRole,
    counterpart:
      callerRole === CHAT_SENDER_ROLE.CUSTOMER ? participants.partner : participants.customer,
    orderContext: {
      vendorDisplayName: order.vendorDisplayName,
      pickupLabel: order.pickupText,
      dropLabel: order.dropText,
    },
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
  };
}

export async function ensureConversationForAssignment({ order, partner, session = null }) {
  const assignmentNumber = order.recovery?.rematchCount ?? 0;
  const filter = {
    orderId: order._id,
    assignmentNumber,
  };
  const insertDoc = {
    orderId: order._id,
    assignmentNumber,
    customerId: order.customerId,
    partnerId: partner._id,
    partnerUserId: partner.userId,
    status: CHAT_CONVERSATION_STATUS.ACTIVE,
  };

  try {
    return await ChatConversation.findOneAndUpdate(
      filter,
      { $setOnInsert: insertDoc },
      { upsert: true, returnDocument: 'after', session },
    );
  } catch (error) {
    if (error?.code === 11000) {
      return ChatConversation.findOne(filter).session(session);
    }
    throw error;
  }
}

export async function closeConversationsForOrder({
  orderId,
  reason,
  now = new Date(),
  session = null,
}) {
  const active = await ChatConversation.find({
    orderId,
    status: CHAT_CONVERSATION_STATUS.ACTIVE,
  }).session(session);

  if (active.length === 0) return [];

  await ChatConversation.updateMany(
    {
      _id: { $in: active.map((doc) => doc._id) },
      status: CHAT_CONVERSATION_STATUS.ACTIVE,
    },
    {
      $set: {
        status: CHAT_CONVERSATION_STATUS.CLOSED,
        closedReason: reason,
        closedAt: now,
      },
    },
    { session },
  );

  return active.map((doc) => ({
    id: doc._id.toString(),
    orderId: doc.orderId.toString(),
    customerId: doc.customerId.toString(),
    partnerUserId: doc.partnerUserId.toString(),
    closedReason: reason,
    closedAt: now,
  }));
}

export async function emitChatConversationReady({ order, conversation }) {
  if (!order || !conversation) return;
  const participants = await buildParticipantProfiles(conversation);

  const customerPayload = toSafeConversation({
    conversation,
    order,
    callerRole: CHAT_SENDER_ROLE.CUSTOMER,
    unreadCount: 0,
    participants,
  });
  const partnerPayload = toSafeConversation({
    conversation,
    order,
    callerRole: CHAT_SENDER_ROLE.PARTNER,
    unreadCount: 0,
    participants,
  });

  emitToUser(conversation.customerId, 'chat:conversation:ready', {
    orderId: order._id.toString(),
    conversation: customerPayload,
  });
  emitToUser(conversation.partnerUserId, 'chat:conversation:ready', {
    orderId: order._id.toString(),
    conversation: partnerPayload,
  });
}

export function emitChatConversationsClosed(closedList) {
  for (const item of closedList ?? []) {
    const payload = {
      orderId: item.orderId,
      conversationId: item.id,
      status: CHAT_CONVERSATION_STATUS.CLOSED,
      closedReason: item.closedReason,
      closedAt: item.closedAt,
    };
    emitToUser(item.customerId, 'chat:conversation:closed', payload);
    emitToUser(item.partnerUserId, 'chat:conversation:closed', payload);
  }
}

export async function resolveAuthorizedConversation({
  orderId,
  userId,
  requireActive = false,
}) {
  const order = await Order.findById(orderId);
  if (!order) {
    throw new AppError('Order not found.', {
      statusCode: 404,
      code: 'ORDER_NOT_FOUND',
    });
  }

  if (!CHAT_VISIBLE_ORDER_STATUSES.includes(order.status)) {
    throw new AppError('Chat becomes available once a delivery partner is assigned.', {
      statusCode: 409,
      code: 'CHAT_NOT_AVAILABLE',
    });
  }

  const normalizedUserId = userId.toString();
  const isCustomer = order.customerId.toString() === normalizedUserId;
  let callerRole = isCustomer ? CHAT_SENDER_ROLE.CUSTOMER : null;
  let assignedPartner = null;

  if (!isCustomer) {
    if (!order.assignedPartnerId) {
      throw new AppError('You are not authorized to access this delivery chat.', {
        statusCode: 403,
        code: 'CHAT_ACCESS_DENIED',
      });
    }

    assignedPartner = await Partner.findById(order.assignedPartnerId).select('_id userId');
    if (!assignedPartner || assignedPartner.userId.toString() !== normalizedUserId) {
      throw new AppError('You are not authorized to access this delivery chat.', {
        statusCode: 403,
        code: 'CHAT_ACCESS_DENIED',
      });
    }
    callerRole = CHAT_SENDER_ROLE.PARTNER;
  }

  const assignmentNumber = order.recovery?.rematchCount ?? 0;
  let conversation = await ChatConversation.findOne({
    orderId: order._id,
    assignmentNumber,
  });

  if (!conversation && order.assignedPartnerId) {
    const partnerForOrder =
      assignedPartner ??
      (await Partner.findById(order.assignedPartnerId).select('_id userId'));
    if (partnerForOrder) {
      conversation = await ensureConversationForAssignment({
        order,
        partner: partnerForOrder,
      });
    }
  }

  if (!conversation) {
    throw new AppError('Chat is not available for this order.', {
      statusCode: 404,
      code: 'CHAT_NOT_FOUND',
    });
  }

  const isWritable =
    conversation.status === CHAT_CONVERSATION_STATUS.ACTIVE &&
    CHAT_ACTIVE_ORDER_STATUSES.includes(order.status);

  if (requireActive && !isWritable) {
    throw new AppError('This delivery chat is closed and read-only.', {
      statusCode: 409,
      code: 'CHAT_CLOSED',
    });
  }

  const otherUserId =
    callerRole === CHAT_SENDER_ROLE.CUSTOMER
      ? conversation.partnerUserId.toString()
      : conversation.customerId.toString();

  return {
    order,
    conversation,
    callerRole,
    otherUserId,
    isWritable,
  };
}

async function computeUnreadCount({ conversation, callerRole, userId }) {
  const lastReadAt =
    callerRole === CHAT_SENDER_ROLE.CUSTOMER
      ? conversation.customerLastReadAt
      : conversation.partnerLastReadAt;

  const filter = {
    conversationId: conversation._id,
    senderId: { $ne: userId },
  };
  if (lastReadAt) {
    filter.createdAt = { $gt: lastReadAt };
  }

  return ChatMessage.countDocuments(filter);
}

export async function getConversationDetails({ orderId, userId }) {
  const { order, conversation, callerRole } = await resolveAuthorizedConversation({
    orderId,
    userId,
  });

  const [unreadCount, participants] = await Promise.all([
    computeUnreadCount({ conversation, callerRole, userId }),
    buildParticipantProfiles(conversation),
  ]);

  return {
    conversation: toSafeConversation({
      conversation,
      order,
      callerRole,
      unreadCount,
      participants,
    }),
  };
}

function parseCursor(before) {
  if (!before) return null;
  const separatorIndex = before.indexOf('_');
  if (separatorIndex > 0) {
    const datePart = before.slice(0, separatorIndex);
    const idPart = before.slice(separatorIndex + 1);
    const date = new Date(datePart);
    if (Number.isFinite(date.getTime()) && mongoose.Types.ObjectId.isValid(idPart)) {
      return { date, id: new mongoose.Types.ObjectId(idPart) };
    }
  }
  const fallbackDate = new Date(before);
  if (Number.isFinite(fallbackDate.getTime())) {
    return { date: fallbackDate, id: null };
  }
  return null;
}

function formatCursor(doc) {
  return `${new Date(doc.createdAt).toISOString()}_${doc._id.toString()}`;
}

export async function getConversationMessages({ orderId, userId, before = null, limit = null }) {
  const { conversation } = await resolveAuthorizedConversation({ orderId, userId });

  const resolvedLimit = Math.min(
    Math.max(Number(limit) || CHAT_LIMITS.DEFAULT_PAGE_SIZE, 1),
    CHAT_LIMITS.MAX_PAGE_SIZE,
  );

  const filter = { conversationId: conversation._id };
  const parsed = parseCursor(before);
  if (parsed) {
    filter.$or = parsed.id
      ? [
          { createdAt: { $lt: parsed.date } },
          { createdAt: parsed.date, _id: { $lt: parsed.id } },
        ]
      : [{ createdAt: { $lt: parsed.date } }];
  }

  const rows = await ChatMessage.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(resolvedLimit + 1);

  const hasMore = rows.length > resolvedLimit;
  const page = hasMore ? rows.slice(0, resolvedLimit) : rows;
  const chronological = page.reverse();
  const nextCursor =
    hasMore && chronological.length > 0 ? formatCursor(chronological[0]) : null;

  return {
    conversationId: conversation._id.toString(),
    messages: chronological.map(toSafeMessage),
    pagination: {
      limit: resolvedLimit,
      hasMore,
      nextCursor,
    },
  };
}

export async function sendChatMessage({
  orderId,
  userId,
  message,
  clientMessageId = null,
}) {
  const { order, conversation, callerRole } = await resolveAuthorizedConversation({
    orderId,
    userId,
    requireActive: true,
  });

  const trimmed = String(message ?? '').trim();
  if (!trimmed) {
    throw new AppError('Message cannot be empty.', {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });
  }
  if (trimmed.length > CHAT_LIMITS.MAX_MESSAGE_LENGTH) {
    throw new AppError(
      `Message cannot exceed ${CHAT_LIMITS.MAX_MESSAGE_LENGTH} characters.`,
      {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
      },
    );
  }

  const normalizedClientMessageId = clientMessageId ? String(clientMessageId).trim() : null;

  if (normalizedClientMessageId) {
    const existing = await ChatMessage.findOne({
      conversationId: conversation._id,
      senderId: userId,
      clientMessageId: normalizedClientMessageId,
    });
    if (existing) {
      return { message: toSafeMessage(existing), deduplicated: true };
    }
  }

  let created;
  try {
    created = await ChatMessage.create({
      conversationId: conversation._id,
      orderId: order._id,
      senderId: userId,
      senderRole: callerRole,
      message: trimmed,
      clientMessageId: normalizedClientMessageId,
    });
  } catch (error) {
    if (error?.code === 11000 && normalizedClientMessageId) {
      const existing = await ChatMessage.findOne({
        conversationId: conversation._id,
        senderId: userId,
        clientMessageId: normalizedClientMessageId,
      });
      if (existing) {
        return { message: toSafeMessage(existing), deduplicated: true };
      }
    }
    throw error;
  }

  const readField =
    callerRole === CHAT_SENDER_ROLE.CUSTOMER ? 'customerLastReadAt' : 'partnerLastReadAt';

  await ChatConversation.updateOne(
    { _id: conversation._id },
    {
      $set: {
        lastMessage: trimmed,
        lastMessageAt: created.createdAt,
        lastMessageSenderRole: callerRole,
        [readField]: created.createdAt,
      },
    },
  );

  const safeMessage = toSafeMessage(created);
  const eventPayload = {
    orderId: order._id.toString(),
    conversationId: conversation._id.toString(),
    message: safeMessage,
  };

  emitToUser(conversation.customerId, 'chat:message:new', eventPayload);
  emitToUser(conversation.partnerUserId, 'chat:message:new', eventPayload);

  return { message: safeMessage, deduplicated: false };
}

export async function markConversationRead({ orderId, userId }, now = new Date()) {
  const { order, conversation, callerRole, otherUserId } =
    await resolveAuthorizedConversation({
      orderId,
      userId,
    });

  const readField =
    callerRole === CHAT_SENDER_ROLE.CUSTOMER ? 'customerLastReadAt' : 'partnerLastReadAt';

  await Promise.all([
    ChatConversation.updateOne(
      { _id: conversation._id },
      { $set: { [readField]: now } },
    ),
    ChatMessage.updateMany(
      {
        conversationId: conversation._id,
        senderId: { $ne: userId },
        readAt: null,
      },
      { $set: { readAt: now } },
    ),
  ]);

  const readPayload = {
    orderId: order._id.toString(),
    conversationId: conversation._id.toString(),
    readByRole: callerRole,
    readAt: now,
  };

  emitToUser(otherUserId, 'chat:message:read', readPayload);
  emitToUser(userId, 'chat:message:read', readPayload);

  return {
    conversationId: conversation._id.toString(),
    readAt: now,
    unreadCount: 0,
  };
}
