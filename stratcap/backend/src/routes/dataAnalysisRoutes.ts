import { Router } from 'express';
import { DataAnalysisController } from '../controllers/dataAnalysisController';
import { protect, authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';

// Roles come from User.role: admin | manager | analyst | viewer.
const READ_ROLES: Role[] = ['admin', 'manager', 'analyst', 'viewer'];
const AUTHOR_ROLES: Role[] = ['admin', 'manager', 'analyst'];

const router = Router();
const dataAnalysisController = new DataAnalysisController();

// Apply authentication to all routes
router.use(protect);

// Data Sources
router.get('/data-sources', 
  authorize(...READ_ROLES), 
  dataAnalysisController.getDataSources
);

router.get('/data-sources/:dataSource/schema', 
  authorize(...READ_ROLES), 
  dataAnalysisController.getDataSourceSchema
);

router.get('/data-sources/:dataSource/preview', 
  authorize(...READ_ROLES), 
  dataAnalysisController.previewData
);

// Pivot Tables
router.post('/pivot-tables', 
  authorize(...AUTHOR_ROLES), 
  dataAnalysisController.createPivotTable
);

router.post('/pivot-tables/:configId/execute', 
  authorize(...READ_ROLES), 
  dataAnalysisController.executePivotTable
);

router.post('/pivot-tables/validate', 
  authorize(...AUTHOR_ROLES), 
  dataAnalysisController.validatePivotConfig
);

// Custom Reports
router.post('/reports', 
  authorize(...AUTHOR_ROLES), 
  dataAnalysisController.createCustomReport
);

router.post('/reports/:reportId/execute', 
  authorize(...READ_ROLES), 
  dataAnalysisController.executeCustomReport
);

// Data Export
router.post('/export/:dataSource', 
  authorize(...AUTHOR_ROLES), 
  dataAnalysisController.exportData
);

// Analysis Templates
router.get('/templates', 
  authorize(...READ_ROLES), 
  dataAnalysisController.getAnalysisTemplates
);

router.post('/templates/:templateId/execute', 
  authorize(...READ_ROLES), 
  dataAnalysisController.executeTemplate
);

// Utility Endpoints
router.get('/aggregation-functions', 
  authorize(...READ_ROLES), 
  dataAnalysisController.getAggregationFunctions
);

export default router;