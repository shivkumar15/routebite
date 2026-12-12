import mongoose from 'mongoose';
import {
  CHAT_CONVERSATION_STATUS,
  CHAT_LIMITS,
  CHAT_SENDER_ROLE,
} from '../constants/chat.constants.js';

const chatConversationSchema = new mongoose.Schema(
  {
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
      index: true,
    },
    assignmentNumber: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    partnerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Partner',
      required: true,
      index: true,
    },
    partnerUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: Object.values(CHAT_CONVERSATION_STATUS),
      default: CHAT_CONVERSATION_STATUS.ACTIVE,
      required: true,
      index: true,
    },
    closedReason: {
      type: String,
      trim: true,
      maxlength: 120,
      default: null,
    },
    closedAt: {
      type: Date,
      default: null,
    },
    lastMessage: {
      type: String,
      trim: true,
      maxlength: CHAT_LIMITS.MAX_MESSAGE_LENGTH,
      default: null,
    },
    lastMessageAt: {
      type: Date,
      default: null,
    },
    lastMessageSenderRole: {
      type: String,
      enum: [...Object.values(CHAT_SENDER_ROLE), null],
      default: null,
    },
    customerLastReadAt: {
      type: Date,
      default: null,
    },
    partnerLastReadAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

chatConversationSchema.index({ orderId: 1, assignmentNumber: 1 }, { unique: true });
chatConversationSchema.index({ customerId: 1, updatedAt: -1 });
chatConversationSchema.index({ partnerId: 1, updatedAt: -1 });

export const ChatConversation = mongoose.model('ChatConversation', chatConversationSchema);
