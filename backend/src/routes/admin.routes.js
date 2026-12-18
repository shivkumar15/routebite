import { Router } from 'express';
import {
  approve,
  clearLocationFlag,
  clearMismatch,
  partnerStats,
  pending,
  reject,
} from '../controllers/admin-partner.controller.js';
import {
  orderDetail,
  orders,
  resolveOrder,
  resolveTopupOrder,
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

router.get('/partners/pending', pending);
router.get('/partners/stats', partnerStats);
router.post('/partners/:partnerId/approve', partnerIdValidators, validateRequest, approve);
router.post('/partners/:partnerId/reject', rejectPartnerValidators, validateRequest, reject);
router.post('/partners/:partnerId/clear-location-flag', partnerIdValidators, validateRequest, clearLocationFlag);
router.post('/partners/:partnerId/clear-mismatch', partnerIdValidators, validateRequest, clearMismatch);

export default router;
