import { Router } from 'express';
import FXController from '../controllers/FXController';
import { authorize } from '../middleware/auth';

const router = Router();

router.get('/rates', FXController.listRates);
router.post('/rates', authorize('admin', 'manager'), FXController.upsertRate);
router.post('/convert', FXController.convertAmount);
router.get('/funds/:fundId/trial-balance', FXController.getTranslatedTrialBalance);

export default router;
