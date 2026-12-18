import { Router } from 'express';
import { param } from 'express-validator';
import { list, markRead } from '../controllers/notification.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validateRequest } from '../middleware/validate.middleware.js';

const router = Router();

router.use(requireAuth);

router.get('/', list);
router.patch(
  '/:id/read',
  [param('id').isMongoId().withMessage('Invalid notification id.')],
  validateRequest,
  markRead,
);

export default router;
