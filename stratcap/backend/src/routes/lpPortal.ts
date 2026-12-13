import { Router } from 'express';
import LpPortalController from '../controllers/LpPortalController';

/**
 * Read-only LP portal. Mounted behind `protect` in app.ts. Every handler resolves the investor
 * entity through resolveScopedInvestorId: LP users only ever see their linked investor entity;
 * admins / managers may pick one with ?investorEntityId=.
 */
const router = Router();

router.get('/overview', LpPortalController.getOverview);
router.get('/capital-notices', LpPortalController.getCapitalNotices);
router.get('/documents', LpPortalController.getDocuments);
router.get('/hedge-positions', LpPortalController.getHedgePositions);
router.get('/ilpa-statement/:fundId', LpPortalController.getIlpaStatement);
router.get('/k1/:fundId', LpPortalController.getK1);

export default router;
