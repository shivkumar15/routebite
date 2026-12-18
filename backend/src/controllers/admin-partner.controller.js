import {
  approvePartner,
  clearPartnerLocationFlag,
  listPartnerOperationsStats,
  listPendingPartners,
  rejectPartner,
} from '../services/partner.service.js';

export async function pending(req, res, next) {
  try {
    const partners = await listPendingPartners();

    res.status(200).json({
      success: true,
      data: { partners },
    });
  } catch (error) {
    next(error);
  }
}

export async function approve(req, res, next) {
  try {
    const partner = await approvePartner({
      partnerId: req.params.partnerId,
      adminUserId: req.auth.userId,
    });

    res.status(200).json({
      success: true,
      data: { partner },
    });
  } catch (error) {
    next(error);
  }
}

export async function reject(req, res, next) {
  try {
    const partner = await rejectPartner({
      partnerId: req.params.partnerId,
      adminUserId: req.auth.userId,
      reason: req.body.reason,
    });

    res.status(200).json({
      success: true,
      data: { partner },
    });
  } catch (error) {
    next(error);
  }
}

export async function partnerStats(req, res, next) {
  try {
    const partners = await listPartnerOperationsStats();
    res.status(200).json({ success: true, data: { partners } });
  } catch (error) {
    next(error);
  }
}

export async function clearLocationFlag(req, res, next) {
  try {
    const partner = await clearPartnerLocationFlag({
      partnerId: req.params.partnerId,
    });
    res.status(200).json({ success: true, data: { partner } });
  } catch (error) {
    next(error);
  }
}


import { clearPartnerMismatchFlag } from '../services/admin-operations.service.js';

export async function clearMismatch(req, res, next) {
  try {
    const partner = await clearPartnerMismatchFlag({
      partnerId: req.params.partnerId,
      adminUserId: req.auth.userId,
      reason: req.body.reason ?? '',
    });
    res.status(200).json({ success: true, data: { partner } });
  } catch (error) {
    next(error);
  }
}
