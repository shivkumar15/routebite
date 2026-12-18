import {
  confirmFoodPickup,
  rematchAtOriginalPrice,
  reportActualFoodPrice,
  reportTopupProblem,
  resolveCustomerPriceDecision,
  startPickup,
  submitPaymentProof,
  submitPriceQuote,
} from '../services/delivery.service.js';
import {
  applyDifferenceRefundChoice,
  disputeCompletedOrderAmount,
} from '../services/difference-refund.service.js';
import { getPartnerActiveOrder } from '../services/partner-active-order.service.js';
import { getCustomerOrder } from '../services/order.service.js';
import { failTopupAndRejectPrice } from '../services/payment.service.js';

export async function startPartnerPickup(req, res, next) {
  try {
    await startPickup({ partnerId: req.auth.partnerId });
    const order = await getPartnerActiveOrder(req.auth.partnerId);
    res.status(200).json({ success: true, data: { order } });
  } catch (error) {
    next(error);
  }
}

export async function reportPartnerPrice(req, res, next) {
  try {
    await reportActualFoodPrice({
      partnerId: req.auth.partnerId,
      actualFoodCostPaise: req.body.actualFoodCostPaise,
      receiptAssetId: req.body.receiptAssetId ?? null,
    });
    const order = await getPartnerActiveOrder(req.auth.partnerId);
    res.status(200).json({ success: true, data: { order } });
  } catch (error) {
    next(error);
  }
}

export async function submitPartnerPriceQuote(req, res, next) {
  try {
    await submitPriceQuote({
      partnerId: req.auth.partnerId,
      quotePaise: req.body.quotePaise,
      receiptAssetId: req.body.receiptAssetId ?? null,
    });
    const order = await getPartnerActiveOrder(req.auth.partnerId);
    res.status(200).json({ success: true, data: { order } });
  } catch (error) {
    next(error);
  }
}

export async function requestPartnerPriceIncrease(req, res, next) {
  try {
    const result = await submitPriceQuote({
      partnerId: req.auth.partnerId,
      quotePaise: req.body.quotedFoodCostPaise,
      receiptAssetId: null,
    });
    const order = await getPartnerActiveOrder(req.auth.partnerId);
    const diff = Number(result.priceAdjustment?.differencePaise ?? 0);
    res.status(200).json({
      success: true,
      data: {
        order,
        approvalRequired: diff > 0,
        differenceToPayPaise: Math.max(0, diff),
        message:
          diff <= 0
            ? 'No approval needed, you can pay now.'
            : 'Do not pay the shop yet. Waiting for customer approval.',
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function submitPartnerPaymentProof(req, res, next) {
  try {
    await submitPaymentProof({
      partnerId: req.auth.partnerId,
      amountPaidPaise: req.body.amountPaidPaise,
      paymentProofAssetId: req.body.paymentProofAssetId ?? req.body.assetId ?? null,
    });
    const order = await getPartnerActiveOrder(req.auth.partnerId);
    res.status(200).json({ success: true, data: { order } });
  } catch (error) {
    next(error);
  }
}

export async function confirmPartnerPickup(req, res, next) {
  try {
    await confirmFoodPickup({ partnerId: req.auth.partnerId });
    const order = await getPartnerActiveOrder(req.auth.partnerId);
    res.status(200).json({ success: true, data: { order } });
  } catch (error) {
    next(error);
  }
}

async function respondToPriceDecision(req, res, next, decision) {
  try {
    const result = await resolveCustomerPriceDecision({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
      decision,
    });
    const order = await getCustomerOrder({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
    });
    res.status(200).json({
      success: true,
      data: {
        order,
        payment: result?.topup?.payment ?? null,
        checkout: result?.topup?.checkout ?? null,
      },
    });
  } catch (error) {
    next(error);
  }
}

export function approvePrice(req, res, next) {
  return respondToPriceDecision(req, res, next, 'APPROVE');
}

export function rejectPrice(req, res, next) {
  return respondToPriceDecision(req, res, next, 'REJECT');
}

export async function failPriceTopup(req, res, next) {
  try {
    const payment = await failTopupAndRejectPrice({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
      providerOrderId: req.body?.providerOrderId ?? null,
      reason: req.body?.reason ?? 'Top-up payment failed.',
    });
    const order = await getCustomerOrder({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
    });
    res.status(200).json({ success: true, data: { order, payment } });
  } catch (error) {
    next(error);
  }
}

export async function rematchOriginalPrice(req, res, next) {
  try {
    const result = await rematchAtOriginalPrice({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
    });
    const order = await getCustomerOrder({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
    });
    res.status(200).json({
      success: true,
      data: { order, matchingStatus: result.matching?.status ?? null },
    });
  } catch (error) {
    next(error);
  }
}

export async function chooseDifferenceRefundMethod(req, res, next) {
  try {
    const result = await applyDifferenceRefundChoice({
      orderId: req.params.orderId,
      customerId: req.auth.userId,
      method: req.body.method,
    });
    const order = await getCustomerOrder({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
    });
    res.status(200).json({
      success: true,
      data: {
        order,
        alreadyProcessed: result.alreadyProcessed,
        method: result.method,
        amountPaise: result.amountPaise,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function submitDifferenceDispute(req, res, next) {
  try {
    const result = await disputeCompletedOrderAmount({
      orderId: req.params.orderId,
      customerId: req.auth.userId,
      reason: req.body?.reason,
    });
    const order = await getCustomerOrder({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
    });
    res.status(200).json({
      success: true,
      data: {
        order,
        alreadyDisputed: result.alreadyDisputed,
      },
    });
  } catch (error) {
    next(error);
  }
}


export async function reportCustomerTopupProblem(req, res, next) {
  try {
    await reportTopupProblem({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
      message: req.body?.message,
    });
    const order = await getCustomerOrder({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
    });
    res.status(200).json({ success: true, data: { order } });
  } catch (error) {
    next(error);
  }
}
