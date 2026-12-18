import mongoose from 'mongoose';
import { connectDatabase } from '../src/config/db.js';
import { Partner } from '../src/models/partner.model.js';
import { encryptAccountNumber } from '../src/utils/bank-crypto.js';

/**
 * Re-runnable migration script:
 * Finds any Partner with a plain-text bankDetails.accountNumberPlain,
 * encrypts it into bankDetails.accountNumberEncrypted using AES-256-GCM,
 * sets last4, and unsets accountNumberPlain.
 */
export async function migratePlainBankAccounts() {
  const partners = await Partner.find({
    'bankDetails.accountNumberPlain': { $type: 'string', $ne: '' },
  }).select('+bankDetails.accountNumberPlain +bankDetails.accountNumberEncrypted');

  let migrated = 0;
  for (const partner of partners) {
    const plain = String(partner.bankDetails?.accountNumberPlain ?? '').trim();
    if (!/^\d{9,18}$/.test(plain)) continue;

    const encrypted =
      partner.bankDetails?.accountNumberEncrypted || encryptAccountNumber(plain);
    const last4 = plain.slice(-4);

    await Partner.updateOne(
      { _id: partner._id },
      {
        $set: {
          'bankDetails.accountNumberEncrypted': encrypted,
          'bankDetails.last4': partner.bankDetails?.last4 || last4,
        },
        $unset: {
          'bankDetails.accountNumberPlain': '',
        },
      },
    );
    migrated += 1;
  }

  return { scanned: partners.length, migrated };
}

if (process.argv[1] && process.argv[1].endsWith('migrate-bank-details-encryption.js')) {
  connectDatabase()
    .then(() => migratePlainBankAccounts())
    .then((result) => {
      console.log('Bank details encryption migration complete:', result);
      return mongoose.connection.close();
    })
    .catch((error) => {
      console.error('Migration failed:', error);
      process.exit(1);
    });
}
