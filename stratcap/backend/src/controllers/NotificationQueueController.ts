import { NextFunction, Request, Response } from 'express';
import { AppError } from '../middleware/errorHandler';
import { NotificationQueueStatus } from '../models/NotificationQueue';
import { cancelItem, listQueue, queueStats, retryItem, serializeQueueItem } from '../services/notifications/outbox';
import { pageInfo, sendOk } from '../utils/respond';

const userId = (req: Request): number => Number((req as any).user?.id);

class NotificationQueueController {
  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await listQueue({
        status: req.query.status as NotificationQueueStatus | undefined,
        entityType: req.query.entityType as string | undefined,
        entityId: req.query.entityId !== undefined ? Number(req.query.entityId) : undefined,
        page: req.query.page !== undefined ? Number(req.query.page) : 1,
        pageSize: req.query.pageSize !== undefined ? Number(req.query.pageSize) : 25,
      });
      sendOk(res, result.items, {
        pagination: pageInfo(result.pagination.page, result.pagination.pageSize, result.pagination.total),
      });
    } catch (error) {
      next(error);
    }
  };

  stats = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      sendOk(res, await queueStats());
    } catch (error) {
      next(error);
    }
  };

  retry = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const row = await retryItem(Number(req.params.id), userId(req));
      if (!row) {
        throw new AppError('Only failed or dead-lettered notifications can be retried', 409);
      }
      sendOk(res, serializeQueueItem(row), { message: 'Notification re-queued' });
    } catch (error) {
      next(error);
    }
  };

  cancel = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const row = await cancelItem(Number(req.params.id), userId(req));
      if (!row) {
        throw new AppError('Only pending or retrying notifications can be cancelled', 409);
      }
      sendOk(res, serializeQueueItem(row), { message: 'Notification cancelled' });
    } catch (error) {
      next(error);
    }
  };
}

export default new NotificationQueueController();
