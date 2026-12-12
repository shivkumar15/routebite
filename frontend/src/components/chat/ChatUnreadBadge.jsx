export default function ChatUnreadBadge({ count }) {
  if (!count || count <= 0) return null;
  return (
    <span className="chat-unread-badge" aria-label={`${count} unread messages`}>
      {count > 99 ? '99+' : count}
    </span>
  );
}
