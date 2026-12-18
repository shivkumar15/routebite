import { BANK_VERIFICATION_STATUS } from '../constants/partner.constants.js';
import { PAYOUT_SCHEDULE, PAYOUT_STATUS } from '../constants/payout.constants.js';
import { Partner } from '../models/partner.model.js';
import { PartnerPayout } from '../models/partner-payout.model.js';
import { AppError } from '../utils/app-error.js';
import { notify } from './notification.service.js';

export function computePayoutTotalPaise({
  foodReimbursementPaise = 0,
  deliveryEarningPaise = 0,
  incentivePaise = 0,
  tipPaise = 0,
  adjustmentPaise = 0,
}) {
  const total =
    Number(foodReimbursementPaise) +
    Number(deliveryEarningPaise) +
    Number(incentivePaise) +
    Number(tipPaise) +
    Number(adjustmentPaise);

  if (!Number.isSafeInteger(total) || total < 0) {
    throw new AppError('Computed payout total must be a non-negative integer.', {
      statusCode: 400,
      code: 'INVALID_PAYOUT_TOTAL',
    });
  }
  return total;
}

export async function createOrHoldOrderPayout({
  order,
  partnerId,
  status = PAYOUT_STATUS.ON_HOLD,
  deliveryEarningPaise = 0,
  incentivePaise = 0,
  tipPaise = 0,
  reason = null,
  session = null,
  now = new Date(),
}) {
  const foodReimbursementPaise = Number(
    order.priceAdjustment?.amountPaidPaise ??
      order.priceAdjustment?.actualFoodCostPaise ??
      0,
  );
  const totalPaise = computePayoutTotalPaise({
    foodReimbursementPaise,
    deliveryEarningPaise,
    incentivePaise,
    tipPaise,
    adjustmentPaise: 0,
  });

  const partnerQuery = Partner.findById(partnerId);
  const partner =
    typeof partnerQuery?.select === 'function'
      ? await partnerQuery.select('bankDetails.last4 bankDetails.ifsc').session(session)
      : await (typeof partnerQuery?.session === 'function'
          ? partnerQuery.session(session)
          : partnerQuery);

  await PartnerPayout.updateOne(
    { orderId: order._id },
    {
      $setOnInsert: {
        orderId: order._id,
        partnerId,
        status,
        foodReimbursementPaise,
        deliveryEarningPaise,
        incentivePaise,
        tipPaise,
        adjustmentPaise: 0,
        totalPaise,
        bankLast4: partner?.bankDetails?.last4 ?? null,
        bankIfsc: partner?.bankDetails?.ifsc ?? null,
        provider: 'SIMULATED',
        auditLog: [
          {
            action: `PAYOUT_CREATED_${status}`,
            actor: 'SYSTEM',
            reason,
            at: now,
          },
        ],
      },
    },
    { upsert: true, session },
  );
}

/**
 * Provider abstraction for executing partner payouts.
 * PLUG-IN POINT: Replace simulated transfer below with RazorpayX Payouts API
 * when going live with real payouts.
 */
export async function executePayoutWithProvider({ payout, partner, now = new Date() }) {
  if (
    partner?.bankDetails?.last4 === '0999' ||
    payout.adjustmentReason === 'SIMULATE_PAYOUT_FAILURE'
  ) {
    throw new Error('Simulated bank transfer rejected by destination bank.');
  }

  const shortId = payout._id.toString().slice(-8).toUpperCase();
  return {
    provider: 'SIMULATED',
    providerPayoutId: `pout_sim_${payout._id.toString()}`,
    utr: `UTR${now.getTime()}${shortId}`,
  };
}

export async function processPendingPayouts(now = new Date(), limit = 50) {
  const readyBefore = new Date(now.getTime() - PAYOUT_SCHEDULE.DELAY_MS);
  const candidates = await PartnerPayout.find({
    $or: [
      { status: PAYOUT_STATUS.PENDING, createdAt: { $lte: readyBefore } },
      {
        status: PAYOUT_STATUS.FAILED,
        retryCount: { $lt: PAYOUT_SCHEDULE.MAX_RETRIES },
        $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
      },
    ],
  })
    .sort({ createdAt: 1 })
    .limit(limit);

  let paid = 0;
  let skippedUnverified = 0;
  let failed = 0;

  for (const candidate of candidates) {
    const partner = await Partner.findById(candidate.partnerId).select('userId bankDetails');
    if (
      !partner ||
      partner.bankDetails?.verificationStatus !== BANK_VERIFICATION_STATUS.VERIFIED ||
      !partner.bankDetails?.last4
    ) {
      skippedUnverified += 1;
      await PartnerPayout.updateOne(
        { _id: candidate._id, status: PAYOUT_STATUS.PENDING },
        {
          $set: {
            failureReason: 'Partner payout bank details are not verified yet.',
          },
        },
      );
      continue;
    }

    const claimed = await PartnerPayout.findOneAndUpdate(
      {
        _id: candidate._id,
        status: { $in: [PAYOUT_STATUS.PENDING, PAYOUT_STATUS.FAILED] },
      },
      {
        $set: {
          status: PAYOUT_STATUS.PROCESSING,
          processedAt: now,
          bankLast4: partner.bankDetails.last4,
          bankIfsc: partner.bankDetails.ifsc,
        },
      },
      { returnDocument: 'after' },
    );

    if (!claimed) continue;

    try {
      const transfer = await executePayoutWithProvider({ payout: claimed, partner, now });
      const completed = await PartnerPayout.findOneAndUpdate(
        { _id: claimed._id, status: PAYOUT_STATUS.PROCESSING },
        {
          $set: {
            status: PAYOUT_STATUS.PAID,
            provider: transfer.provider,
            providerPayoutId: transfer.providerPayoutId,
            utr: transfer.utr,
            paidAt: now,
            failureReason: null,
          },
          $push: {
            auditLog: {
              action: 'PAYOUT_PAID',
              actor: 'SYSTEM',
              reason: `UTR ${transfer.utr}`,
              at: now,
            },
          },
        },
        { returnDocument: 'after' },
      );

      if (completed) {
        paid += 1;
        const totalRupees = (Number(completed.totalPaise ?? 0) / 100).toFixed(2);
        const foodRupees = (Number(completed.foodReimbursementPaise ?? 0) / 100).toFixed(2);
        const earnPaise =
          Number(completed.deliveryEarningPaise ?? 0) +
          Number(completed.incentivePaise ?? 0) +
          Number(completed.tipPaise ?? 0) +
          Number(completed.adjustmentPaise ?? 0);
        const earnRupees = (earnPaise / 100).toFixed(2);

        await notify({
          userId: partner.userId.toString(),
          type: 'PAYOUT_PAID',
          orderId: completed.orderId,
          title: 'Payout sent',
          body: `Rs ${totalRupees} sent to account ending ${completed.bankLast4}, includes Rs ${foodRupees} food money and Rs ${earnRupees} earnings.`,
          sendEmail: true,
        });
      }
    } catch (error) {
      failed += 1;
      const nextRetry = Number(claimed.retryCount ?? 0) + 1;
      const backoffMs = nextRetry * 60 * 1000;
      const exhausted = nextRetry >= PAYOUT_SCHEDULE.MAX_RETRIES;

      await PartnerPayout.updateOne(
        { _id: claimed._id, status: PAYOUT_STATUS.PROCESSING },
        {
          $set: {
            status: PAYOUT_STATUS.FAILED,
            retryCount: nextRetry,
            nextRetryAt: exhausted ? null : new Date(now.getTime() + backoffMs),
            failureReason: String(error?.message || 'Payout execution failed.').slice(0, 500),
          },
          $push: {
            auditLog: {
              action: 'PAYOUT_FAILED',
              actor: 'SYSTEM',
              reason: error?.message ?? 'Transfer failed',
              at: now,
            },
          },
        },
      );

      if (exhausted) {
        await notify({
          userId: partner.userId.toString(),
          type: 'PAYOUT_FAILED',
          orderId: claimed.orderId,
          title: 'Payout failed',
          body: 'Your payout failed, please check your bank details.',
          sendEmail: true,
        });
      }
    }
  }

  return { paid, skippedUnverified, failed };
}
