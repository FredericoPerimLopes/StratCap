import { Router } from 'express';
import reportController from '../controllers/ReportController';
import { validateParams, validateQuery } from '../middleware/validation';
import { authorize } from '../middleware/auth';
import Joi from 'joi';

const router = Router();

const positiveId = Joi.number().integer().positive().required();
const fundIdParams = Joi.object({ fundId: positiveId });
const investorIdParams = Joi.object({ investorId: positiveId });
const fundFamilyIdParams = Joi.object({ fundFamilyId: positiveId });

// Additional validation schemas for reports
const reportSchemas = {
  fundPerformanceQuery: Joi.object({
    startDate: Joi.date(),
    endDate: Joi.date()
  }),

  investorPortfolioQuery: Joi.object({
    asOfDate: Joi.date()
  }),

  capitalActivityQuery: Joi.object({
    fundId: Joi.number().integer().positive(),
    startDate: Joi.date(),
    endDate: Joi.date(),
    eventType: Joi.string().valid('capital_call', 'distribution', 'equalization', 'reallocation')
  }),

  commitmentQuery: Joi.object({
    fundId: Joi.number().integer().positive(),
    investorId: Joi.number().integer().positive(),
    status: Joi.string().valid('pending', 'active', 'suspended', 'terminated'),
    asOfDate: Joi.date()
  })
};

// Basic Report endpoints
router.get('/dashboard', reportController.getDashboardMetrics);
router.get('/fund/:fundId/performance', 
  validateParams(fundIdParams), 
  validateQuery(reportSchemas.fundPerformanceQuery), 
  reportController.getFundPerformanceReport
);
router.get('/investor/:investorId/portfolio', 
  validateParams(investorIdParams), 
  validateQuery(reportSchemas.investorPortfolioQuery), 
  reportController.getInvestorPortfolioReport
);
router.get('/capital-activities', 
  validateQuery(reportSchemas.capitalActivityQuery), 
  reportController.getCapitalActivityReport
);
router.get('/commitments', 
  validateQuery(reportSchemas.commitmentQuery), 
  reportController.getCommitmentReport
);

// Enhanced Report endpoints
router.get('/fund/:fundId/comprehensive', 
  validateParams(fundIdParams), 
  reportController.getComprehensiveFundReport
);
router.get('/fund-family/:fundFamilyId/consolidation', 
  validateParams(fundFamilyIdParams), 
  reportController.getFundFamilyReport
);
router.get('/investor/:investorId/positions', 
  validateParams(investorIdParams), 
  reportController.getInvestorPositionReport
);
router.get('/fund/:fundId/fees', 
  validateParams(fundIdParams), 
  reportController.getFeeSummaryReport
);

// Export endpoints
router.get('/export/:reportType', 
  reportController.exportReport
);

// Institutional dispatch & audit history endpoints
router.post('/funds/:fundId/k1/dispatch',
  authorize('admin', 'manager'),
  validateParams(fundIdParams),
  reportController.dispatchFundK1Packages
);

router.get('/dispatch-history',
  reportController.getDispatchHistory
);

export default router;