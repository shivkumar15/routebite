import ChatHeader from './ChatHeader.jsx';
import ChatInput from './ChatInput.jsx';
import ChatMessageList from './ChatMessageList.jsx';
import TypingIndicator from './TypingIndicator.jsx';

export default function ChatWindow({
  conversation,
  messages,
  loading,
  hasMore,
  loadingOlder,
  sending,
  failedDraft,
  error,
  counterpartOnline,
  counterpartTyping,
  reconnecting,
  onLoadOlder,
  onSend,
  onRetryFailed,
  onTyping,
  onStopTyping,
  onMinimize,
  onClose,
}) {
  const closed = !conversation?.isWritable;

  return (
    <section
      className="chat-window"
      role="dialog"
      aria-label="Delivery chat"
    >
      <ChatHeader
        conversation={conversation}
        counterpartOnline={counterpartOnline}
        onMinimize={onMinimize}
        onClose={onClose}
      />

      {reconnecting ? (
        <div className="chat-banner chat-banner--warn">
          Reconnecting to live chat… Messages will sync automatically.
        </div>
      ) : null}

      {closed ? (
        <div className="chat-banner">
          Delivery completed or closed. Conversation history is preserved as read-only.
        </div>
      ) : null}

      <ChatMessageList
        conversation={conversation}
        messages={messages}
        loading={loading}
        hasMore={hasMore}
        loadingOlder={loadingOlder}
        onLoadOlder={onLoadOlder}
      />

      <TypingIndicator
        typing={counterpartTyping}
        counterpartName={conversation?.counterpart?.name}
      />

      {error ? (
        <div className="chat-failed-bar" role="alert">
          <span>{error}</span>
          {failedDraft ? (
            <button type="button" onClick={onRetryFailed}>
              Retry
            </button>
          ) : null}
        </div>
      ) : null}

      <ChatInput
        disabled={closed}
        sending={sending}
        onSend={onSend}
        onTyping={onTyping}
        onStopTyping={onStopTyping}
      />
    </section>
  );
}
