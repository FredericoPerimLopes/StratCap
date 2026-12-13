import { Router } from 'express';
import PrivateCreditController from '../controllers/PrivateCreditController';
import { authorize } from '../middleware/auth';

const router = Router();

router.get('/loans', PrivateCreditController.listLoans);
router.post('/loans', authorize('admin', 'manager'), PrivateCreditController.createLoan);
router.get('/loans/:id', PrivateCreditController.getLoan);
router.put('/loans/:id', authorize('admin', 'manager'), PrivateCreditController.updateLoan);
router.post('/loans/:id/accrue', authorize('admin', 'manager'), PrivateCreditController.accrueInterest);
router.post('/loans/:id/repay', authorize('admin', 'manager'), PrivateCreditController.repayLoan);
router.get('/loans/:id/schedule', PrivateCreditController.getSchedule);
router.get('/funds/:fundId/summary', PrivateCreditController.getFundSummary);

export default router;
