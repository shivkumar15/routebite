function formatTime(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat(undefined, {
    timeStyle: 'short',
  }).format(new Date(value));
}

export default function ChatMessageBubble({ message, isOwn, senderLabel }) {
  return (
    <div className={`chat-bubble-row ${isOwn ? 'is-own' : 'is-other'}`}>
      <div className="chat-bubble">{message.message}</div>
      <div className="chat-bubble__meta">
        {!isOwn && senderLabel ? <span>{senderLabel}</span> : null}
        <span>{formatTime(message.createdAt)}</span>
        {isOwn ? <span>{message.readAt ? '· Read' : '· Sent'}</span> : null}
      </div>
    </div>
  );
}
