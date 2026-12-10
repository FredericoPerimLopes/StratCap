import { Router } from 'express';
import Joi from 'joi';
import reportController from '../controllers/ReportController';
import { validateParams, validateQuery } from '../middleware/validation';

const router = Router();

const positiveInt = Joi.number().integer().positive();

const paramSchemas = {
  fundId: Joi.object({ fundId: positiveInt.required() }),
  investorId: Joi.object({ investorId: positiveInt.required() }),
  fundFamilyId: Joi.object({ fundFamilyId: positiveInt.required() }),
  fundInvestor: Joi.object({
    fundId: positiveInt.required(),
    investorId: positiveInt.required(),
  }),
};

const querySchemas = {
  dateRange: Joi.object({
    startDate: Joi.date().iso(),
    endDate: Joi.date().iso(),
  }),
  asOfDate: Joi.object({
    asOfDate: Joi.date().iso(),
  }),
  capitalActivity: Joi.object({
    fundId: positiveInt,
    startDate: Joi.date().iso(),
    endDate: Joi.date().iso(),
    eventType: Joi.string().valid('capital_call', 'distribution', 'equalization', 'reallocation'),
  }),
  commitment: Joi.object({
    fundId: positiveInt,
    investorId: positiveInt,
    status: Joi.string().valid('pending', 'active', 'suspended', 'terminated'),
    asOfDate: Joi.date().iso(),
  }),
  feeSummary: Joi.object({
    startDate: Joi.date().iso(),
    endDate: Joi.date().iso(),
    feeType: Joi.string().valid('management', 'carried_interest', 'other'),
  }),
  exportQuery: Joi.object({
    fundId: positiveInt,
    investorId: positiveInt,
    startDate: Joi.date().iso(),
    endDate: Joi.date().iso(),
    eventType: Joi.string().valid('capital_call', 'distribution', 'equalization', 'reallocation'),
    status: Joi.string().valid('pending', 'active', 'suspended', 'terminated'),
    feeType: Joi.string().valid('management', 'carried_interest', 'other'),
    format: Joi.string().valid('csv'),
  }),
};

// Capital Account Statement endpoints
router.get(
  '/capital-account/:fundId',
  validateParams(paramSchemas.fundId),
  validateQuery(querySchemas.dateRange),
  reportController.getFundCapitalAccounts,
);
router.get(
  '/capital-account/:fundId/:investorId/pdf',
  validateParams(paramSchemas.fundInvestor),
  validateQuery(querySchemas.dateRange),
  reportController.getInvestorCapitalAccountPdf,
);
router.get(
  '/capital-account/:fundId/:investorId/csv',
  validateParams(paramSchemas.fundInvestor),
  validateQuery(querySchemas.dateRange),
  reportController.getInvestorCapitalAccountCsv,
);
router.get(
  '/capital-account/:fundId/:investorId',
  validateParams(paramSchemas.fundInvestor),
  validateQuery(querySchemas.dateRange),
  reportController.getInvestorCapitalAccount,
);

// Fund, Capital Activity, Commitment & Fee reports
router.get('/dashboard', validateQuery(querySchemas.asOfDate), reportController.getDashboardMetrics);
router.get(
  '/fund/:fundId/performance',
  validateParams(paramSchemas.fundId),
  validateQuery(querySchemas.dateRange),
  reportController.getFundPerformanceReport,
);
router.get(
  '/fund/:fundId/fees',
  validateParams(paramSchemas.fundId),
  validateQuery(querySchemas.feeSummary),
  reportController.getFeeSummaryReport,
);
router.get(
  '/fund/:fundId/comprehensive',
  validateParams(paramSchemas.fundId),
  validateQuery(querySchemas.asOfDate),
  reportController.getComprehensiveFundReport,
);
router.get(
  '/capital-activities',
  validateQuery(querySchemas.capitalActivity),
  reportController.getCapitalActivityReport,
);
router.get(
  '/commitments',
  validateQuery(querySchemas.commitment),
  reportController.getCommitmentReport,
);
router.get(
  '/investor/:investorId/portfolio',
  validateParams(paramSchemas.investorId),
  validateQuery(querySchemas.asOfDate),
  reportController.getInvestorPortfolioReport,
);
router.get(
  '/investor/:investorId/positions',
  validateParams(paramSchemas.investorId),
  validateQuery(querySchemas.asOfDate),
  reportController.getInvestorPositionReport,
);
router.get(
  '/fund-family/:fundFamilyId/consolidation',
  validateParams(paramSchemas.fundFamilyId),
  validateQuery(querySchemas.asOfDate),
  reportController.getFundFamilyReport,
);

// Streaming CSV export endpoint
router.get(
  '/export/:reportType',
  validateQuery(querySchemas.exportQuery),
  reportController.exportReport,
);

export default router;
