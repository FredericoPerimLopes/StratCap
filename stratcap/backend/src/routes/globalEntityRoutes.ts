import { Router } from 'express';
import { GlobalEntityController } from '../controllers/globalEntityController';
import { protect, authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';

// Roles come from User.role: admin | manager | analyst | viewer.
const READ_ROLES: Role[] = ['admin', 'manager', 'analyst', 'viewer'];
const AUTHOR_ROLES: Role[] = ['admin', 'manager', 'analyst'];

const router = Router();
const globalEntityController = new GlobalEntityController();

// Apply authentication to all routes
router.use(protect);

// Entity directory
router.get('/directory',
  authorize(...READ_ROLES),
  globalEntityController.getEntityDirectory
);

// Global metrics and analytics
router.get('/metrics', 
  authorize(...READ_ROLES), 
  globalEntityController.getGlobalMetrics
);

router.get('/analytics/cross-fund', 
  authorize(...READ_ROLES), 
  globalEntityController.getCrossFundAnalytics
);

router.get('/relationship-map', 
  authorize(...AUTHOR_ROLES), 
  globalEntityController.getRelationshipMap
);

// Entity search and discovery
router.get('/search', 
  authorize(...READ_ROLES), 
  globalEntityController.searchEntities
);

router.get('/performance-comparison', 
  authorize(...READ_ROLES), 
  globalEntityController.getPerformanceComparison
);

// Investor-centric views
router.get('/investors/:investorId/summary', 
  authorize(...READ_ROLES), 
  globalEntityController.getInvestorSummary
);

router.get('/investors/:investorId/portfolio', 
  authorize(...READ_ROLES), 
  globalEntityController.getInvestorPortfolio
);

// Fund-centric views
router.get('/funds/:fundId/summary', 
  authorize(...READ_ROLES), 
  globalEntityController.getFundSummary
);

router.get('/funds/:fundId/investor-base', 
  authorize(...READ_ROLES), 
  globalEntityController.getFundInvestorBase
);

// Investment-centric views
router.get('/investments/:investmentId/summary', 
  authorize(...READ_ROLES), 
  globalEntityController.getInvestmentSummary
);

export default router;