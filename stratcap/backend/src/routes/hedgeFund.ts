import { Router } from 'express';
import hedgeFundController from '../controllers/HedgeFundController';
import { authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';

// Mounted at /api/hedge-funds behind `protect` in app.ts.
const WRITE_ROLES: Role[] = ['admin', 'manager'];

const router = Router();

router.get('/funds/:fundId/share-classes', hedgeFundController.listShareClasses);
router.post('/funds/:fundId/share-classes', authorize(...WRITE_ROLES), hedgeFundController.createShareClass);
router.patch('/share-classes/:id', authorize(...WRITE_ROLES), hedgeFundController.updateShareClass);

router.get('/funds/:fundId/nav', hedgeFundController.listNavValuations);
router.post('/funds/:fundId/nav/strike', authorize(...WRITE_ROLES), hedgeFundController.strikeNav);

router.get('/funds/:fundId/orders', hedgeFundController.listOrders);
router.post('/funds/:fundId/orders', authorize(...WRITE_ROLES), hedgeFundController.submitOrder);
router.post('/funds/:fundId/orders/process-batch', authorize(...WRITE_ROLES), hedgeFundController.processRedemptionBatch);
router.post('/funds/:fundId/series/roll-up', authorize(...WRITE_ROLES), hedgeFundController.rollUpSeries);

router.get('/funds/:fundId/high-water-marks', hedgeFundController.listHighWaterMarks);
router.post('/funds/:fundId/crystallize', authorize(...WRITE_ROLES), hedgeFundController.crystallize);

router.get('/funds/:fundId/analytics', hedgeFundController.getAnalytics);

export default router;
