import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getChatConversation,
  getChatMessages,
  markChatRead,
  sendChatMessage,
} from '../services/chat.service.js';
import { socket } from '../socket/socket.js';

const ACTIVE_CHAT_STATUSES = new Set([
  'ASSIGNED',
  'PARTNER_TO_PICKUP',
  'PRICE_CONFIRMATION_REQUIRED',
  'AWAITING_CUSTOMER_TOPUP',
  'PICKED_UP',
  'OUT_FOR_DELIVERY',
  'DELIVERY_OTP_REQUIRED',
]);

const VISIBLE_CHAT_STATUSES = new Set([
  ...ACTIVE_CHAT_STATUSES,
  'DELIVERED',
  'COMPLETED',
  'CANCELLED',
  'ADMIN_REVIEW_REQUIRED',
]);

function generateClientMessageId() {
  if (typeof window !== 'undefined' && window.crypto?.randomUUID) {
    return window.crypto.randomUUID();
  }
  return `msg_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function dismissedStorageKey(orderId, assignmentNumber = 0) {
  return `routebite_chat_dismissed_${orderId}_${assignmentNumber}`;
}

function wasDismissed(orderId, assignmentNumber) {
  try {
    return sessionStorage.getItem(dismissedStorageKey(orderId, assignmentNumber)) === '1';
  } catch {
    return false;
  }
}

function setDismissed(orderId, assignmentNumber, value) {
  try {
    const key = dismissedStorageKey(orderId, assignmentNumber);
    if (value) sessionStorage.setItem(key, '1');
    else sessionStorage.removeItem(key);
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

function mergeMessages(existing, incoming) {
  const byId = new Map();
  for (const item of existing) {
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) => {
    const diff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    if (diff !== 0) return diff;
    return String(a.id).localeCompare(String(b.id));
  });
}

export function useChat({ orderId, orderStatus, autoOpenOnReady = false }) {
  const [conversation, setConversation] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState(null);
  const [sending, setSending] = useState(false);
  const [failedDraft, setFailedDraft] = useState(null);
  const [error, setError] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [counterpartOnline, setCounterpartOnline] = useState(null);
  const [counterpartTyping, setCounterpartTyping] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);

  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  const conversationRef = useRef(conversation);
  conversationRef.current = conversation;

  const typingStopTimerRef = useRef(null);
  const lastTypingEmitRef = useRef(0);

  const isVisibleOrder = Boolean(orderId && (!orderStatus || VISIBLE_CHAT_STATUSES.has(orderStatus)));

  const syncReadState = useCallback(async () => {
    if (!orderId) return;
    try {
      await markChatRead(orderId);
      setUnreadCount(0);
    } catch {
      // Non-fatal; unread count will resync on next load.
    }
  }, [orderId]);

  const loadChat = useCallback(
    async ({ silent = false } = {}) => {
      if (!orderId || !isVisibleOrder) return;
      if (!silent) setLoading(true);

      try {
        const [conv, history] = await Promise.all([
          getChatConversation(orderId),
          getChatMessages(orderId, { limit: 30 }),
        ]);

        setConversation(conv);
        setMessages((prev) => mergeMessages(silent ? prev : [], history.messages));
        setHasMore(Boolean(history.pagination?.hasMore));
        setNextCursor(history.pagination?.nextCursor ?? null);
        setUnreadCount(conv.unreadCount ?? 0);
        setError('');

        if (
          autoOpenOnReady &&
          conv.isWritable &&
          !wasDismissed(orderId, conv.assignmentNumber)
        ) {
          setIsOpen(true);
        }

        if (isOpenRef.current && (conv.unreadCount ?? 0) > 0) {
          await markChatRead(orderId).catch(() => {});
          setUnreadCount(0);
        }
      } catch (requestError) {
        const status = requestError?.response?.status;
        if (status === 404 || status === 409) {
          setConversation(null);
        } else if (!silent) {
          setError(
            requestError?.response?.data?.error?.message ??
              'Could not load delivery chat.',
          );
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [orderId, isVisibleOrder, autoOpenOnReady],
  );

  useEffect(() => {
    if (!isVisibleOrder) {
      setConversation(null);
      setMessages([]);
      setIsOpen(false);
      setUnreadCount(0);
      return;
    }

    loadChat();
  }, [isVisibleOrder, orderStatus, loadChat]);

  useEffect(() => {
    if (!orderId) return undefined;

    socket.connect();
    if (isVisibleOrder) {
      socket.emit('chat:join', { orderId });
    }

    const onConversationReady = (payload) => {
      if (payload?.orderId !== orderId) return;
      if (payload.conversation) {
        setConversation(payload.conversation);
        setUnreadCount(payload.conversation.unreadCount ?? 0);
        if (!wasDismissed(orderId, payload.conversation.assignmentNumber)) {
          setIsOpen(true);
        }
      }
      socket.emit('chat:join', { orderId });
      loadChat({ silent: true });
    };

    const onNewMessage = (payload) => {
      if (payload?.orderId !== orderId || !payload?.message) return;
      const incoming = payload.message;
      const currentConv = conversationRef.current;
      if (currentConv && payload.conversationId !== currentConv.id) {
        loadChat({ silent: true });
        return;
      }

      setMessages((prev) => mergeMessages(prev, [incoming]));
      setCounterpartTyping(false);

      const isFromCounterpart =
        currentConv && incoming.senderRole !== currentConv.callerRole;

      if (isFromCounterpart) {
        if (isOpenRef.current) {
          syncReadState();
        } else {
          setUnreadCount((count) => count + 1);
        }
      }
    };

    const onMessageRead = (payload) => {
      if (payload?.orderId !== orderId) return;
      const currentConv = conversationRef.current;
      if (!currentConv || payload.readByRole === currentConv.callerRole) return;

      const readAt = payload.readAt ?? new Date().toISOString();
      setMessages((prev) =>
        prev.map((msg) =>
          msg.senderRole === currentConv.callerRole && !msg.readAt
            ? { ...msg, readAt }
            : msg,
        ),
      );
    };

    const onTyping = (payload) => {
      if (payload?.orderId !== orderId) return;
      const currentConv = conversationRef.current;
      if (currentConv && payload.senderRole === currentConv.callerRole) return;
      setCounterpartTyping(Boolean(payload.typing));
    };

    const onPresence = (payload) => {
      if (payload?.orderId !== orderId) return;
      setCounterpartOnline(Boolean(payload.online));
    };

    const onConversationClosed = (payload) => {
      if (payload?.orderId !== orderId) return;
      setCounterpartTyping(false);
      setConversation((prev) =>
        prev
          ? {
              ...prev,
              status: 'CLOSED',
              isWritable: false,
              closedReason: payload.closedReason ?? prev.closedReason,
              closedAt: payload.closedAt ?? prev.closedAt,
            }
          : prev,
      );
    };

    const onDisconnect = () => {
      setReconnecting(true);
      setCounterpartOnline(null);
    };

    const onReconnect = () => {
      setReconnecting(false);
      if (isVisibleOrder) {
        socket.emit('chat:join', { orderId });
        loadChat({ silent: true });
      }
    };

    socket.on('chat:conversation:ready', onConversationReady);
    socket.on('chat:message:new', onNewMessage);
    socket.on('chat:message:read', onMessageRead);
    socket.on('chat:typing', onTyping);
    socket.on('chat:presence', onPresence);
    socket.on('chat:conversation:closed', onConversationClosed);
    socket.on('disconnect', onDisconnect);
    socket.on('connect', onReconnect);
    socket.on('system:connected', onReconnect);

    const pollInterval = isVisibleOrder
      ? window.setInterval(() => {
          if (
            typeof document !== 'undefined' &&
            document.visibilityState === 'visible' &&
            (isOpenRef.current || !socket.connected)
          ) {
            loadChat({ silent: true });
          }
        }, 4000)
      : null;

    return () => {
      if (pollInterval) window.clearInterval(pollInterval);
      socket.emit('chat:leave', { orderId });
      socket.off('chat:conversation:ready', onConversationReady);
      socket.off('chat:message:new', onNewMessage);
      socket.off('chat:message:read', onMessageRead);
      socket.off('chat:typing', onTyping);
      socket.off('chat:presence', onPresence);
      socket.off('chat:conversation:closed', onConversationClosed);
      socket.off('disconnect', onDisconnect);
      socket.off('connect', onReconnect);
      socket.off('system:connected', onReconnect);
    };
  }, [orderId, isVisibleOrder, loadChat, syncReadState]);

  const openChat = useCallback(() => {
    setIsOpen(true);
    if (conversationRef.current) {
      setDismissed(orderId, conversationRef.current.assignmentNumber, false);
    }
    if (unreadCount > 0) {
      syncReadState();
    }
  }, [orderId, unreadCount, syncReadState]);

  const minimizeChat = useCallback(() => {
    setIsOpen(false);
    if (conversationRef.current) {
      setDismissed(orderId, conversationRef.current.assignmentNumber, true);
    }
  }, [orderId]);

  const loadOlderMessages = useCallback(async () => {
    if (!orderId || !hasMore || !nextCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const history = await getChatMessages(orderId, {
        before: nextCursor,
        limit: 30,
      });
      setMessages((prev) => mergeMessages(history.messages, prev));
      setHasMore(Boolean(history.pagination?.hasMore));
      setNextCursor(history.pagination?.nextCursor ?? null);
    } catch {
      setError('Could not load earlier messages.');
    } finally {
      setLoadingOlder(false);
    }
  }, [orderId, hasMore, nextCursor, loadingOlder]);

  const notifyTyping = useCallback(() => {
    if (!orderId || !conversationRef.current?.isWritable) return;
    const now = Date.now();
    if (now - lastTypingEmitRef.current > 2000) {
      lastTypingEmitRef.current = now;
      socket.emit('chat:typing:start', { orderId });
    }
    if (typingStopTimerRef.current) {
      window.clearTimeout(typingStopTimerRef.current);
    }
    typingStopTimerRef.current = window.setTimeout(() => {
      socket.emit('chat:typing:stop', { orderId });
    }, 2200);
  }, [orderId]);

  const stopTyping = useCallback(() => {
    if (typingStopTimerRef.current) {
      window.clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = null;
    }
    if (orderId && conversationRef.current?.isWritable) {
      socket.emit('chat:typing:stop', { orderId });
    }
  }, [orderId]);

  const sendMessage = useCallback(
    async (text, existingClientMessageId = null) => {
      const trimmed = String(text ?? '').trim();
      if (!trimmed || sending || !orderId) return false;

      const clientMessageId = existingClientMessageId ?? generateClientMessageId();
      setSending(true);
      setError('');
      setFailedDraft(null);
      stopTyping();

      try {
        const saved = await sendChatMessage(orderId, {
          message: trimmed,
          clientMessageId,
        });
        setMessages((prev) => mergeMessages(prev, [saved]));
        return true;
      } catch (requestError) {
        const msg =
          requestError?.response?.data?.error?.message ??
          'Message failed to send. Please retry.';
        setError(msg);
        setFailedDraft({ message: trimmed, clientMessageId });
        return false;
      } finally {
        setSending(false);
      }
    },
    [orderId, sending, stopTyping],
  );

  const retryFailedMessage = useCallback(async () => {
    if (!failedDraft) return false;
    return sendMessage(failedDraft.message, failedDraft.clientMessageId);
  }, [failedDraft, sendMessage]);

  useEffect(() => {
    return () => {
      if (typingStopTimerRef.current) {
        window.clearTimeout(typingStopTimerRef.current);
      }
    };
  }, []);

  return {
    conversation,
    messages,
    loading,
    loadingOlder,
    hasMore,
    sending,
    failedDraft,
    error,
    isOpen,
    unreadCount,
    counterpartOnline,
    counterpartTyping,
    reconnecting,
    openChat,
    minimizeChat,
    loadOlderMessages,
    notifyTyping,
    stopTyping,
    sendMessage,
    retryFailedMessage,
    refreshChat: () => loadChat({ silent: true }),
  };
}
