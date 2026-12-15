import { Router } from 'express';
import realEstateController from '../controllers/RealEstateController';
import { authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';

// Mounted at /api/real-estate behind `protect` in app.ts.
// Roles come from User.role: admin | manager | analyst | viewer.
const READ_ROLES: Role[] = ['admin', 'manager', 'analyst', 'viewer'];
const WRITE_ROLES: Role[] = ['admin', 'manager'];

const router = Router();

router.get('/properties', authorize(...READ_ROLES), realEstateController.listProperties);
router.post('/properties', authorize(...WRITE_ROLES), realEstateController.createProperty);
router.get('/properties/:id', authorize(...READ_ROLES), realEstateController.getProperty);
router.patch('/properties/:id', authorize(...WRITE_ROLES), realEstateController.updateProperty);
router.delete('/properties/:id', authorize(...WRITE_ROLES), realEstateController.deleteProperty);

router.get('/properties/:id/debt', authorize(...READ_ROLES), realEstateController.listDebt);
router.post('/properties/:id/debt', authorize(...WRITE_ROLES), realEstateController.createDebt);
router.post('/debt/:debtId/draw', authorize(...WRITE_ROLES), realEstateController.drawDebt);

router.get('/funds/:fundId/summary', authorize(...READ_ROLES), realEstateController.getFundSummary);
router.post('/funds/:fundId/distributions', authorize(...WRITE_ROLES), realEstateController.createDistribution);

// Calculators are read-only (nothing is persisted), but fee and promote figures are manager tools.
router.post('/fees/calculate', authorize(...WRITE_ROLES), realEstateController.calculateFee);
router.post('/promote-waterfall/calculate', authorize(...WRITE_ROLES), realEstateController.calculatePromoteWaterfall);

export default router;
