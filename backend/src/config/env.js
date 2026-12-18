import 'dotenv/config';

const required = ['MONGODB_URI', 'JWT_SECRET'];

for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}

if (process.env.NODE_ENV === 'production' && !process.env.PAYOUT_ENCRYPTION_KEY) {
  throw new Error('Missing required environment variable: PAYOUT_ENCRYPTION_KEY');
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  allowDevFallbacks: process.env.ALLOW_DEV_FALLBACKS === 'true',
  port: Number(process.env.PORT ?? 5000),
  mongoUri: process.env.MONGODB_URI,
  jwtSecret: process.env.JWT_SECRET,
  clientOrigin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME ?? '',
    apiKey: process.env.CLOUDINARY_API_KEY ?? '',
    apiSecret: process.env.CLOUDINARY_API_SECRET ?? '',
  },
  gmail: {
    clientId: process.env.GOOGLE_GMAIL_CLIENT_ID ?? '',
    clientSecret: process.env.GOOGLE_GMAIL_CLIENT_SECRET ?? '',
    refreshToken: process.env.GOOGLE_GMAIL_REFRESH_TOKEN ?? '',
    senderEmail: process.env.GOOGLE_GMAIL_USER ?? '',
    fromName: process.env.GOOGLE_GMAIL_FROM_NAME ?? 'RouteBite',
  },
  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID ?? '',
    keySecret: process.env.RAZORPAY_KEY_SECRET ?? '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET ?? '',
  },
  googleMaps: {
    apiKey: process.env.GOOGLE_MAPS_API_KEY ?? '',
  },
  features: {
    enableRiderTipRefundChoice: process.env.ENABLE_RIDER_TIP_REFUND_CHOICE === 'true',
  },
  payoutEncryptionKey: process.env.PAYOUT_ENCRYPTION_KEY ?? '',
};
