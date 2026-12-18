import {
  adminAdjustPayout,
  adminListPayouts,
  adminReleasePayout,
  adminRetryPayout,
  getAdminOrderDetail,
  listAdminOrders,
  resolveAdminAfterPickupOrder,
  resolveAdminTopupOrder,
} from '../services/admin-operations.service.js';
import { attachAdminOrderStopReasons } from '../services/admin-order-stop-reason.service.js';

export async function orders(req, res, next) {
  try {
    const result = await listAdminOrders({ filter: req.query.filter });
    const enriched = await attachAdminOrderStopReasons(result);
    res.status(200).json({ success: true, data: enriched });
  } catch (error) {
    next(error);
  }
}

export async function orderDetail(req, res, next) {
  try {
    const detail = await getAdminOrderDetail(req.params.orderId);
    res.status(200).json({ success: true, data: detail });
  } catch (error) {
    next(error);
  }
}

export async function resolveOrder(req, res, next) {
  try {
    const detail = await resolveAdminAfterPickupOrder({
      orderId: req.params.orderId,
      adminUserId: req.auth.userId,
      action: req.body.action,
      partialAmountPaise: req.body.partialAmountPaise ?? null,
      reason: req.body.reason ?? '',
    });
    res.status(200).json({ success: true, data: detail });
  } catch (error) {
    next(error);
  }
}


export async function resolveTopupOrder(req, res, next) {
  try {
    const detail = await resolveAdminTopupOrder({
      orderId: req.params.orderId,
      adminUserId: req.auth.userId,
      action: req.body.action,
      extendMinutes: req.body.extendMinutes,
      reason: req.body.reason ?? '',
    });
    res.status(200).json({ success: true, data: detail });
  } catch (error) {
    next(error);
  }
}


export async function releasePayout(req, res, next) {
  try {
    const payout = await adminReleasePayout({
      orderId: req.params.orderId,
      adminUserId: req.auth.userId,
      reason: req.body.reason ?? '',
    });
    res.status(200).json({ success: true, data: { payout } });
  } catch (error) {
    next(error);
  }
}

export async function adjustPayout(req, res, next) {
  try {
    const payout = await adminAdjustPayout({
      orderId: req.params.orderId,
      adminUserId: req.auth.userId,
      adjustmentPaise: req.body.adjustmentPaise,
      reason: req.body.reason ?? '',
    });
    res.status(200).json({ success: true, data: { payout } });
  } catch (error) {
    next(error);
  }
}

export async function listPayouts(req, res, next) {
  try {
    const data = await adminListPayouts({
      status: req.query.status,
      page: req.query.page,
      limit: req.query.limit,
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

export async function retryPayout(req, res, next) {
  try {
    const payout = await adminRetryPayout({
      orderId: req.params.orderId,
      adminUserId: req.auth.userId,
      reason: req.body.reason ?? '',
    });
    res.status(200).json({ success: true, data: { payout } });
  } catch (error) {
    next(error);
  }
}
