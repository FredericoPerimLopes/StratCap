import Joi from 'joi';
import { Router } from 'express';
import fundController from '../controllers/FundController';
import { validate, validateParams, validateQuery, schemas } from '../middleware/validation';

const router = Router();

// Fund CRUD operations
router.post('/', validate(schemas.createFund), fundController.createFund);
// The controller filters on these, so the query schema must let them through.
const listFundsQuery = schemas.pagination.keys({
  fundFamilyId: Joi.number().integer().positive(),
  status: Joi.string(),
  vintage: Joi.number().integer(),
  search: Joi.string().allow(''),
});
router.get('/', validateQuery(listFundsQuery), fundController.getFunds);
router.get('/:id', validateParams(schemas.id), fundController.getFundById);
router.patch('/:id', validateParams(schemas.id), fundController.updateFund);
router.delete('/:id', validateParams(schemas.id), fundController.deleteFund);

// Fund-specific operations
router.get('/:id/metrics', validateParams(schemas.id), fundController.getFundMetrics);
router.patch('/:id/status', validateParams(schemas.id), fundController.updateFundStatus);

export default router;