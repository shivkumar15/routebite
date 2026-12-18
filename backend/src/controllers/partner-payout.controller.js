import {
  disputePartnerPayout,
  generatePartnerPayoutsCsv,
  getPartnerPayoutDetail,
  getPartnerPayoutSummary,
  listPartnerPayouts,
} from '../services/partner-payout-query.service.js';

export async function listMyPayouts(req, res, next) {
  try {
    const data = await listPartnerPayouts({
      partnerId: req.auth.partnerId,
      page: req.query.page,
      limit: req.query.limit,
      status: req.query.status || null,
      from: req.query.from || null,
      to: req.query.to || null,
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

export async function myPayoutSummary(req, res, next) {
  try {
    const summary = await getPartnerPayoutSummary(req.auth.partnerId);
    res.status(200).json({ success: true, data: { summary } });
  } catch (error) {
    next(error);
  }
}

export async function myPayoutDetail(req, res, next) {
  try {
    const payout = await getPartnerPayoutDetail({
      partnerId: req.auth.partnerId,
      orderId: req.params.orderId,
    });
    res.status(200).json({ success: true, data: { payout } });
  } catch (error) {
    next(error);
  }
}

export async function downloadMyPayoutsCsv(req, res, next) {
  try {
    const csv = await generatePartnerPayoutsCsv({
      partnerId: req.auth.partnerId,
      status: req.query.status || null,
      from: req.query.from || null,
      to: req.query.to || null,
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="routebite-payouts.csv"');
    res.status(200).send(csv);
  } catch (error) {
    next(error);
  }
}

export async function submitPayoutDispute(req, res, next) {
  try {
    const payout = await disputePartnerPayout({
      partnerId: req.auth.partnerId,
      partnerUserId: req.auth.userId,
      orderId: req.params.orderId,
      reason: req.body?.reason ?? req.body?.message ?? '',
    });
    res.status(200).json({ success: true, data: { payout } });
  } catch (error) {
    next(error);
  }
}
