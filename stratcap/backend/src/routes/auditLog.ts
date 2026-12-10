import { NextFunction, Response, Router } from 'express';
import Joi from 'joi';
import { AuthRequest } from '../middleware/auth';
import { hasRole, requireRole } from '../middleware/access';
import { AppError } from '../middleware/errorHandler';
import audit from '../services/AuditLogService';

// Reading the audit trail. Mounted at /api/audit-log behind sign-in.
const router = Router();

const search = Joi.object({
  userId: Joi.number().integer().positive(),
  entityType: Joi.string().max(100),
  entityId: Joi.number().integer().positive(),
  action: Joi.string().max(60),
  from: Joi.date().iso(),
  to: Joi.date().iso(),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(25),
});

// What was done to accounts and settings is for managers and administrators, like the full log.
const RESTRICTED = ['user', 'account', 'system_setting'];

router.get('/', requireRole('manager'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { error, value } = search.validate(req.query, { abortEarly: false });
    if (error) {
      throw new AppError(error.details.map((detail) => detail.message).join(', '), 400);
    }
    const [{ rows, pagination }, entityTypes] = await Promise.all([audit.search(value), audit.entityTypes()]);
    res.json({ success: true, data: rows, pagination, entityTypes });
  } catch (error) {
    next(error);
  }
});

// The history of one record, for the panel on that record's page: open to whoever can read the record.
router.get('/history/:entityType/:entityId(\\d+)', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { entityType, entityId } = req.params;
    if (RESTRICTED.includes(entityType) && !hasRole(req.user?.role, 'manager')) {
      throw new AppError('Only a manager or a more senior role can do this', 403);
    }
    res.json({ success: true, data: await audit.history(entityType, Number(entityId)) });
  } catch (error) {
    next(error);
  }
});

export default router;
