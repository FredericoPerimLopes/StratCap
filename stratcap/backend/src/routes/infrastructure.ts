import { Router } from 'express';
import InfrastructureController from '../controllers/InfrastructureController';
import { authorize } from '../middleware/auth';

const router = Router();

router.get('/assets', InfrastructureController.listAssets);
router.post('/assets', authorize('admin', 'manager'), InfrastructureController.createAsset);
router.get('/assets/:id', InfrastructureController.getAsset);
router.put('/assets/:id', authorize('admin', 'manager'), InfrastructureController.updateAsset);
router.post('/assets/:id/project', authorize('admin', 'manager', 'analyst', 'viewer'), InfrastructureController.projectAsset);
router.post('/assets/:id/cashflow', authorize('admin', 'manager'), InfrastructureController.recordCashFlow);
router.get('/funds/:fundId/summary', InfrastructureController.getFundSummary);

export default router;
