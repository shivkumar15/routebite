import { useChat } from '../../hooks/useChat.js';
import '../../styles/chat.css';
import ChatLauncher from './ChatLauncher.jsx';
import ChatWindow from './ChatWindow.jsx';

export default function OrderChatWidget({
  orderId,
  orderStatus,
  autoOpenOnReady = false,
}) {
  const {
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
  } = useChat({ orderId, orderStatus, autoOpenOnReady });

  if (!conversation) return null;

  if (!isOpen) {
    return (
      <ChatLauncher
        unreadCount={unreadCount}
        counterpartName={conversation.counterpart?.name}
        onOpen={openChat}
      />
    );
  }

  return (
    <ChatWindow
      conversation={conversation}
      messages={messages}
      loading={loading}
      hasMore={hasMore}
      loadingOlder={loadingOlder}
      sending={sending}
      failedDraft={failedDraft}
      error={error}
      counterpartOnline={counterpartOnline}
      counterpartTyping={counterpartTyping}
      reconnecting={reconnecting}
      onLoadOlder={loadOlderMessages}
      onSend={sendMessage}
      onRetryFailed={retryFailedMessage}
      onTyping={notifyTyping}
      onStopTyping={stopTyping}
      onMinimize={minimizeChat}
      onClose={minimizeChat}
    />
  );
}
