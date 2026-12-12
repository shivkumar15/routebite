import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import OrderChatWidget from './OrderChatWidget.jsx';

const listeners = new Map();
const emitted = [];

vi.mock('../../socket/socket.js', () => ({
  socket: {
    connect: vi.fn(),
    emit: vi.fn((event, payload) => {
      emitted.push({ event, payload });
    }),
    on: vi.fn((event, fn) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
    }),
    off: vi.fn((event, fn) => {
      listeners.get(event)?.delete(fn);
    }),
  },
}));

const mockGetConv = vi.fn();
const mockGetMsgs = vi.fn();
const mockSendMsg = vi.fn();
const mockMarkRead = vi.fn();

vi.mock('../../services/chat.service.js', () => ({
  getChatConversation: (...args) => mockGetConv(...args),
  getChatMessages: (...args) => mockGetMsgs(...args),
  sendChatMessage: (...args) => mockSendMsg(...args),
  markChatRead: (...args) => mockMarkRead(...args),
}));

function triggerSocket(event, payload) {
  for (const fn of listeners.get(event) ?? []) {
    fn(payload);
  }
}

describe('OrderChatWidget', () => {
  beforeEach(() => {
    listeners.clear();
    emitted.length = 0;
    sessionStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('does not render chat before partner assignment (MATCHING)', () => {
    const { container } = render(
      <OrderChatWidget orderId="order-1" orderStatus="MATCHING" autoOpenOnReady />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(mockGetConv).not.toHaveBeenCalled();
  });

  test('auto-opens on assignment, sends/receives messages, minimizes with unread badge, and disables input when closed', async () => {
    const conversation = {
      id: 'conv-1',
      orderId: 'order-1',
      assignmentNumber: 0,
      status: 'ACTIVE',
      orderStatus: 'ASSIGNED',
      isWritable: true,
      unreadCount: 0,
      callerRole: 'CUSTOMER',
      counterpart: {
        name: 'Ravi Kumar',
        initials: 'RK',
        roleLabel: 'Delivery Partner',
      },
      orderContext: {
        vendorDisplayName: 'Civil Lines Jalebi',
      },
    };

    mockGetConv.mockResolvedValue(conversation);
    mockGetMsgs.mockResolvedValue({
      messages: [
        {
          id: 'm1',
          senderRole: 'PARTNER',
          message: 'On my way to pickup!',
          createdAt: '2026-12-13T00:10:00Z',
          readAt: null,
        },
      ],
      pagination: { hasMore: false, nextCursor: null },
    });
    mockSendMsg.mockResolvedValue({
      id: 'm2',
      senderRole: 'CUSTOMER',
      message: 'Please use the side gate.',
      createdAt: '2026-12-13T00:11:00Z',
      readAt: null,
    });
    mockMarkRead.mockResolvedValue({ unreadCount: 0 });

    const { unmount } = render(
      <OrderChatWidget orderId="order-1" orderStatus="ASSIGNED" autoOpenOnReady />,
    );

    // Auto-opens with partner name & initial message
    expect(await screen.findByRole('dialog', { name: 'Delivery chat' })).toBeInTheDocument();
    expect(screen.getAllByText('Ravi Kumar').length).toBeGreaterThan(0);
    expect(screen.getByText('On my way to pickup!')).toBeInTheDocument();

    // Typing indicator
    act(() => {
      triggerSocket('chat:typing', {
        orderId: 'order-1',
        senderRole: 'PARTNER',
        typing: true,
      });
    });
    expect(screen.getByText(/Ravi Kumar is typing/i)).toBeInTheDocument();

    // Send a message
    const input = screen.getByLabelText('Message input');
    fireEvent.change(input, { target: { value: 'Please use the side gate.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(screen.getByText('Please use the side gate.')).toBeInTheDocument();
    });

    // Minimize chat -> launcher shows, incoming message increments unread badge
    fireEvent.click(screen.getByRole('button', { name: 'Minimize chat' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    act(() => {
      triggerSocket('chat:message:new', {
        orderId: 'order-1',
        conversationId: 'conv-1',
        message: {
          id: 'm3',
          senderRole: 'PARTNER',
          message: 'Reached the shop.',
          createdAt: '2026-12-13T00:12:00Z',
          readAt: null,
        },
      });
    });

    expect(screen.getByLabelText('1 unread messages')).toHaveTextContent('1');

    // Reopen chat -> marks read and shows new message
    fireEvent.click(screen.getByRole('button', { name: /Open delivery chat/i }));
    expect(await screen.findByText('Reached the shop.')).toBeInTheDocument();
    expect(mockMarkRead).toHaveBeenCalledWith('order-1');

    // Conversation closed -> disables input and shows read-only banner
    act(() => {
      triggerSocket('chat:conversation:closed', {
        orderId: 'order-1',
        conversationId: 'conv-1',
        closedReason: 'ORDER_COMPLETED',
      });
    });

    expect(screen.getByLabelText('Message input')).toBeDisabled();
    expect(screen.getByText(/Conversation history is preserved as read-only/i)).toBeInTheDocument();

    // Unmount cleans up socket listeners
    unmount();
    expect(listeners.get('chat:message:new')?.size ?? 0).toBe(0);
  });
});
