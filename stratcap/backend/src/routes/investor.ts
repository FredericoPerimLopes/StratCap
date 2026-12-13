import { Router } from 'express';
import investorController from '../controllers/InvestorController';
import { validate, validateParams, validateQuery, schemas } from '../middleware/validation';
import { authorize } from '../middleware/auth';

const router = Router();
// `viewer` is read-only. Investor records hold the phone numbers wire-change callbacks rely on.
const gpWrite = authorize('admin', 'manager', 'analyst');

// Investor CRUD operations
router.post('/', gpWrite, validate(schemas.createInvestor), investorController.createInvestor);
router.get('/', validateQuery(schemas.pagination), investorController.getInvestors);
router.get('/:id', validateParams(schemas.id), investorController.getInvestorById);
router.patch('/:id', gpWrite, validateParams(schemas.id), validate(schemas.updateInvestor), investorController.updateInvestor);
router.delete('/:id', gpWrite, validateParams(schemas.id), investorController.deleteInvestor);

// Investor-specific operations
router.get('/:id/portfolio', validateParams(schemas.id), investorController.getInvestorPortfolio);
router.patch('/:id/kyc-status', gpWrite, validateParams(schemas.id), investorController.updateKYCStatus);
router.patch('/:id/aml-status', gpWrite, validateParams(schemas.id), investorController.updateAMLStatus);
router.get('/:id/due-diligence', validateParams(schemas.id), investorController.getDueDiligenceStatus);

export default router;