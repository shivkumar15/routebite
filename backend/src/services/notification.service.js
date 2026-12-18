import { Notification } from '../models/notification.model.js';
import { User } from '../models/user.model.js';
import { AppError } from '../utils/app-error.js';
import { sendNotificationEmail } from './email.service.js';
import { emitToCustomer } from './realtime.service.js';

const IMPORTANT_EMAIL_TYPES = new Set([
  'PARTNER_REFUSED_REMATCH_DECISION',
  'ORDER_REMATCH_EXPIRED',
  'MATCHING_FAILED',
  'ADMIN_REVIEW_REQUIRED',
  'REFUND_INITIATED',
]);

function toSafeNotification(doc) {
  if (!doc) return null;
  return {
    id: doc._id.toString(),
    userId: doc.userId.toString(),
    type: doc.type,
    orderId: doc.orderId ? doc.orderId.toString() : null,
    title: doc.title,
    body: doc.body,
    readAt: doc.readAt ?? null,
    createdAt: doc.createdAt,
  };
}

export async function notify({
  userId,
  type,
  orderId = null,
  title,
  body,
  sendEmail = IMPORTANT_EMAIL_TYPES.has(type),
}) {
  if (!userId) return null;

  let notification = null;
  try {
    notification = await Notification.create({
      userId,
      type,
      orderId,
      title,
      body,
      readAt: null,
      createdAt: new Date(),
    });
  } catch (error) {
    console.warn('Could not persist notification:', error?.message);
  }

  const safe = notification
    ? toSafeNotification(notification)
    : {
        id: `${Date.now()}`,
        userId: String(userId),
        type,
        orderId: orderId ? String(orderId) : null,
        title,
        body,
        readAt: null,
        createdAt: new Date(),
      };

  emitToCustomer(String(userId), 'notification:new', safe);

  if (sendEmail) {
    try {
      const user = await User.findById(userId).select('email').lean();
      if (user?.email) {
        await sendNotificationEmail({
          email: user.email,
          subject: title,
          text: body,
        });
      }
    } catch (error) {
      console.warn('Notification email failed:', error?.message);
    }
  }

  return safe;
}

export async function listUserNotifications(userId, limit = 30) {
  const [items, unreadCount] = await Promise.all([
    Notification.find({ userId })
      .sort({ createdAt: -1 })
      .limit(Math.min(Math.max(Number(limit) || 30, 1), 100))
      .lean(),
    Notification.countDocuments({ userId, readAt: null }),
  ]);

  return {
    notifications: items.map(toSafeNotification),
    unreadCount,
  };
}

export async function markNotificationRead({ userId, notificationId }) {
  const updated = await Notification.findOneAndUpdate(
    { _id: notificationId, userId },
    { $set: { readAt: new Date() } },
    { returnDocument: 'after' },
  );

  if (!updated) {
    throw new AppError('Notification not found.', {
      statusCode: 404,
      code: 'NOTIFICATION_NOT_FOUND',
    });
  }

  return toSafeNotification(updated);
}
