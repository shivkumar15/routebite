import crypto from 'node:crypto';
import { JobLock } from '../models/job-lock.model.js';

const INSTANCE_ID = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;

export async function runWithJobLock(jobName, leaseMs, fn) {
  const now = new Date();
  const leasedUntil = new Date(now.getTime() + leaseMs);

  let acquired = null;
  try {
    acquired = await JobLock.findOneAndUpdate(
      {
        jobName,
        $or: [{ leasedUntil: { $lte: now } }, { lockedBy: INSTANCE_ID }],
      },
      {
        $set: {
          lockedBy: INSTANCE_ID,
          leasedUntil,
          updatedAt: now,
        },
        $setOnInsert: { jobName },
      },
      { upsert: true, returnDocument: 'after' },
    );
  } catch (error) {
    if (error?.code === 11000) {
      return { acquired: false, result: null };
    }
    throw error;
  }

  if (!acquired || acquired.lockedBy !== INSTANCE_ID) {
    return { acquired: false, result: null };
  }

  try {
    const result = await fn();
    return { acquired: true, result };
  } finally {
    await JobLock.updateOne(
      { jobName, lockedBy: INSTANCE_ID },
      { $set: { leasedUntil: new Date(), updatedAt: new Date() } },
    ).catch(() => {});
  }
}
