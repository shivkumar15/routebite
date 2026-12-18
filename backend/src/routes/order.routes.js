import { Router } from 'express';
import { customerDemoLedger } from '../controllers/accounting.controller.js';
import {
  detail as chatDetail,
  listMessages as chatListMessages,
  markRead as chatMarkRead,
  sendMessage as chatSendMessage,
} from '../controllers/chat.controller.js';
import {
  approvePrice,
  chooseDifferenceRefundMethod,
  failPriceTopup,
  rejectPrice,
  rematchOriginalPrice,
  reportCustomerTopupProblem,
  submitDifferenceDispute,
} from '../controllers/delivery.controller.js';
import { generateDeliveryOtp } from '../controllers/delivery-otp.controller.js';
import { detail as matchingDetail } from '../controllers/matching.controller.js';
import { create, detail, list, update } from '../controllers/order.controller.js';
import {
  createPayment,
  createTopupCheckout,
  paymentStatus,
  verifyPayment,
} from '../controllers/payment.controller.js';
import { create as createRating, detail as ratingDetail } from '../controllers/rating.controller.js';
import { cancelCustomer, rematchDecision, requestSupport } from '../controllers/recovery.controller.js';
import { customerTracking } from '../controllers/tracking.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { createRateLimiter } from '../middleware/security.middleware.js';
import { validateRequest } from '../middleware/validate.middleware.js';
import {
  chatMessagesQueryValidators,
  chatOrderIdValidators,
  sendChatMessageValidators,
} from '../validators/chat.validators.js';
import {
  differenceDisputeValidators,
  differenceRefundChoiceValidators,
  reportProblemValidators,
} from '../validators/delivery.validators.js';
import { orderDraftValidators, orderIdValidators } from '../validators/order.validators.js';
import {
  createPaymentValidators,
  paymentStatusValidators,
  verifyPaymentValidators,
} from '../validators/payment.validators.js';
import { ratingValidators } from '../validators/rating.validators.js';
import { recoveryReasonValidators, rematchDecisionValidators } from '../validators/recovery.validators.js';

const router = Router();
const chatMessageRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 40,
  keyPrefix: 'chat-message',
});

router.use(requireAuth);

router.post('/', orderDraftValidators, validateRequest, create);
router.get('/', list);
router.post('/:orderId/payment', createPaymentValidators, validateRequest, createPayment);
router.get('/:orderId/payment', paymentStatusValidators, validateRequest, paymentStatus);
router.post('/:orderId/payment/verify', verifyPaymentValidators, validateRequest, verifyPayment);
router.post('/:orderId/topup/checkout', paymentStatusValidators, validateRequest, createTopupCheckout);
router.post('/:orderId/topup/verify', verifyPaymentValidators, validateRequest, verifyPayment);
router.get('/:orderId/matching', orderIdValidators, validateRequest, matchingDetail);
router.get('/:orderId/chat', chatOrderIdValidators, validateRequest, chatDetail);
router.get(
  '/:orderId/chat/messages',
  chatMessagesQueryValidators,
  validateRequest,
  chatListMessages,
);
router.post(
  '/:orderId/chat/messages',
  chatMessageRateLimiter,
  sendChatMessageValidators,
  validateRequest,
  chatSendMessage,
);
router.post('/:orderId/chat/read', chatOrderIdValidators, validateRequest, chatMarkRead);
router.get('/:orderId/tracking', orderIdValidators, validateRequest, customerTracking);
router.get('/:orderId/demo-ledger', orderIdValidators, validateRequest, customerDemoLedger);
router.get('/:orderId/rating', orderIdValidators, validateRequest, ratingDetail);
router.post(
  '/:orderId/rating',
  [...orderIdValidators, ...ratingValidators],
  validateRequest,
  createRating,
);
router.post('/:orderId/delivery-otp', orderIdValidators, validateRequest, generateDeliveryOtp);
router.post(
  '/:orderId/cancel',
  [...orderIdValidators, ...recoveryReasonValidators],
  validateRequest,
  cancelCustomer,
);
router.post(
  '/:orderId/support-request',
  [...orderIdValidators, ...recoveryReasonValidators],
  validateRequest,
  requestSupport,
);
router.post(
  '/:orderId/rematch-decision',
  [...orderIdValidators, ...rematchDecisionValidators],
  validateRequest,
  rematchDecision,
);
router.post(
  '/:orderId/price-adjustment/approve',
  orderIdValidators,
  validateRequest,
  approvePrice,
);
router.post(
  '/:orderId/price-adjustment/reject',
  orderIdValidators,
  validateRequest,
  rejectPrice,
);
router.post(
  '/:orderId/price-adjustment/topup-failed',
  orderIdValidators,
  validateRequest,
  failPriceTopup,
);
router.post(
  '/:orderId/price-adjustment/rematch-original',
  orderIdValidators,
  validateRequest,
  rematchOriginalPrice,
);
router.post(
  '/:orderId/difference-refund-choice',
  [...orderIdValidators, ...differenceRefundChoiceValidators],
  validateRequest,
  chooseDifferenceRefundMethod,
);
router.post(
  '/:orderId/difference-dispute',
  [...orderIdValidators, ...differenceDisputeValidators],
  validateRequest,
  submitDifferenceDispute,
);
router.post(
  '/:orderId/report-problem',
  [...orderIdValidators, ...reportProblemValidators],
  validateRequest,
  reportCustomerTopupProblem,
);
router.get('/:orderId', orderIdValidators, validateRequest, detail);
router.patch('/:orderId', [...orderIdValidators, ...orderDraftValidators], validateRequest, update);

export default router;
