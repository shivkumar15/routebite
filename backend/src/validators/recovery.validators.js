import { body } from 'express-validator';
import { PARTNER_REFUSAL_REASONS } from '../constants/recovery.constants.js';

export const recoveryReasonValidators = [
  body('reason')
    .optional({ nullable: true, checkFalsy: true })
    .isString()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Recovery reason must be at most 500 characters.'),
];

export const rematchDecisionValidators = [
  body('decision')
    .isIn(['REMATCH', 'CANCEL'])
    .withMessage('Decision must be REMATCH or CANCEL.'),
];

export const partnerRefusalValidators = [
  body('reasonCode')
    .isIn(Object.values(PARTNER_REFUSAL_REASONS))
    .withMessage(
      `reasonCode must be one of: ${Object.values(PARTNER_REFUSAL_REASONS).join(', ')}.`,
    ),
  ...recoveryReasonValidators,
];
