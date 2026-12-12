import { body, param, query } from 'express-validator';
import { CHAT_LIMITS } from '../constants/chat.constants.js';

export const chatOrderIdValidators = [
  param('orderId').isMongoId().withMessage('Order ID must be a valid identifier.'),
];

export const chatMessagesQueryValidators = [
  ...chatOrderIdValidators,
  query('limit')
    .optional()
    .isInt({ min: 1, max: CHAT_LIMITS.MAX_MESSAGE_LENGTH })
    .toInt()
    .withMessage('Limit must be a positive integer.'),
  query('before')
    .optional()
    .isString()
    .trim()
    .isLength({ min: 1, max: 120 })
    .withMessage('Invalid pagination cursor.'),
];

export const sendChatMessageValidators = [
  ...chatOrderIdValidators,
  body('message')
    .isString()
    .withMessage('Message must be text.')
    .trim()
    .notEmpty()
    .withMessage('Message cannot be empty.')
    .isLength({ max: CHAT_LIMITS.MAX_MESSAGE_LENGTH })
    .withMessage(`Message cannot exceed ${CHAT_LIMITS.MAX_MESSAGE_LENGTH} characters.`),
  body('clientMessageId')
    .optional({ nullable: true })
    .isString()
    .trim()
    .isLength({ min: 1, max: CHAT_LIMITS.MAX_CLIENT_MESSAGE_ID_LENGTH })
    .withMessage('clientMessageId must be a valid string.'),
];
