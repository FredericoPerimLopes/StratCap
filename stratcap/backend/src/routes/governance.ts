import { NextFunction, Request, Response, Router } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import GovernanceController from '../controllers/GovernanceController';
import { authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';
import { APPROVAL_REQUEST_STATUSES } from '../models/ApprovalRequest';
import { APPROVER_ROLE_CHOICES } from '../services/governance';
import { sendError } from '../utils/respond';

// Mounted at /api/governance behind `protect`. Approver-capable roles: admin, manager, analyst.
const APPROVAL_ROLES: Role[] = ['admin', 'manager', 'analyst'];

const rejectInvalid = (req: Request, res: Response, next: NextFunction): void => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    sendError(res, 400, 'Validation failed', errors.array());
    return;
  }
  next();
};

const idParam = param('id').isInt({ min: 1 }).withMessage('Valid approval request id is required');
const commentBody = body('comment').optional({ values: 'null' }).isString().isLength({ max: 1000 });

const router = Router();

router.get('/approvals/inbox', authorize(...APPROVAL_ROLES), GovernanceController.inbox);
router.get(
  '/approvals/mine',
  authorize(...APPROVAL_ROLES),
  [
    query('status').optional().isIn([...APPROVAL_REQUEST_STATUSES]),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  rejectInvalid,
  GovernanceController.mine,
);
router.get('/approvals/:id', authorize(...APPROVAL_ROLES), [idParam], rejectInvalid, GovernanceController.detail);
router.post('/approvals/:id/approve', authorize(...APPROVAL_ROLES), [idParam, commentBody], rejectInvalid, GovernanceController.approve);
router.post('/approvals/:id/reject', authorize(...APPROVAL_ROLES), [idParam, commentBody], rejectInvalid, GovernanceController.reject);
router.post('/approvals/:id/cancel', authorize(...APPROVAL_ROLES), [idParam, commentBody], rejectInvalid, GovernanceController.cancel);

router.get('/policies', authorize('admin'), GovernanceController.listPolicies);
router.put(
  '/policies/:actionType',
  authorize('admin'),
  [
    param('actionType').matches(/^[a-z_]{3,64}$/),
    body('enabled').optional().isBoolean(),
    body('thresholdAmount')
      .optional({ values: 'null' })
      .custom((v) => v === '' || /^\d{1,18}(\.\d{1,2})?$/.test(String(v)))
      .withMessage('thresholdAmount must be a non-negative amount with up to 2 decimals'),
    body('approverRoles').optional().isArray({ min: 1 }),
    body('approverRoles.*').isIn([...APPROVER_ROLE_CHOICES]),
    body('requiredApprovals').optional().isInt({ min: 1, max: 5 }),
    body('expiryHours').optional().isInt({ min: 1, max: 720 }),
    body('description').optional().isString().isLength({ max: 255 }),
  ],
  rejectInvalid,
  GovernanceController.updatePolicy,
);

export default router;
