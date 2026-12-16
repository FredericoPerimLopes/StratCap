import { Router } from 'express';
import GovernanceController from '../controllers/GovernanceController';
import { authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';
import { APPROVAL_REQUEST_STATUSES } from '../models/ApprovalRequest';
import { APPROVER_ROLE_CHOICES } from '../services/governance';
import { checkRequest, field } from '../middleware/requestRules';

// Mounted at /api/governance behind `protect`. Approver-capable roles: admin, manager, analyst.
const APPROVAL_ROLES: Role[] = ['admin', 'manager', 'analyst'];

const idParam = { id: field().int({ min: 1 }).message('Valid approval request id is required') };
const decision = checkRequest({ params: idParam, body: { comment: field().skip('null').string().length({ max: 1000 }) } }, 'details');

const router = Router();

router.get('/approvals/inbox', authorize(...APPROVAL_ROLES), GovernanceController.inbox);
router.get(
  '/approvals/mine',
  authorize(...APPROVAL_ROLES),
  checkRequest(
    {
      query: {
        status: field().skip().oneOf([...APPROVAL_REQUEST_STATUSES]),
        page: field().skip().int({ min: 1 }),
        limit: field().skip().int({ min: 1, max: 100 }),
      },
    },
    'details'
  ),
  GovernanceController.mine,
);
router.get('/approvals/:id', authorize(...APPROVAL_ROLES), checkRequest({ params: idParam }, 'details'), GovernanceController.detail);
router.post('/approvals/:id/approve', authorize(...APPROVAL_ROLES), decision, GovernanceController.approve);
router.post('/approvals/:id/reject', authorize(...APPROVAL_ROLES), decision, GovernanceController.reject);
router.post('/approvals/:id/cancel', authorize(...APPROVAL_ROLES), decision, GovernanceController.cancel);

router.get('/policies', authorize('admin'), GovernanceController.listPolicies);
router.put(
  '/policies/:actionType',
  authorize('admin'),
  checkRequest(
    {
      params: { actionType: field().matches(/^[a-z_]{3,64}$/) },
      body: {
        enabled: field().skip().boolean(),
        thresholdAmount: field()
          .skip('null')
          .satisfies((v) => v === '' || /^\d{1,18}(\.\d{1,2})?$/.test(String(v)))
          .message('thresholdAmount must be a non-negative amount with up to 2 decimals'),
        approverRoles: field().skip().array({ min: 1 }),
        'approverRoles.*': field().oneOf([...APPROVER_ROLE_CHOICES]),
        requiredApprovals: field().skip().int({ min: 1, max: 5 }),
        expiryHours: field().skip().int({ min: 1, max: 720 }),
        description: field().skip().string().length({ max: 255 }),
      },
    },
    'details'
  ),
  GovernanceController.updatePolicy,
);

export default router;
