import { jest } from '@jest/globals';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/routebite-test-not-used';
process.env.JWT_SECRET ??= 'test-jwt-secret-that-is-long-enough-for-routebite-tests';

const { ChatConversation } = await import('../../src/models/chat-conversation.model.js');
const { ChatMessage } = await import('../../src/models/chat-message.model.js');
const { Order } = await import('../../src/models/order.model.js');
const { Partner } = await import('../../src/models/partner.model.js');
const { User } = await import('../../src/models/user.model.js');
const {
  getConversationDetails,
  getConversationMessages,
  markConversationRead,
  sendChatMessage,
} = await import('../../src/services/chat.service.js');
const {
  isUserOnline,
  trackUserSocketConnected,
  trackUserSocketDisconnected,
} = await import('../../src/socket/chat.socket.js');

function id() {
  return new mongoose.Types.ObjectId();
}

describe('Phase 17 real-time chat service & socket presence', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('denies chat before partner assignment (MATCHING status)', async () => {
    const customerId = id();
    const orderId = id();

    jest.spyOn(Order, 'findById').mockResolvedValue({
      _id: orderId,
      customerId,
      status: 'MATCHING',
      assignedPartnerId: null,
    });

    await expect(
      getConversationDetails({ orderId: orderId.toString(), userId: customerId.toString() }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'CHAT_NOT_AVAILABLE',
    });
  });

  test('allows customer and assigned partner, blocks unrelated customer and old partner after rematch', async () => {
    const customerId = id();
    const otherCustomerId = id();
    const oldPartnerId = id();
    const oldPartnerUserId = id();
    const newPartnerId = id();
    const newPartnerUserId = id();
    const orderId = id();
    const convId = id();

    jest.spyOn(Order, 'findById').mockResolvedValue({
      _id: orderId,
      customerId,
      status: 'ASSIGNED',
      assignedPartnerId: newPartnerId,
      vendorDisplayName: 'Civil Lines Jalebi',
      pickupText: 'Civil Lines',
      dropText: 'Hostel Gate',
      recovery: { rematchCount: 1 },
    });

    jest.spyOn(Partner, 'findById').mockReturnValue({
      select: async () => ({ _id: newPartnerId, userId: newPartnerUserId }),
    });

    jest.spyOn(ChatConversation, 'findOne').mockResolvedValue({
      _id: convId,
      orderId,
      assignmentNumber: 1,
      customerId,
      partnerId: newPartnerId,
      partnerUserId: newPartnerUserId,
      status: 'ACTIVE',
      customerLastReadAt: null,
      partnerLastReadAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    jest.spyOn(ChatMessage, 'countDocuments').mockResolvedValue(2);
    jest.spyOn(User, 'findById').mockImplementation((uid) => ({
      select: () => ({
        lean: async () => ({
          name: uid.toString() === customerId.toString() ? 'Alice Sharma' : 'Ravi Kumar',
        }),
      }),
    }));

    // Unrelated customer blocked
    await expect(
      getConversationDetails({ orderId: orderId.toString(), userId: otherCustomerId.toString() }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'CHAT_ACCESS_DENIED',
    });

    // Previous partner blocked after rematch
    await expect(
      getConversationDetails({ orderId: orderId.toString(), userId: oldPartnerUserId.toString() }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'CHAT_ACCESS_DENIED',
    });

    // Current partner succeeds and sees customer first name only
    const partnerView = await getConversationDetails({
      orderId: orderId.toString(),
      userId: newPartnerUserId.toString(),
    });
    expect(partnerView.conversation.callerRole).toBe('PARTNER');
    expect(partnerView.conversation.counterpart.name).toBe('Alice');
    expect(partnerView.conversation.unreadCount).toBe(2);

    // Customer succeeds and sees assigned partner name
    const customerView = await getConversationDetails({
      orderId: orderId.toString(),
      userId: customerId.toString(),
    });
    expect(customerView.conversation.callerRole).toBe('CUSTOMER');
    expect(customerView.conversation.counterpart.name).toBe('Ravi Kumar');
    expect(oldPartnerId).not.toEqual(newPartnerId);
  });

  test('prevents sending messages when order is COMPLETED / conversation is CLOSED', async () => {
    const customerId = id();
    const partnerId = id();
    const partnerUserId = id();
    const orderId = id();
    const convId = id();

    jest.spyOn(Order, 'findById').mockResolvedValue({
      _id: orderId,
      customerId,
      status: 'COMPLETED',
      assignedPartnerId: partnerId,
      recovery: { rematchCount: 0 },
    });

    jest.spyOn(ChatConversation, 'findOne').mockResolvedValue({
      _id: convId,
      orderId,
      assignmentNumber: 0,
      customerId,
      partnerId,
      partnerUserId,
      status: 'CLOSED',
    });

    await expect(
      sendChatMessage({
        orderId: orderId.toString(),
        userId: customerId.toString(),
        message: 'Are you here?',
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'CHAT_CLOSED',
    });
  });

  test('persists message, deduplicates by clientMessageId, and updates read receipts', async () => {
    const customerId = id();
    const partnerId = id();
    const partnerUserId = id();
    const orderId = id();
    const convId = id();
    const msgId = id();
    const now = new Date();

    jest.spyOn(Order, 'findById').mockResolvedValue({
      _id: orderId,
      customerId,
      status: 'OUT_FOR_DELIVERY',
      assignedPartnerId: partnerId,
      recovery: { rematchCount: 0 },
    });

    jest.spyOn(ChatConversation, 'findOne').mockResolvedValue({
      _id: convId,
      orderId,
      assignmentNumber: 0,
      customerId,
      partnerId,
      partnerUserId,
      status: 'ACTIVE',
    });

    const createSpy = jest.spyOn(ChatMessage, 'create').mockResolvedValue({
      _id: msgId,
      conversationId: convId,
      orderId,
      senderId: customerId,
      senderRole: 'CUSTOMER',
      message: 'Please use the side gate.',
      clientMessageId: 'client-123',
      readAt: null,
      createdAt: now,
    });
    jest.spyOn(ChatConversation, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
    jest.spyOn(ChatMessage, 'findOne').mockResolvedValueOnce(null);

    const sent = await sendChatMessage({
      orderId: orderId.toString(),
      userId: customerId.toString(),
      message: '  Please use the side gate.  ',
      clientMessageId: 'client-123',
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(sent.deduplicated).toBe(false);
    expect(sent.message.message).toBe('Please use the side gate.');

    // Retry with same clientMessageId returns deduplicated without creating a second message
    jest.spyOn(ChatMessage, 'findOne').mockResolvedValueOnce({
      _id: msgId,
      conversationId: convId,
      orderId,
      senderId: customerId,
      senderRole: 'CUSTOMER',
      message: 'Please use the side gate.',
      clientMessageId: 'client-123',
      readAt: null,
      createdAt: now,
    });

    const retried = await sendChatMessage({
      orderId: orderId.toString(),
      userId: customerId.toString(),
      message: 'Please use the side gate.',
      clientMessageId: 'client-123',
    });

    expect(retried.deduplicated).toBe(true);
    expect(createSpy).toHaveBeenCalledTimes(1);

    // Partner marks conversation read
    jest.spyOn(Partner, 'findById').mockReturnValue({
      select: async () => ({ _id: partnerId, userId: partnerUserId }),
    });
    const updateManySpy = jest
      .spyOn(ChatMessage, 'updateMany')
      .mockResolvedValue({ modifiedCount: 1 });

    const readResult = await markConversationRead(
      { orderId: orderId.toString(), userId: partnerUserId.toString() },
      now,
    );

    expect(readResult.unreadCount).toBe(0);
    expect(updateManySpy).toHaveBeenCalledTimes(1);
  });

  test('paginates messages chronologically with cursor', async () => {
    const customerId = id();
    const partnerId = id();
    const partnerUserId = id();
    const orderId = id();
    const convId = id();

    jest.spyOn(Order, 'findById').mockResolvedValue({
      _id: orderId,
      customerId,
      status: 'COMPLETED',
      assignedPartnerId: partnerId,
      recovery: { rematchCount: 0 },
    });

    jest.spyOn(ChatConversation, 'findOne').mockResolvedValue({
      _id: convId,
      orderId,
      assignmentNumber: 0,
      customerId,
      partnerId,
      partnerUserId,
      status: 'CLOSED',
    });

    const m3 = {
      _id: id(),
      conversationId: convId,
      orderId,
      senderRole: 'CUSTOMER',
      message: 'Third',
      createdAt: new Date('2026-12-13T00:03:00Z'),
    };
    const m2 = {
      _id: id(),
      conversationId: convId,
      orderId,
      senderRole: 'PARTNER',
      message: 'Second',
      createdAt: new Date('2026-12-13T00:02:00Z'),
    };
    const m1 = {
      _id: id(),
      conversationId: convId,
      orderId,
      senderRole: 'CUSTOMER',
      message: 'First',
      createdAt: new Date('2026-12-13T00:01:00Z'),
    };

    jest.spyOn(ChatMessage, 'find').mockReturnValue({
      sort: () => ({
        limit: async () => [m3, m2, m1],
      }),
    });

    const page = await getConversationMessages({
      orderId: orderId.toString(),
      userId: customerId.toString(),
      limit: 2,
    });

    expect(page.messages.map((m) => m.message)).toEqual(['Second', 'Third']);
    expect(page.pagination.hasMore).toBe(true);
    expect(page.pagination.nextCursor).toContain(m2._id.toString());
  });

  test('tracks multi-tab socket presence accurately', () => {
    const userId = id().toString();
    expect(isUserOnline(userId)).toBe(false);

    expect(trackUserSocketConnected(userId, 'tab-1')).toBe(true);
    expect(trackUserSocketConnected(userId, 'tab-2')).toBe(false);
    expect(isUserOnline(userId)).toBe(true);

    // Closing one tab keeps user online
    expect(trackUserSocketDisconnected(userId, 'tab-1')).toBe(false);
    expect(isUserOnline(userId)).toBe(true);

    // Closing last tab marks user offline
    expect(trackUserSocketDisconnected(userId, 'tab-2')).toBe(true);
    expect(isUserOnline(userId)).toBe(false);
  });
});
