import { PAYOUT_STATUS } from '../constants/payout.constants.js';
import { Order } from '../models/order.model.js';
import { PartnerPayout } from '../models/partner-payout.model.js';
import { UploadAsset } from '../models/upload-asset.model.js';
import { AppError } from '../utils/app-error.js';
import { maskAccountNumber } from '../utils/bank-crypto.js';
import { notify } from './notification.service.js';
import { createAuthenticatedAssetUrl } from './upload.service.js';

function csvEscape(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

function buildDateAndStatusFilter({ partnerId, status, from, to }) {
  const filter = {};
  if (partnerId) filter.partnerId = partnerId;
  if (status && Object.values(PAYOUT_STATUS).includes(status)) {
    filter.status = status;
  }
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = new Date(from);
    if (to) filter.createdAt.$lte = new Date(to);
  }
  return filter;
}

export function formatPayoutRow(payout, order = null, receiptUrl = null) {
  const foodReimbursementPaise = Number(payout.foodReimbursementPaise ?? 0);
  const deliveryEarningPaise = Number(payout.deliveryEarningPaise ?? 0);
  const incentivePaise = Number(payout.incentivePaise ?? 0);
  const tipPaise = Number(payout.tipPaise ?? 0);
  const adjustmentPaise = Number(payout.adjustmentPaise ?? 0);
  const totalPaise =
    foodReimbursementPaise +
    deliveryEarningPaise +
    incentivePaise +
    tipPaise +
    adjustmentPaise;

  return {
    id: payout._id.toString(),
    orderId: payout.orderId.toString(),
    partnerId: payout.partnerId.toString(),
    vendorDisplayName: order?.vendorDisplayName ?? 'RouteBite order',
    date: payout.createdAt,
    status: payout.status,
    lines: {
      foodReimbursementPaise,
      foodReimbursementLabel: 'Food you paid at the shop (returned to you)',
      deliveryEarningPaise,
      deliveryEarningLabel: 'Your delivery earning',
      incentivePaise,
      incentiveLabel: 'Incentive',
      tipPaise,
      tipLabel: 'Tip',
      adjustmentPaise,
      adjustmentReason: payout.adjustmentReason ?? null,
      adjustmentLabel: 'Adjustments',
      totalPaise,
      totalLabel: 'Total you receive',
    },
    payoutDate: payout.paidAt ?? null,
    processedAt: payout.processedAt ?? null,
    utr: payout.utr ?? null,
    maskedBankAccount: maskAccountNumber(payout.bankLast4),
    bankIfsc: payout.bankIfsc ?? null,
    failureReason: payout.failureReason ?? null,
    dispute: payout.dispute ?? { status: 'NONE' },
    receiptUrl,
  };
}

async function resolveProofUrlForOrder(order) {
  const assetId =
    order?.priceAdjustment?.paymentProofAssetId ??
    order?.priceAdjustment?.receiptAssetId;
  if (!assetId) return null;
  const asset = await UploadAsset.findById(assetId).select('+publicId');
  if (!asset) return null;
  try {
    return createAuthenticatedAssetUrl(asset);
  } catch {
    return null;
  }
}

export async function listPartnerPayouts({
  partnerId,
  page = 1,
  limit = 20,
  status = null,
  from = null,
  to = null,
}) {
  const filter = buildDateAndStatusFilter({ partnerId, status, from, to });
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const skip = (safePage - 1) * safeLimit;

  const [rows, totalCount] = await Promise.all([
    PartnerPayout.find(filter).sort({ createdAt: -1 }).skip(skip).limit(safeLimit).lean(),
    PartnerPayout.countDocuments(filter),
  ]);

  const orderIds = rows.map((r) => r.orderId);
  const orders = orderIds.length
    ? await Order.find({ _id: { $in: orderIds } })
        .select('vendorDisplayName priceAdjustment.paymentProofAssetId priceAdjustment.receiptAssetId')
        .lean()
    : [];
  const orderById = new Map(orders.map((o) => [o._id.toString(), o]));

  const payouts = await Promise.all(
    rows.map(async (row) => {
      const order = orderById.get(row.orderId.toString()) ?? null;
      const receiptUrl = await resolveProofUrlForOrder(order);
      return formatPayoutRow(row, order, receiptUrl);
    }),
  );

  return {
    payouts,
    pagination: {
      page: safePage,
      limit: safeLimit,
      totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / safeLimit)),
    },
  };
}

export async function getPartnerPayoutDetail({ partnerId, orderId }) {
  const payout = await PartnerPayout.findOne({ orderId, partnerId }).lean();
  if (!payout) {
    throw new AppError('Payout record not found.', {
      statusCode: 404,
      code: 'PAYOUT_NOT_FOUND',
    });
  }

  const order = await Order.findById(orderId)
    .select('vendorDisplayName priceAdjustment.paymentProofAssetId priceAdjustment.receiptAssetId')
    .lean();
  const receiptUrl = await resolveProofUrlForOrder(order);

  return formatPayoutRow(payout, order, receiptUrl);
}

function emptyBucket() {
  return {
    foodReimbursementPaise: 0,
    deliveryEarningPaise: 0,
    incentivePaise: 0,
    tipPaise: 0,
    adjustmentPaise: 0,
    earningsTotalPaise: 0,
    totalPaise: 0,
    count: 0,
  };
}

function addToBucket(bucket, row) {
  const food = Number(row.foodReimbursementPaise ?? 0);
  const earn = Number(row.deliveryEarningPaise ?? 0);
  const inc = Number(row.incentivePaise ?? 0);
  const tip = Number(row.tipPaise ?? 0);
  const adj = Number(row.adjustmentPaise ?? 0);
  const earningsOnly = earn + inc + tip + adj;

  bucket.foodReimbursementPaise += food;
  bucket.deliveryEarningPaise += earn;
  bucket.incentivePaise += inc;
  bucket.tipPaise += tip;
  bucket.adjustmentPaise += adj;
  bucket.earningsTotalPaise += earningsOnly;
  bucket.totalPaise += food + earningsOnly;
  bucket.count += 1;
}

export function summarizePartnerPayoutRows(rows, now = new Date()) {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfWeek = new Date(startOfToday);
  startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  const summary = {
    today: emptyBucket(),
    week: emptyBucket(),
    month: emptyBucket(),
    allTime: emptyBucket(),
    byStatus: {
      pendingPaise: 0,
      processingPaise: 0,
      paidPaise: 0,
      onHoldPaise: 0,
      failedPaise: 0,
    },
  };

  for (const row of rows) {
    const createdAt = new Date(row.createdAt ?? now);
    const total =
      Number(row.foodReimbursementPaise ?? 0) +
      Number(row.deliveryEarningPaise ?? 0) +
      Number(row.incentivePaise ?? 0) +
      Number(row.tipPaise ?? 0) +
      Number(row.adjustmentPaise ?? 0);

    addToBucket(summary.allTime, row);
    if (createdAt >= startOfMonth) addToBucket(summary.month, row);
    if (createdAt >= startOfWeek) addToBucket(summary.week, row);
    if (createdAt >= startOfToday) addToBucket(summary.today, row);

    if (row.status === PAYOUT_STATUS.PENDING) summary.byStatus.pendingPaise += total;
    else if (row.status === PAYOUT_STATUS.PROCESSING) summary.byStatus.processingPaise += total;
    else if (row.status === PAYOUT_STATUS.PAID) summary.byStatus.paidPaise += total;
    else if (row.status === PAYOUT_STATUS.ON_HOLD) summary.byStatus.onHoldPaise += total;
    else if (row.status === PAYOUT_STATUS.FAILED) summary.byStatus.failedPaise += total;
  }

  return summary;
}

export async function getPartnerPayoutSummary(partnerId, now = new Date()) {
  const rows = await PartnerPayout.find({ partnerId }).lean();
  return summarizePartnerPayoutRows(rows, now);
}

export function buildPartnerPayoutsCsv(formattedRows) {
  const header = [
    'Order ID',
    'Shop',
    'Date',
    'Status',
    'Food Paid Returned (INR)',
    'Delivery Earning (INR)',
    'Incentive (INR)',
    'Tip (INR)',
    'Adjustment (INR)',
    'Adjustment Reason',
    'Total Receive (INR)',
    'Payout Date',
    'UTR',
    'Masked Bank',
  ];

  const lines = [header.map(csvEscape).join(',')];
  for (const row of formattedRows) {
    const l = row.lines;
    lines.push(
      [
        row.orderId,
        row.vendorDisplayName,
        row.date ? new Date(row.date).toISOString() : '',
        row.status,
        (l.foodReimbursementPaise / 100).toFixed(2),
        (l.deliveryEarningPaise / 100).toFixed(2),
        (l.incentivePaise / 100).toFixed(2),
        (l.tipPaise / 100).toFixed(2),
        (l.adjustmentPaise / 100).toFixed(2),
        l.adjustmentReason ?? '',
        (l.totalPaise / 100).toFixed(2),
        row.payoutDate ? new Date(row.payoutDate).toISOString() : '',
        row.utr ?? '',
        row.maskedBankAccount ?? '',
      ]
        .map(csvEscape)
        .join(','),
    );
  }

  return lines.join('\n');
}

export async function generatePartnerPayoutsCsv({ partnerId, status = null, from = null, to = null }) {
  const { payouts } = await listPartnerPayouts({
    partnerId,
    page: 1,
    limit: 500,
    status,
    from,
    to,
  });
  return buildPartnerPayoutsCsv(payouts);
}

export async function disputePartnerPayout(
  { partnerId, partnerUserId, orderId, reason },
  now = new Date(),
) {
  const cleanReason = String(reason ?? '').trim().slice(0, 500);
  if (!cleanReason) {
    throw new AppError('Please describe what looks wrong with this payout.', {
      statusCode: 400,
      code: 'DISPUTE_REASON_REQUIRED',
    });
  }

  const updated = await PartnerPayout.findOneAndUpdate(
    { orderId, partnerId },
    {
      $set: {
        dispute: {
          disputedAt: now,
          reason: cleanReason,
          status: 'OPEN',
        },
      },
      $push: {
        auditLog: {
          action: 'PARTNER_PAYOUT_DISPUTED',
          actor: `PARTNER:${partnerId}`,
          reason: cleanReason,
          at: now,
        },
      },
    },
    { returnDocument: 'after' },
  );

  if (!updated) {
    throw new AppError('Payout record not found.', {
      statusCode: 404,
      code: 'PAYOUT_NOT_FOUND',
    });
  }

  await notify({
    userId: partnerUserId,
    type: 'PAYOUT_DISPUTE_SUBMITTED',
    orderId,
    title: 'Payout dispute submitted',
    body: 'Your payout question was sent to operations for review.',
    sendEmail: false,
  });

  return updated;
}
