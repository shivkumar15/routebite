import { Router } from 'express';
import mongoose from 'mongoose';

const router = Router();

// Lightweight liveness probe — no DB check, just confirms the process is up.
router.get('/ping', (req, res) => {
  res.status(200).json({ status: 'ok', message: 'pong' });
});

// Full readiness probe — confirms DB connectivity too.
router.get('/', (req, res) => {
  const mongoReady = mongoose.connection.readyState === 1;

  res.status(mongoReady ? 200 : 503).json({
    status: mongoReady ? 'ok' : 'degraded',
    service: 'routebite-api',
    database: mongoReady ? 'connected' : 'disconnected',
    timestamp: new Date().toISOString(),
  });
});

export default router;
