import express from 'express';
import { authorize, protect } from '../middleware/auth';
import { checkRequest, field } from '../middleware/requestRules';
import { NOTIFICATION_QUEUE_STATUSES } from '../models/NotificationQueue';
import notificationQueueController from '../controllers/NotificationQueueController';

const router = express.Router();

router.use(protect);

const listValidation = checkRequest({
  query: {
    status: field().skip().oneOf([...NOTIFICATION_QUEUE_STATUSES]).message('Invalid status'),
    entityType: field().skip().string().length({ min: 1, max: 64 }).matches(/^[a-z0-9_]+$/),
    entityId: field().skip().int({ min: 1 }),
    page: field().skip().int({ min: 1, max: 100000 }),
    pageSize: field().skip().int({ min: 1, max: 200 }),
  },
});

const idValidation = checkRequest({ params: { id: field().int({ min: 1 }).message('Valid notification id is required') } });

/**
 * @route   GET /api/notifications/queue
 * @desc    Outbox rows (email) with delivery state; filter by status / entity, paginated
 * @access  admin, manager
 */
router.get('/queue', authorize('admin', 'manager'), listValidation, notificationQueueController.list);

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
router.post('/queue/:id/retry', authorize('admin'), idValidation, notificationQueueController.retry);

/**
 * @route   POST /api/notifications/queue/:id/cancel
 * @desc    Cancel a pending or retrying notification
 * @access  admin
 */
router.post('/queue/:id/cancel', authorize('admin'), idValidation, notificationQueueController.cancel);

export default router;
