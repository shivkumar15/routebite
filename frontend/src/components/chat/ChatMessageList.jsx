import { useEffect, useRef } from 'react';
import ChatMessageBubble from './ChatMessageBubble.jsx';

function formatDayLabel(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(value));
}

export default function ChatMessageList({
  conversation,
  messages,
  loading,
  hasMore,
  loadingOlder,
  onLoadOlder,
}) {
  const listRef = useRef(null);
  const wasNearBottomRef = useRef(true);
  const prevCountRef = useRef(0);

  function handleScroll() {
    const el = listRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    wasNearBottomRef.current = distanceFromBottom < 90;
  }

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;

    const addedCount = messages.length - prevCountRef.current;
    prevCountRef.current = messages.length;

    if (addedCount > 0 && (wasNearBottomRef.current || addedCount === messages.length)) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length]);

  const callerRole = conversation?.callerRole;
  const counterpartName = conversation?.counterpart?.name;
  const vendorName = conversation?.orderContext?.vendorDisplayName;

  let lastDay = null;

  return (
    <div className="chat-message-list" ref={listRef} onScroll={handleScroll}>
      {hasMore ? (
        <button
          type="button"
          className="chat-load-more"
          disabled={loadingOlder}
          onClick={onLoadOlder}
        >
          {loadingOlder ? 'Loading earlier messages…' : 'Load earlier messages'}
        </button>
      ) : null}

      <div className="chat-system-notice">
        {callerRole === 'CUSTOMER'
          ? `${counterpartName ?? 'Your delivery partner'} accepted your request${vendorName ? ` from ${vendorName}` : ''}. Coordinate pickup or drop details here.`
          : `You are assigned to ${counterpartName ?? 'Customer'}'s order${vendorName ? ` from ${vendorName}` : ''}. Coordinate delivery details here.`}
      </div>

      {loading && messages.length === 0 ? (
        <div className="chat-empty-state">Loading conversation…</div>
      ) : null}

      {!loading && messages.length === 0 ? (
        <div className="chat-empty-state">
          No messages yet. Say hello to coordinate pickup or delivery instructions.
        </div>
      ) : null}

      {messages.map((msg) => {
        const day = formatDayLabel(msg.createdAt);
        const showDay = day && day !== lastDay;
        lastDay = day;

        return (
          <div key={msg.id} style={{ display: 'contents' }}>
            {showDay ? <div className="chat-date-separator">{day}</div> : null}
            <ChatMessageBubble
              message={msg}
              isOwn={msg.senderRole === callerRole}
              senderLabel={counterpartName}
            />
          </div>
        );
      })}
    </div>
  );
}
