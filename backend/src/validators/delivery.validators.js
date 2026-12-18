import { body } from 'express-validator';

export const actualFoodPriceValidators = [
  body('actualFoodCostPaise')
    .isInt({ min: 0, max: 100000000 })
    .withMessage('Actual food price must be integer paise.'),
  body('receiptAssetId')
    .optional({ nullable: true, checkFalsy: true })
    .isMongoId()
    .withMessage('Receipt asset id is invalid.'),
];

export const priceQuoteValidators = [
  body('quotePaise')
    .isInt({ min: 0, max: 100000000 })
    .withMessage('Quoted food price must be integer paise.'),
  body('receiptAssetId')
    .optional({ nullable: true, checkFalsy: true })
    .isMongoId()
    .withMessage('Receipt asset id is invalid.'),
];

export const priceIncreaseRequestValidators = [
  body('quotedFoodCostPaise')
    .isInt({ min: 0, max: 100000000 })
    .withMessage('Quoted food cost must be integer paise.'),
];

export const paymentProofValidators = [
  body('amountPaidPaise')
    .isInt({ min: 0, max: 100000000 })
    .withMessage('Amount paid must be integer paise.'),
  body('paymentProofAssetId')
    .optional({ nullable: true, checkFalsy: true })
    .isMongoId()
    .withMessage('Payment proof asset id must be valid.'),
  body('assetId')
    .optional({ nullable: true, checkFalsy: true })
    .isMongoId()
    .withMessage('Asset id must be valid.'),
];

export const deliveryOtpValidators = [
  body('otp')
    .isString()
    .matches(/^\d{6}$/)
    .withMessage('Delivery OTP must be a 6-digit code.'),
];

export const differenceRefundChoiceValidators = [
  body('method')
    .isIn(['REFUND_TO_ORIGINAL', 'WALLET_CREDIT', 'TIP_PARTNER'])
    .withMessage('Refund method must be REFUND_TO_ORIGINAL, WALLET_CREDIT, or TIP_PARTNER.'),
];

export const differenceDisputeValidators = [
  body('reason')
    .optional({ nullable: true, checkFalsy: true })
    .isString()
    .trim()
    .isLength({ min: 1, max: 400 })
    .withMessage('Dispute reason must be between 1 and 400 characters.'),
];


export const reportProblemValidators = [
  body('message')
    .optional({ nullable: true, checkFalsy: true })
    .isString()
    .trim()
    .isLength({ min: 1, max: 500 })
    .withMessage('Problem message must be between 1 and 500 characters.'),
];
