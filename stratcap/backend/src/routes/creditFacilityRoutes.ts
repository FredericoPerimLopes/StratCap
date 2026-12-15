import { Router } from 'express';
import { CreditFacilityController } from '../controllers/creditFacilityController';
import { protect, authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';

// Roles come from User.role: admin | manager | analyst | viewer.
const READ_ROLES: Role[] = ['admin', 'manager', 'analyst', 'viewer'];
const WRITE_ROLES: Role[] = ['admin', 'manager'];

const router = Router();
const creditFacilityController = new CreditFacilityController();

// Apply authentication to all routes
router.use(protect);

// Static paths come before '/:id' so they are not captured as an ID.
router.get('/',
  authorize(...READ_ROLES),
  creditFacilityController.getAllFacilities
);

router.get('/attention',
  authorize(...READ_ROLES),
  creditFacilityController.getFacilitiesRequiringAttention
);

// Credit Facility CRUD Operations
router.post('/', 
  authorize(...WRITE_ROLES), 
  creditFacilityController.createFacility
);

router.get('/fund/:fundId', 
  authorize(...READ_ROLES), 
  creditFacilityController.getFacilitiesByFund
);

router.get('/:id', 
  authorize(...READ_ROLES), 
  creditFacilityController.getFacility
);

router.put('/:id', 
  authorize(...WRITE_ROLES), 
  creditFacilityController.updateFacility
);

router.post('/:id/terminate', 
  authorize(...WRITE_ROLES), 
  creditFacilityController.terminateFacility
);

// Facility Analytics
router.get('/:id/utilization', 
  authorize(...READ_ROLES), 
  creditFacilityController.getFacilityUtilization
);

router.get('/fund/:fundId/metrics', 
  authorize(...READ_ROLES), 
  creditFacilityController.getCreditMetrics
);

// Drawdown Operations
router.post('/drawdowns', 
  authorize(...WRITE_ROLES), 
  creditFacilityController.requestDrawdown
);

router.get('/:facilityId/drawdowns', 
  authorize(...READ_ROLES), 
  creditFacilityController.getDrawdowns
);

router.post('/drawdowns/:id/approve', 
  authorize(...WRITE_ROLES), 
  creditFacilityController.approveDrawdown
);

router.post('/drawdowns/:id/fund', 
  authorize(...WRITE_ROLES), 
  creditFacilityController.fundDrawdown
);

// Paydown Operations
router.post('/paydowns', 
  authorize(...WRITE_ROLES), 
  creditFacilityController.initiatePaydown
);

router.get('/:facilityId/paydowns', 
  authorize(...READ_ROLES), 
  creditFacilityController.getPaydowns
);

router.post('/paydowns/:id/approve',
  authorize('admin', 'manager'),
  creditFacilityController.approvePaydown
);

router.post('/paydowns/:id/process', 
  authorize(...WRITE_ROLES), 
  creditFacilityController.processPaydown
);

// Borrowing Base Operations
router.post('/borrowing-base', 
  authorize(...WRITE_ROLES), 
  creditFacilityController.createBorrowingBase
);

router.post('/borrowing-base/:id/submit', 
  authorize(...WRITE_ROLES), 
  creditFacilityController.submitBorrowingBase
);

router.get('/borrowing-base/:id/summary', 
  authorize(...READ_ROLES), 
  creditFacilityController.getBorrowingBaseSummary
);

// Fee Operations
router.get('/:id/fees/calculate', 
  authorize(...READ_ROLES), 
  creditFacilityController.calculateFees
);

router.get('/:id/fees/accruals', 
  authorize(...READ_ROLES), 
  creditFacilityController.getDailyAccruals
);

router.get('/:id/fees/schedule', 
  authorize(...READ_ROLES), 
  creditFacilityController.generateFeeSchedule
);

router.get('/:id/fees/effective-rate', 
  authorize(...READ_ROLES), 
  creditFacilityController.calculateEffectiveRate
);

export default router;