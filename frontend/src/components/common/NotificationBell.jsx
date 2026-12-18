import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../api/axios.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { socket } from '../../socket/socket.js';

export default function NotificationBell() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    if (!user) {
      setNotifications([]);
      setUnreadCount(0);
      setOpen(false);
      return undefined;
    }

    let active = true;
    api.get('/notifications')
      .then(({ data }) => {
        if (!active) return;
        setNotifications(data.data?.notifications ?? []);
        setUnreadCount(data.data?.unreadCount ?? 0);
      })
      .catch(() => {});

    const onNotificationNew = (item) => {
      if (!item) return;
      setNotifications((current) => [item, ...current.filter((n) => n.id !== item.id)]);
      setUnreadCount((count) => count + (item.readAt ? 0 : 1));
    };

    socket.on('notification:new', onNotificationNew);
    return () => {
      active = false;
      socket.off('notification:new', onNotificationNew);
    };
  }, [user]);

  if (!user) return null;

  async function handleSelect(item) {
    if (!item.readAt) {
      try {
        await api.patch(`/notifications/${item.id}/read`);
        setNotifications((current) =>
          current.map((n) => (n.id === item.id ? { ...n, readAt: new Date().toISOString() } : n)),
        );
        setUnreadCount((count) => Math.max(0, count - 1));
      } catch {
        // Keep navigation responsive.
      }
    }
    setOpen(false);
    if (item.orderId) {
      navigate(`/orders/${item.orderId}/checkout`);
    }
  }

  return (
    <div className="notification-bell-root">
      <button
        type="button"
        className="notification-bell-btn"
        aria-label="Notifications"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {unreadCount > 0 ? <span className="notification-bell-badge">{unreadCount}</span> : null}
      </button>

      {open ? (
        <div className="notification-bell-menu" role="dialog" aria-label="Notifications list">
          <div className="notification-bell-header">
            <strong>Notifications</strong>
            <span>{unreadCount} unread</span>
          </div>
          {notifications.length === 0 ? (
            <p className="notification-bell-empty">No notifications yet.</p>
          ) : (
            <div className="notification-bell-list">
              {notifications.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`notification-bell-item ${item.readAt ? 'is-read' : 'is-unread'}`}
                  onClick={() => handleSelect(item)}
                >
                  <strong>{item.title}</strong>
                  <span>{item.body}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
