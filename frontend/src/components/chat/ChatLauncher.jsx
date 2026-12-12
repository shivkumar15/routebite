import ChatUnreadBadge from './ChatUnreadBadge.jsx';

export default function ChatLauncher({ unreadCount, counterpartName, onOpen }) {
  return (
    <button
      type="button"
      className="chat-launcher"
      onClick={onOpen}
      aria-label={
        unreadCount > 0
          ? `Open delivery chat (${unreadCount} unread)`
          : 'Open delivery chat'
      }
    >
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      <span>{counterpartName ? `Chat · ${counterpartName}` : 'Delivery Chat'}</span>
      <ChatUnreadBadge count={unreadCount} />
    </button>
  );
}
