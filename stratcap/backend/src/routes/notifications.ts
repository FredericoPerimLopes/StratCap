import express from 'express';
import { param, query } from 'express-validator';
import { authorize, protect } from '../middleware/auth';
import { handleExpressValidator } from '../middleware/validation';
import { NOTIFICATION_QUEUE_STATUSES } from '../models/NotificationQueue';
import notificationQueueController from '../controllers/NotificationQueueController';

const router = express.Router();

router.use(protect);

const listValidation = [
  query('status').optional().isIn([...NOTIFICATION_QUEUE_STATUSES]).withMessage('Invalid status'),
  query('entityType').optional().isString().isLength({ min: 1, max: 64 }).matches(/^[a-z0-9_]+$/),
  query('entityId').optional().isInt({ min: 1 }),
  query('page').optional().isInt({ min: 1, max: 100000 }),
  query('pageSize').optional().isInt({ min: 1, max: 200 }),
];

const idValidation = [param('id').isInt({ min: 1 }).withMessage('Valid notification id is required')];

/**
 * @route   GET /api/notifications/queue
 * @desc    Outbox rows (email) with delivery state; filter by status / entity, paginated
 * @access  admin, manager
 */
router.get('/queue', authorize('admin', 'manager'), listValidation, handleExpressValidator, notificationQueueController.list);

/**
 * @route   GET /api/notifications/queue/stats
 * @desc    Counts by status, retrying, awaiting delivery, oldest undelivered age
 * @access  admin, manager
 */
router.get('/queue/stats', authorize('admin', 'manager'), notificationQueueController.stats);

/**
 * @route   POST /api/notifications/queue/:id/retry
 * @desc    Re-queue a failed or dead-lettered notification with a fresh attempt budget
 * @access  admin
 */
router.post('/queue/:id/retry', authorize('admin'), idValidation, handleExpressValidator, notificationQueueController.retry);

/**
 * @route   POST /api/notifications/queue/:id/cancel
 * @desc    Cancel a pending or retrying notification
 * @access  admin
 */
router.post('/queue/:id/cancel', authorize('admin'), idValidation, handleExpressValidator, notificationQueueController.cancel);

export default router;
