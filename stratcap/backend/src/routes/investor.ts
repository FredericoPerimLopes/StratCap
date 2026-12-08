import Joi from 'joi';
import { Router } from 'express';
import investorController from '../controllers/InvestorController';
import { validate, validateParams, validateQuery, schemas } from '../middleware/validation';

const router = Router();

// Investor CRUD operations
router.post('/', validate(schemas.createInvestor), investorController.createInvestor);
// The controller filters on these, so the query schema must let them through.
const listInvestorsQuery = schemas.pagination.keys({
  type: Joi.string(),
  kycStatus: Joi.string(),
  amlStatus: Joi.string(),
  search: Joi.string().allow(''),
});
router.get('/', validateQuery(listInvestorsQuery), investorController.getInvestors);
router.get('/:id', validateParams(schemas.id), investorController.getInvestorById);
router.patch('/:id', validateParams(schemas.id), investorController.updateInvestor);
router.delete('/:id', validateParams(schemas.id), investorController.deleteInvestor);

// Investor-specific operations
router.get('/:id/portfolio', validateParams(schemas.id), investorController.getInvestorPortfolio);
router.patch('/:id/kyc-status', validateParams(schemas.id), investorController.updateKYCStatus);
router.patch('/:id/aml-status', validateParams(schemas.id), investorController.updateAMLStatus);
router.get('/:id/due-diligence', validateParams(schemas.id), investorController.getDueDiligenceStatus);

export default router;