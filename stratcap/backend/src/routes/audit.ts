import { NextFunction, Request, Response, Router } from 'express';
import { query, validationResult } from 'express-validator';
import AuditController from '../controllers/AuditController';
import { authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';
import { sendError } from '../utils/respond';

// Mounted at /api/audit behind `protect`. User.role has no separate compliance role; admin only.
const AUDIT_ROLES: Role[] = ['admin'];

const rejectInvalid = (req: Request, res: Response, next: NextFunction): void => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    sendError(res, 400, 'Validation failed', errors.array());
    return;
  }
  next();
};

const filterValidation = [
  query('startDate').optional().isISO8601(),
  query('endDate').optional().isISO8601(),
  query('userId').optional().isInt({ min: 1 }),
  query('action').optional().isIn(['create', 'update', 'delete', 'approve', 'reject', 'view', 'export', 'login', 'logout', 'access_denied']),
  query('entityType').optional().isString().isLength({ max: 100 }),
  query('entityId').optional().isInt({ min: 1 }),
  query('fundId').optional().isInt({ min: 1 }),
];

const router = Router();

router.get(
  '/logs',
  authorize(...AUDIT_ROLES),
  [...filterValidation, query('page').optional().isInt({ min: 1 }), query('limit').optional().isInt({ min: 1, max: 200 })],
  rejectInvalid,
  AuditController.listLogs,
);
router.get('/verify', authorize(...AUDIT_ROLES), AuditController.verify);
router.get(
  '/export',
  authorize(...AUDIT_ROLES),
  [...filterValidation, query('format').optional().isIn(['csv', 'jsonl'])],
  rejectInvalid,
  AuditController.export,
);

export default router;
