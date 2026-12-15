import { Router } from 'express';
import investmentController from '../controllers/InvestmentController';
import { protect, authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';

// Roles come from User.role: admin | manager | analyst | viewer.
const READ_ROLES: Role[] = ['admin', 'manager', 'analyst', 'viewer'];
const WRITE_ROLES: Role[] = ['admin', 'manager'];

const router = Router();

router.use(protect);

router.get('/', authorize(...READ_ROLES), investmentController.getInvestments);
router.post('/', authorize(...WRITE_ROLES), investmentController.createInvestment);
router.get('/fund/:fundId', authorize(...READ_ROLES), investmentController.getInvestmentsByFund);
router.get('/:id', authorize(...READ_ROLES), investmentController.getInvestment);
router.patch('/:id', authorize(...WRITE_ROLES), investmentController.updateInvestment);
router.delete('/:id', authorize(...WRITE_ROLES), investmentController.deleteInvestment);
router.post('/:id/valuations', authorize(...WRITE_ROLES), investmentController.createValuation);
router.get('/:id/valuations', authorize(...READ_ROLES), investmentController.getValuations);

export default router;
