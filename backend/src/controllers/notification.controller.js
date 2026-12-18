import {
  listUserNotifications,
  markNotificationRead,
} from '../services/notification.service.js';

export async function list(req, res, next) {
  try {
    const result = await listUserNotifications(req.auth.userId, req.query.limit);
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
}

export async function markRead(req, res, next) {
  try {
    const notification = await markNotificationRead({
      userId: req.auth.userId,
      notificationId: req.params.id,
    });
    res.status(200).json({ success: true, data: { notification } });
  } catch (error) {
    next(error);
  }
}
