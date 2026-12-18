import mongoose from 'mongoose';
import { connectDatabase } from '../src/config/db.js';
import { ORDER_STATUS } from '../src/constants/order.constants.js';
import { PAYOUT_STATUS } from '../src/constants/payout.constants.js';
import { Order } from '../src/models/order.model.js';
import { Partner } from '../src/models/partner.model.js';
import { PartnerEarning } from '../src/models/partner-earning.model.js';
import { PartnerPayout } from '../src/models/partner-payout.model.js';
import { computePayoutTotalPaise } from '../src/services/payout.service.js';

/**
 * Re-runnable migration script to backfill PartnerPayout records
 * for existing COMPLETED orders that have a PartnerEarning record.
 */
export async function backfillCompletedOrderPayouts() {
  const completedOrders = await Order.find({
    status: ORDER_STATUS.COMPLETED,
    assignedPartnerId: { $ne: null },
  }).lean();

  let backfilled = 0;
  for (const order of completedOrders) {
    const [earning, partner] = await Promise.all([
      PartnerEarning.findOne({ orderId: order._id }).lean(),
      Partner.findById(order.assignedPartnerId).select('bankDetails.last4 bankDetails.ifsc').lean(),
    ]);

    const foodReimbursementPaise = Number(
      order.priceAdjustment?.amountPaidPaise ??
        order.priceAdjustment?.actualFoodCostPaise ??
        order.pricing?.estimatedFoodCostPaise ??
        0,
    );
    const deliveryEarningPaise = Number(
      earning?.baseEarningPaise ?? order.pricing?.partnerBaseEarningPaise ?? 0,
    );
    const incentivePaise = Number(earning?.incentivePaise ?? 0);
    const tipPaise = Number(earning?.tipPaise ?? 0);
    const totalPaise = computePayoutTotalPaise({
      foodReimbursementPaise,
      deliveryEarningPaise,
      incentivePaise,
      tipPaise,
      adjustmentPaise: 0,
    });

    const res = await PartnerPayout.updateOne(
      { orderId: order._id },
      {
        $setOnInsert: {
          orderId: order._id,
          partnerId: order.assignedPartnerId,
          status: PAYOUT_STATUS.PENDING,
          foodReimbursementPaise,
          deliveryEarningPaise,
          incentivePaise,
          tipPaise,
          adjustmentPaise: 0,
          totalPaise,
          bankLast4: partner?.bankDetails?.last4 ?? null,
          bankIfsc: partner?.bankDetails?.ifsc ?? null,
          provider: 'SIMULATED',
        },
      },
      { upsert: true },
    );

    if (res.upsertedCount > 0) backfilled += 1;
  }

  return { scanned: completedOrders.length, backfilled };
}

if (process.argv[1] && process.argv[1].endsWith('migrate-backfill-payouts.js')) {
  connectDatabase()
    .then(() => backfillCompletedOrderPayouts())
    .then((res) => {
      console.log('Payout backfill complete:', res);
      return mongoose.connection.close();
    })
    .catch((err) => {
      console.error('Payout backfill failed:', err);
      process.exit(1);
    });
}
