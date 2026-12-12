import mongoose from 'mongoose';
import { CHAT_LIMITS, CHAT_SENDER_ROLE } from '../constants/chat.constants.js';

const chatMessageSchema = new mongoose.Schema(
  {
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ChatConversation',
      required: true,
      index: true,
    },
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
      index: true,
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    senderRole: {
      type: String,
      enum: Object.values(CHAT_SENDER_ROLE),
      required: true,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: CHAT_LIMITS.MAX_MESSAGE_LENGTH,
    },
    clientMessageId: {
      type: String,
      trim: true,
      maxlength: CHAT_LIMITS.MAX_CLIENT_MESSAGE_ID_LENGTH,
      default: null,
    },
    readAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

chatMessageSchema.index({ conversationId: 1, createdAt: -1, _id: -1 });
chatMessageSchema.index(
  { conversationId: 1, senderId: 1, clientMessageId: 1 },
  {
    unique: true,
    partialFilterExpression: { clientMessageId: { $type: 'string' } },
  },
);

export const ChatMessage = mongoose.model('ChatMessage', chatMessageSchema);
