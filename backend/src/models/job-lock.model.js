import mongoose from 'mongoose';

const jobLockSchema = new mongoose.Schema(
  {
    jobName: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    lockedBy: {
      type: String,
      required: true,
    },
    leasedUntil: {
      type: Date,
      required: true,
    },
    updatedAt: {
      type: Date,
      default: () => new Date(),
    },
  },
  { versionKey: false },
);

export const JobLock = mongoose.model('JobLock', jobLockSchema);
