import { Router } from 'express';
import { partnerEarnings } from '../controllers/accounting.controller.js';
import {
  confirmPartnerPickup,
  reportPartnerPrice,
  requestPartnerPriceIncrease,
  startPartnerPickup,
  submitPartnerPaymentProof,
  submitPartnerPriceQuote,
} from '../controllers/delivery.controller.js';
import {
  requestPartnerDeliveryOtp,
  verifyPartnerDeliveryOtp,
} from '../controllers/delivery-otp.controller.js';
import {
  accept as acceptOffer,
  list as listOffers,
  reject as rejectOffer,
} from '../controllers/offer.controller.js';
import {
  activeOrder,
  apply,
  me,
  operationalState,
  updateAvailability,
  updateLocation,
} from '../controllers/partner.controller.js';
import {
  createMyBankDetails,
  getMyBankDetails,
  requestBankChangeOtp,
  updateMyBankDetails,
} from '../controllers/partner-bank.controller.js';
import {
  downloadMyPayoutsCsv,
  listMyPayouts,
  myPayoutDetail,
  myPayoutSummary,
  submitPayoutDispute,
} from '../controllers/partner-payout.controller.js';
import { partnerReviews } from '../controllers/rating.controller.js';
import { partnerCannotComplete } from '../controllers/recovery.controller.js';
import {
  startPartnerDelivery,
  updatePartnerDeliveryLocation,
} from '../controllers/tracking.controller.js';
import {
  cancel,
  complete,
  create,
  detail,
  list,
  start,
} from '../controllers/trip.controller.js';
import { requireApprovedPartner, requireAuth } from '../middleware/auth.middleware.js';
import { createRateLimiter } from '../middleware/security.middleware.js';
import { validateRequest } from '../middleware/validate.middleware.js';
import {
  actualFoodPriceValidators,
  deliveryOtpValidators,
  paymentProofValidators,
  priceIncreaseRequestValidators,
  priceQuoteValidators,
} from '../validators/delivery.validators.js';
import { offerIdValidators } from '../validators/offer.validators.js';
import { orderIdValidators } from '../validators/order.validators.js';
import {
  bankDetailsValidators,
  changeBankDetailsValidators,
  partnerApplicationValidators,
  partnerAvailabilityValidators,
  partnerLocationValidators,
} from '../validators/partner.validators.js';
import {
  partnerRefusalValidators,
  recoveryReasonValidators,
} from '../validators/recovery.validators.js';
import { createTripValidators, tripIdValidators } from '../validators/trip.validators.js';

const router = Router();
const locationRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  keyPrefix: 'partner-location',
  keyGenerator: (req) => req.auth?.partnerId || req.ip,
});

const bankRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyPrefix: 'partner-bank',
  keyGenerator: (req) => req.auth?.partnerId || req.ip,
});

router.post('/apply', requireAuth, partnerApplicationValidators, validateRequest, apply);
router.get('/profile', requireAuth, me);

router.get('/bank-details', requireAuth, requireApprovedPartner, bankRateLimiter, getMyBankDetails);
router.post(
  '/bank-details',
  requireAuth,
  requireApprovedPartner,
  bankRateLimiter,
  bankDetailsValidators,
  validateRequest,
  createMyBankDetails,
);
router.post(
  '/bank-details/change-otp',
  requireAuth,
  requireApprovedPartner,
  bankRateLimiter,
  requestBankChangeOtp,
);
router.put(
  '/bank-details',
  requireAuth,
  requireApprovedPartner,
  bankRateLimiter,
  changeBankDetailsValidators,
  validateRequest,
  updateMyBankDetails,
);

router.get('/operational-state', requireAuth, requireApprovedPartner, operationalState);
router.get('/active-order', requireAuth, requireApprovedPartner, activeOrder);
router.get('/earnings', requireAuth, requireApprovedPartner, partnerEarnings);
router.get('/payouts/summary', requireAuth, requireApprovedPartner, bankRateLimiter, myPayoutSummary);
router.get('/payouts/statement.csv', requireAuth, requireApprovedPartner, bankRateLimiter, downloadMyPayoutsCsv);
router.get('/payouts', requireAuth, requireApprovedPartner, bankRateLimiter, listMyPayouts);
router.get(
  '/payouts/:orderId',
  requireAuth,
  requireApprovedPartner,
  bankRateLimiter,
  orderIdValidators,
  validateRequest,
  myPayoutDetail,
);
router.post(
  '/payouts/:orderId/dispute',
  requireAuth,
  requireApprovedPartner,
  bankRateLimiter,
  orderIdValidators,
  validateRequest,
  submitPayoutDispute,
);
router.get('/ratings', requireAuth, requireApprovedPartner, partnerReviews);
router.post('/active-order/start-pickup', requireAuth, requireApprovedPartner, startPartnerPickup);
router.post(
  '/active-order/cannot-complete',
  requireAuth,
  requireApprovedPartner,
  partnerRefusalValidators,
  validateRequest,
  partnerCannotComplete,
);
router.post(
  '/active-order/actual-price',
  requireAuth,
  requireApprovedPartner,
  actualFoodPriceValidators,
  validateRequest,
  reportPartnerPrice,
);
router.post(
  '/active-order/price-quote',
  requireAuth,
  requireApprovedPartner,
  priceQuoteValidators,
  validateRequest,
  submitPartnerPriceQuote,
);
router.post(
  '/active-order/price-increase-request',
  requireAuth,
  requireApprovedPartner,
  priceIncreaseRequestValidators,
  validateRequest,
  requestPartnerPriceIncrease,
);
router.post(
  '/active-order/payment-proof',
  requireAuth,
  requireApprovedPartner,
  paymentProofValidators,
  validateRequest,
  submitPartnerPaymentProof,
);
router.post('/active-order/confirm-pickup', requireAuth, requireApprovedPartner, confirmPartnerPickup);
router.post('/active-order/start-delivery', requireAuth, requireApprovedPartner, startPartnerDelivery);
router.post('/active-order/request-delivery-otp', requireAuth, requireApprovedPartner, requestPartnerDeliveryOtp);
router.post(
  '/active-order/verify-delivery-otp',
  requireAuth,
  requireApprovedPartner,
  deliveryOtpValidators,
  validateRequest,
  verifyPartnerDeliveryOtp,
);
router.put(
  '/active-order/location',
  requireAuth,
  requireApprovedPartner,
  locationRateLimiter,
  partnerLocationValidators,
  validateRequest,
  updatePartnerDeliveryLocation,
);
router.patch(
  '/availability',
  requireAuth,
  requireApprovedPartner,
  partnerAvailabilityValidators,
  validateRequest,
  updateAvailability,
);
router.put(
  '/location',
  requireAuth,
  requireApprovedPartner,
  locationRateLimiter,
  partnerLocationValidators,
  validateRequest,
  updateLocation,
);

router.get('/offers', requireAuth, requireApprovedPartner, listOffers);
router.post(
  '/offers/:offerId/accept',
  requireAuth,
  requireApprovedPartner,
  offerIdValidators,
  validateRequest,
  acceptOffer,
);
router.post(
  '/offers/:offerId/reject',
  requireAuth,
  requireApprovedPartner,
  offerIdValidators,
  validateRequest,
  rejectOffer,
);

router.post(
  '/trips',
  requireAuth,
  requireApprovedPartner,
  createTripValidators,
  validateRequest,
  create,
);
router.get('/trips', requireAuth, requireApprovedPartner, list);
router.get(
  '/trips/:tripId',
  requireAuth,
  requireApprovedPartner,
  tripIdValidators,
  validateRequest,
  detail,
);
router.post(
  '/trips/:tripId/start',
  requireAuth,
  requireApprovedPartner,
  tripIdValidators,
  validateRequest,
  start,
);
router.post(
  '/trips/:tripId/cancel',
  requireAuth,
  requireApprovedPartner,
  tripIdValidators,
  validateRequest,
  cancel,
);
router.post(
  '/trips/:tripId/complete',
  requireAuth,
  requireApprovedPartner,
  tripIdValidators,
  validateRequest,
  complete,
);

export default router;
