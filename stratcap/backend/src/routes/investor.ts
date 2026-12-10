import Joi from 'joi';
import { Router } from 'express';
import investorController from '../controllers/InvestorController';
import { strict, validateParams, validateQuery, schemas } from '../middleware/validation';
import { requireRole, requireRoleToChange } from '../middleware/access';
import { InvestorEntity } from '../models';

const router = Router();

// The fields an investor may be given. Anything else in the body is dropped before the model sees it.
// An edit may send null to clear an optional field.
const optional = (schema: Joi.Schema) => schema.allow(null);
const review = Joi.string().valid('pending', 'approved', 'rejected', 'expired');
const investorDetails = {
  entityType: optional(Joi.string()),
  taxId: optional(Joi.string()),
  registrationNumber: optional(Joi.string()),
  taxResidence: optional(Joi.string().length(2)),
  accreditedInvestor: Joi.boolean(),
  qualifiedPurchaser: Joi.boolean(),
  address: optional(Joi.string()),
  city: optional(Joi.string()),
  state: optional(Joi.string()),
  postalCode: optional(Joi.string()),
  country: optional(Joi.string()),
  primaryContact: optional(Joi.string()),
  primaryEmail: optional(Joi.string().email()),
  primaryPhone: optional(Joi.string()),
  kycStatus: review,
  kycDate: optional(Joi.date()),
  amlStatus: review,
  amlDate: optional(Joi.date()),
  notes: optional(Joi.string()),
  metadata: Joi.object(),
};
const investorType = Joi.string().valid('individual', 'institution', 'fund', 'trust', 'other');
const createInvestor = Joi.object({
  ...investorDetails,
  name: Joi.string().trim().min(1).required(),
  legalName: Joi.string().trim().min(1).required(),
  type: investorType.required(),
  domicile: Joi.string().length(2).required(),
});
const updateInvestor = Joi.object({
  ...investorDetails,
  name: Joi.string().trim().min(1),
  legalName: Joi.string().trim().min(1),
  type: investorType,
  domicile: Joi.string().length(2),
});
// Approving or rejecting an investor's KYC or AML review is a manager's decision, on either route.
const REVIEW_FIELDS = ['kycStatus', 'amlStatus'];

// Investor CRUD operations
router.post('/', strict(createInvestor), investorController.createInvestor);
// The controller filters on these, so the query schema must let them through.
const listInvestorsQuery = schemas.pagination.keys({
  type: Joi.string(),
  kycStatus: Joi.string(),
  amlStatus: Joi.string(),
  search: Joi.string().allow(''),
});
router.get('/', validateQuery(listInvestorsQuery), investorController.getInvestors);
router.get('/:id', validateParams(schemas.id), investorController.getInvestorById);
router.patch('/:id', validateParams(schemas.id), strict(updateInvestor), requireRoleToChange(InvestorEntity, REVIEW_FIELDS), investorController.updateInvestor);
router.delete('/:id', validateParams(schemas.id), requireRole('manager'), investorController.deleteInvestor);

// Investor-specific operations
router.get('/:id/portfolio', validateParams(schemas.id), investorController.getInvestorPortfolio);
router.patch('/:id/kyc-status', validateParams(schemas.id), requireRole('manager'), strict(schemas.updateKycStatus), investorController.updateKYCStatus);
router.patch('/:id/aml-status', validateParams(schemas.id), requireRole('manager'), strict(schemas.updateAmlStatus), investorController.updateAMLStatus);
router.get('/:id/due-diligence', validateParams(schemas.id), investorController.getDueDiligenceStatus);

export default router;