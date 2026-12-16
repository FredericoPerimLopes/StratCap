import { Router } from 'express';
import AuditController from '../controllers/AuditController';
import { authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';
import { checkRequest, field } from '../middleware/requestRules';

// Mounted at /api/audit behind `protect`. User.role has no separate compliance role; admin only.
const AUDIT_ROLES: Role[] = ['admin'];

const filterValidation = {
  startDate: field().skip().iso8601(),
  endDate: field().skip().iso8601(),
  userId: field().skip().int({ min: 1 }),
  action: field().skip().oneOf(['create', 'update', 'delete', 'approve', 'reject', 'view', 'export', 'login', 'logout', 'access_denied']),
  entityType: field().skip().string().length({ max: 100 }),
  entityId: field().skip().int({ min: 1 }),
  fundId: field().skip().int({ min: 1 }),
};

const router = Router();

router.get(
  '/logs',
  authorize(...AUDIT_ROLES),
  checkRequest(
    { query: { ...filterValidation, page: field().skip().int({ min: 1 }), limit: field().skip().int({ min: 1, max: 200 }) } },
    'details'
  ),
  AuditController.listLogs,
);
router.get('/verify', authorize(...AUDIT_ROLES), AuditController.verify);
router.get(
  '/export',
  authorize(...AUDIT_ROLES),
  checkRequest({ query: { ...filterValidation, format: field().skip().oneOf(['csv', 'jsonl']) } }, 'details'),
  AuditController.export,
);

export default router;
