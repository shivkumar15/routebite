import { Router } from 'express';
import {
  approve,
  clearLocationFlag,
  clearMismatch,
  partnerStats,
  pending,
  reject,
} from '../controllers/admin-partner.controller.js';
import { verifyPartnerBankByAdmin } from '../controllers/partner-bank.controller.js';
import {
  adjustPayout,
  listPayouts,
  orderDetail,
  orders,
  releasePayout,
  resolveOrder,
  resolveTopupOrder,
  retryPayout,
} from '../controllers/admin-operations.controller.js';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware.js';
import { validateRequest } from '../middleware/validate.middleware.js';
import { orderIdValidators } from '../validators/order.validators.js';
import {
  partnerIdValidators,
  rejectPartnerValidators,
} from '../validators/partner.validators.js';

const router = Router();

router.use(requireAuth, requireAdmin);

router.get('/orders', orders);
router.get('/orders/:orderId', orderIdValidators, validateRequest, orderDetail);
router.post('/orders/:orderId/resolve', orderIdValidators, validateRequest, resolveOrder);
router.post('/orders/:orderId/topup/resolve', orderIdValidators, validateRequest, resolveTopupOrder);
router.get('/payouts', listPayouts);
router.post('/payouts/:orderId/release', orderIdValidators, validateRequest, releasePayout);
router.post('/payouts/:orderId/adjust', orderIdValidators, validateRequest, adjustPayout);
router.post('/payouts/:orderId/retry', orderIdValidators, validateRequest, retryPayout);

router.get('/partners/pending', pending);
router.get('/partners/stats', partnerStats);
router.post('/partners/:partnerId/approve', partnerIdValidators, validateRequest, approve);
router.post('/partners/:partnerId/reject', rejectPartnerValidators, validateRequest, reject);
router.post('/partners/:partnerId/clear-location-flag', partnerIdValidators, validateRequest, clearLocationFlag);
router.post('/partners/:partnerId/clear-mismatch', partnerIdValidators, validateRequest, clearMismatch);
router.post('/partners/:partnerId/bank-details/verify', partnerIdValidators, validateRequest, verifyPartnerBankByAdmin);

export default router;
