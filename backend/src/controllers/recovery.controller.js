import {
  cancelCustomerOrder,
  reportPartnerCannotComplete,
  requestCustomerSupportReview,
  resolveCustomerRematchDecision,
} from '../services/recovery.service.js';
import { getCustomerOrder } from '../services/order.service.js';

function toRecovery(order) {
  return {
    event: order.recovery?.lastEvent ?? 'NONE',
    actor: order.recovery?.lastActor ?? null,
    reason: order.recovery?.reason ?? null,
    occurredAt: order.recovery?.occurredAt ?? null,
    rematchCount: order.recovery?.rematchCount ?? 0,
    rematchDecisionExpiresAt: order.recovery?.rematchDecisionExpiresAt ?? null,
  };
}

export async function cancelCustomer(req, res, next) {
  try {
    const order = await cancelCustomerOrder({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
      reason: req.body.reason,
    });

    res.status(200).json({
      success: true,
      data: {
        order: {
          id: order._id.toString(),
          status: order.status,
          recovery: toRecovery(order),
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function requestSupport(req, res, next) {
  try {
    await requestCustomerSupportReview({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
      reason: req.body?.reason,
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

export async function partnerCannotComplete(req, res, next) {
  try {
    const result = await reportPartnerCannotComplete({
      partnerId: req.auth.partnerId,
      reasonCode: req.body.reasonCode,
      reason: req.body.reason,
    });

    res.status(200).json({
      success: true,
      data: {
        order: {
          id: result.order._id.toString(),
          status: result.order.status,
          recovery: toRecovery(result.order),
        },
        rematching: result.rematching,
        matchingStatus: result.matching?.status ?? null,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function rematchDecision(req, res, next) {
  try {
    const result = await resolveCustomerRematchDecision({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
      decision: req.body.decision,
    });
    const order = await getCustomerOrder({
      customerId: req.auth.userId,
      orderId: req.params.orderId,
    });

    res.status(200).json({
      success: true,
      data: {
        order,
        matchingStatus: result.matching?.status ?? null,
        idempotent: Boolean(result.idempotent),
      },
    });
  } catch (error) {
    next(error);
  }
}
