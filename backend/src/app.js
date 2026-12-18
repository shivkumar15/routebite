import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import adminRoutes from './routes/admin.routes.js';
import authRoutes from './routes/auth.routes.js';
import healthRoutes from './routes/health.routes.js';
import notificationRoutes from './routes/notification.routes.js';
import orderRoutes from './routes/order.routes.js';
import partnerRoutes from './routes/partner.routes.js';
import uploadRoutes from './routes/upload.routes.js';
import walletRoutes from './routes/wallet.routes.js';
import webhookRoutes from './routes/webhook.routes.js';
import { env } from './config/env.js';
import { errorHandler, notFound } from './middleware/error.middleware.js';
import { securityHeaders } from './middleware/security.middleware.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDistDir = path.resolve(__dirname, '../../frontend/dist');
const frontendIndexPath = path.join(frontendDistDir, 'index.html');

const app = express();
const allowedOrigins = env.clientOrigin
  .split(',')
  .map((origin) => origin.trim().replace(/\/+$/, ''))
  .filter(Boolean);
const serveFrontendDist =
  env.nodeEnv === 'production' && fs.existsSync(frontendIndexPath);

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(securityHeaders);

if (serveFrontendDist) {
  app.use(express.static(frontendDistDir));
}

app.use(
  cors({
    origin(origin, callback) {
      const normalizedOrigin = origin?.replace(/\/+$/, '');
      if (!normalizedOrigin || allowedOrigins.includes(normalizedOrigin)) {
        return callback(null, true);
      }
      return callback(new Error(`Origin ${origin} is not allowed by CORS`));
    },
    credentials: true,
  }),
);

// Razorpay signs the exact raw bytes. This route must run before express.json().
app.use(
  '/api/v1/webhooks',
  express.raw({ type: 'application/json', limit: '512kb' }),
  webhookRoutes,
);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.use('/api/v1/health', healthRoutes);
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/notifications', notificationRoutes);
app.use('/api/v1/uploads', uploadRoutes);
app.use('/api/v1/partner', partnerRoutes);
app.use('/api/v1/orders', orderRoutes);
app.use('/api/v1/wallet', walletRoutes);
app.use('/api/v1/admin', adminRoutes);

if (serveFrontendDist) {
  app.get(/^\/(?!api(?:\/|$)|socket\.io(?:\/|$)).*/, (_req, res) => {
    res.sendFile(frontendIndexPath);
  });
}

app.use(notFound);
app.use(errorHandler);

export default app;
