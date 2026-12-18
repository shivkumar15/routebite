import http from 'node:http';
import mongoose from 'mongoose';
import app from './src/app.js';
import { connectDatabase } from './src/config/db.js';
import { env } from './src/config/env.js';
import {
  DELIVERY_OPERATION_LIMITS,
  TOPUP_REMINDER_SCAN_INTERVAL_MS,
} from './src/constants/delivery.constants.js';
import { OFFER_LIMITS } from './src/constants/offer.constants.js';
import { PAYOUT_SCHEDULE } from './src/constants/payout.constants.js';
import { expireDuePriceConfirmations } from './src/services/delivery.service.js';
import { expireDueDifferenceRefundChoices } from './src/services/difference-refund.service.js';
import { runWithJobLock } from './src/services/job-lock.service.js';
import { resumeDueMatchingAttempts } from './src/services/matching-orchestration.service.js';
import { runOfferMaintenance } from './src/services/offer-maintenance.service.js';
import { processPendingPayouts } from './src/services/payout.service.js';
import { expireDueRematchDecisions } from './src/services/recovery.service.js';
import { syncPendingRefunds } from './src/services/refund.service.js';
import {
  expireDueTopupWindows,
  sendDueTopupReminders,
} from './src/services/topup-window.service.js';
import { createSocketServer } from './src/socket/index.js';

const httpServer = http.createServer(app);
createSocketServer(httpServer);
let matchingTimer = null;
let offerTimer = null;
let priceConfirmationTimer = null;
let differenceRefundTimer = null;
let topupWindowTimer = null;
let payoutTimer = null;

async function runMatchingResumeJob() {
  try {
    await runWithJobLock('matching-resume', 55 * 1000, () =>
      resumeDueMatchingAttempts(),
    );
  } catch (error) {
    console.error('Matching resume job failed', error.message);
  }
}

async function runOfferMaintenanceJob() {
  try {
    await runWithJobLock('offer-maintenance', 25 * 1000, () =>
      runOfferMaintenance(),
    );
  } catch (error) {
    console.error('Offer maintenance job failed', error.message);
  }
}

async function runPriceConfirmationJob() {
  try {
    await runWithJobLock('price-rematch-expiry', 25 * 1000, async () => {
      await expireDuePriceConfirmations();
      await expireDueRematchDecisions();
      await syncPendingRefunds();
    });
  } catch (error) {
    console.error('Price confirmation maintenance failed', error.message);
  }
}

async function runDifferenceRefundChoiceJob() {
  try {
    await runWithJobLock('difference-refund-choice-expiry', 4 * 60 * 1000, () =>
      expireDueDifferenceRefundChoices(),
    );
  } catch (error) {
    console.error('Difference refund choice expiry job failed', error.message);
  }
}

async function runTopupWindowJob() {
  try {
    await runWithJobLock('topup-window-maintenance', 25 * 1000, async () => {
      await sendDueTopupReminders();
      await expireDueTopupWindows();
    });
  } catch (error) {
    console.error('Top-up window maintenance failed', error.message);
  }
}

async function runPayoutJob() {
  try {
    await runWithJobLock('partner-payouts', 55 * 1000, () =>
      processPendingPayouts(),
    );
  } catch (error) {
    console.error('Partner payout job failed', error.message);
  }
}

async function start() {
  try {
    await connectDatabase();
    await runMatchingResumeJob();
    await runOfferMaintenanceJob();
    await runPriceConfirmationJob();
    await runDifferenceRefundChoiceJob();
    await runTopupWindowJob();
    await runPayoutJob();

    matchingTimer = setInterval(runMatchingResumeJob, 60 * 1000);
    matchingTimer.unref?.();

    offerTimer = setInterval(
      runOfferMaintenanceJob,
      OFFER_LIMITS.EXPIRY_SCAN_INTERVAL_MS,
    );
    offerTimer.unref?.();

    priceConfirmationTimer = setInterval(
      runPriceConfirmationJob,
      DELIVERY_OPERATION_LIMITS.PRICE_CONFIRMATION_SCAN_INTERVAL_MS,
    );
    priceConfirmationTimer.unref?.();

    differenceRefundTimer = setInterval(
      runDifferenceRefundChoiceJob,
      DELIVERY_OPERATION_LIMITS.DIFFERENCE_REFUND_CHOICE_SCAN_INTERVAL_MS,
    );
    differenceRefundTimer.unref?.();

    topupWindowTimer = setInterval(
      runTopupWindowJob,
      TOPUP_REMINDER_SCAN_INTERVAL_MS,
    );
    topupWindowTimer.unref?.();

    payoutTimer = setInterval(
      runPayoutJob,
      PAYOUT_SCHEDULE.SCAN_INTERVAL_MS,
    );
    payoutTimer.unref?.();

    httpServer.listen(env.port, () => {
      console.log(`RouteBite API listening on port ${env.port}`);
    });
  } catch (error) {
    console.error('Failed to start RouteBite API', error);
    process.exit(1);
  }
}

async function shutdown(signal) {
  console.log(`${signal} received. Shutting down...`);
  if (matchingTimer) clearInterval(matchingTimer);
  if (offerTimer) clearInterval(offerTimer);
  if (priceConfirmationTimer) clearInterval(priceConfirmationTimer);
  if (differenceRefundTimer) clearInterval(differenceRefundTimer);
  if (topupWindowTimer) clearInterval(topupWindowTimer);
  if (payoutTimer) clearInterval(payoutTimer);

  httpServer.close(async () => {
    await mongoose.connection.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

start();