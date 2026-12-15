import { Router } from 'express';
import FXController from '../controllers/FXController';
import { authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';

const router = Router();

// Mounted under `protect` in app.ts. Writes match the existing rate upsert (admin, manager);
// feed operations and fund revaluations are staff-only reads (no LP `viewer`).
const STAFF: Role[] = ['admin', 'manager', 'analyst'];
const WRITERS: Role[] = ['admin', 'manager'];

router.get('/rates', FXController.listRates);
router.post('/rates', authorize(...WRITERS), FXController.upsertRate);
router.post('/convert', authorize(...STAFF, 'viewer'), FXController.convertAmount);
router.get('/funds/:fundId/trial-balance', authorize(...STAFF), FXController.getTranslatedTrialBalance);

router.get('/feeds/status', authorize(...STAFF), FXController.getFeedStatus);
router.get('/feeds/runs', authorize(...STAFF), FXController.listFeedRuns);
router.post('/feeds/sync', authorize(...WRITERS), FXController.syncFeed);

router.get('/revaluations', authorize(...STAFF), FXController.listRevaluationRuns);
router.post('/revaluations/preview', authorize(...STAFF), FXController.previewRevaluation);
router.post('/revaluations', authorize(...WRITERS), FXController.postRevaluation);
router.get('/revaluations/:runId', authorize(...STAFF), FXController.getRevaluationRun);
router.post('/revaluations/:runId/reverse', authorize(...WRITERS), FXController.reverseRevaluation);

export default router;
