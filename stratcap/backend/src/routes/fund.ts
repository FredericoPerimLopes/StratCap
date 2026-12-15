import { Router } from 'express';
import fundController from '../controllers/FundController';
import investorClassController from '../controllers/InvestorClassController';
import { authorize } from '../middleware/auth';
import { validate, validateParams, validateQuery, schemas } from '../middleware/validation';
import Joi from 'joi';

const router = Router();
const managers = authorize('admin', 'manager');

// Fund CRUD operations
router.post('/', managers, validate(schemas.createFund), fundController.createFund);
router.get('/', validateQuery(schemas.pagination), fundController.getFunds);
router.get('/:id', validateParams(schemas.id), fundController.getFundById);
router.patch('/:id', managers, validateParams(schemas.id), validate(schemas.updateFund), fundController.updateFund);
router.delete('/:id', authorize('admin'), validateParams(schemas.id), fundController.deleteFund);

// Fund-specific operations
router.get('/:id/metrics', validateParams(schemas.id), fundController.getFundMetrics);
router.patch('/:id/status', managers, validateParams(schemas.id), fundController.updateFundStatus);

// Investor classes of a fund
const fundIdParams = Joi.object({ fundId: Joi.number().integer().positive().required() });
router.get('/:fundId/investor-classes', validateParams(fundIdParams), investorClassController.getByFund);
router.post(
  '/:fundId/investor-classes',
  managers,
  validateParams(fundIdParams),
  validate(schemas.createInvestorClass),
  investorClassController.create
);

export default router;