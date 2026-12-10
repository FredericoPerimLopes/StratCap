import { Router, Request, Response, NextFunction } from 'express';
import commitmentController from '../controllers/CommitmentController';
import { validateParams, validateQuery, schemas } from '../middleware/validation';
import { AppError } from '../middleware/errorHandler';
import Joi from 'joi';
import { Commitment } from '../models';
import { requireRole, requireRoleToChange } from '../middleware/access';

const router = Router();

// Checks the body and replaces it with the validated fields, so a key the schema does not name never reaches the model.
const body = (schema: Joi.ObjectSchema) => (req: Request, _res: Response, next: NextFunction): void => {
  const { error, value } = schema.validate(req.body, { abortEarly: false, stripUnknown: true });
  if (error) {
    return next(new AppError(error.details.map((detail) => detail.message).join(', '), 400));
  }
  req.body = value;
  next();
};

const id = Joi.number().integer().positive();
// Text, not a number, so no cent is lost on the way in. The column holds 18 digits before the point.
const amount = Joi.string().pattern(/^\d{1,18}(\.\d{1,2})?$/).messages({
  'string.pattern.base': 'commitmentAmount must be a plain amount with at most two decimal places, such as "2500000.00"',
});
const nullableFraction = Joi.alternatives()
  .try(
    Joi.valid(null),
    Joi.string().valid('').custom(() => null),
    Joi.number().min(0).max(1).custom(String),
    Joi.string().pattern(/^(0(\.\d{1,6})?|1(\.0{1,6})?)$/),
  )
  .messages({ 'alternatives.match': '{{#label}} must be a fraction between 0 and 1 (e.g. "0.25" for 25%)' });

const feeOverridesSchema = Joi.object({
  managementFeeRate: nullableFraction,
  postPeriodFeeRate: nullableFraction,
  feeDiscount: nullableFraction,
  feeWaived: Joi.boolean(),
}).allow(null);

const sideLetterTermsSchema = Joi.object({
  carriedInterestRate: nullableFraction,
  preferredReturnRate: nullableFraction,
  catchUpRate: nullableFraction,
  notes: Joi.string().trim().max(2000).allow('', null),
}).allow(null);

const terms = {
  commitmentDate: Joi.date(),
  closingId: id,
  sideLetterTerms: sideLetterTermsSchema,
  feeOverrides: feeOverridesSchema,
  notes: Joi.string().allow('', null),
  metadata: Joi.object(),
};
const statuses = Joi.string().valid('pending', 'active', 'suspended', 'terminated');
// Refused, not dropped: the caller would think the figure was saved.
const calculated = (name: string) =>
  Joi.any().forbidden().messages({ 'any.unknown': `${name} cannot be edited: it follows capital calls and distributions` });

const createCommitment = Joi.object({
  ...terms,
  fundId: id.required(),
  investorEntityId: id.required(),
  investorClassId: id, // left out, the fund's default class is used
  commitmentAmount: amount.required(),
  commitmentDate: Joi.date().required(),
});
const updateCommitment = Joi.object({
  ...terms,
  commitmentAmount: amount,
  status: statuses,
  reason: Joi.string(), // noted against a status change
  // Accepted so a client can send the record back whole; the service refuses any change to them.
  fundId: id,
  investorEntityId: id,
  investorClassId: id,
  ...Object.fromEntries(
    ['capitalCalled', 'capitalReturned', 'unfundedCommitment', 'preferredReturn', 'carriedInterest'].map((name) => [name, calculated(name)])
  ),
});
const updateStatus = Joi.object({ status: statuses.required(), reason: Joi.string() });
const recalculateBody = Joi.object({ reason: Joi.string().trim().max(500).allow('', null) });

// Commitment CRUD operations
router.post('/', body(createCommitment), commitmentController.createCommitment);
// The controller filters on these, so the query schema must let them through.
const listCommitmentsQuery = schemas.pagination.keys({
  fundId: Joi.number().integer().positive(),
  investorEntityId: Joi.number().integer().positive(),
  status: Joi.string().valid('pending', 'active', 'suspended', 'terminated'),
  search: Joi.string().allow(''),
});
router.get('/', validateQuery(listCommitmentsQuery), commitmentController.getCommitments);
// Fixed paths come before /:id, which would otherwise take them for an id.
router.get('/attention', commitmentController.getCommitmentsRequiringAttention);
router.get('/workflow/steps', commitmentController.getCommitmentWorkflowSteps);
router.get('/:id', validateParams(schemas.id), commitmentController.getCommitmentById);
router.patch('/:id', validateParams(schemas.id), body(updateCommitment), requireRoleToChange(Commitment, ['status']), commitmentController.updateCommitment);

// Commitment-specific operations
router.patch('/:id/status', validateParams(schemas.id), requireRole('manager'), body(updateStatus), commitmentController.updateCommitmentStatus);
router.get('/:id/transactions', validateParams(schemas.id), validateQuery(schemas.pagination), commitmentController.getCommitmentTransactions);
router.get('/:id/summary', validateParams(schemas.id), commitmentController.getCommitmentSummary);

// Safe recalculation: rebuilds capitalCalled, capitalReturned, and unfundedCommitment from allocations.
router.post('/:id/recalculate', validateParams(schemas.id), requireRole('manager'), body(recalculateBody), commitmentController.recalculateCommitment);
// Enhanced workflow endpoints
router.get('/:id/analytics', validateParams(schemas.id), commitmentController.generateCommitmentAnalytics);

export default router;
