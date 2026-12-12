export default function ChatHeader({
  conversation,
  counterpartOnline,
  onMinimize,
  onClose,
}) {
  const counterpart = conversation?.counterpart ?? {
    name: 'RouteBite Participant',
    initials: 'RB',
    roleLabel: 'Delivery',
  };

  const shortOrderRef = conversation?.orderId ? `#${conversation.orderId.slice(-6)}` : '';
  const presenceLabel =
    counterpartOnline === true
      ? 'Online'
      : counterpartOnline === false
        ? 'Offline'
        : '';

  return (
    <header className="chat-header">
      <div className="chat-header__identity">
        <span className="chat-avatar" aria-hidden="true">
          {counterpart.initials}
        </span>
        <div className="chat-header__meta">
          <div className="chat-header__name-row">
            <span className="chat-header__name">{counterpart.name}</span>
            {counterpartOnline !== null ? (
              <span
                className={`chat-presence-dot ${counterpartOnline ? 'is-online' : ''}`}
                title={presenceLabel}
                aria-label={presenceLabel}
              />
            ) : null}
          </div>
          <div className="chat-header__sub">
            {counterpart.roleLabel}
            {shortOrderRef ? ` · Order ${shortOrderRef}` : ''}
            {presenceLabel ? ` · ${presenceLabel}` : ''}
          </div>
        </div>
      </div>

      <div className="chat-header__actions">
        <button
          type="button"
          className="chat-icon-btn"
          onClick={onMinimize}
          aria-label="Minimize chat"
          title="Minimize"
        >
          —
        </button>
        <button
          type="button"
          className="chat-icon-btn"
          onClick={onClose}
          aria-label="Close chat"
          title="Close"
        >
          ✕
        </button>
      </div>
    </header>
  );
}
