import Joi from 'joi';
import { Router, Request, Response, NextFunction } from 'express';
import fundController from '../controllers/FundController';
import { strict, validateParams, validateQuery, schemas } from '../middleware/validation';
import { requireRole, requireRoleToChange } from '../middleware/access';
import { AppError } from '../middleware/errorHandler';
import { Fund } from '../models';
import { waterfallTermsSchema } from './scenarioRoutes';

const router = Router();

// The fields a fund may be given. Anything else in the body (an id, timestamps) is dropped before the model sees it.
// Amounts and rates are passed on as sent (text keeps every digit), once they read as a plain number.
const plainNumber = (value: unknown): boolean =>
  (typeof value === 'string' || typeof value === 'number') && /^\d+(\.\d+)?$/.test(String(value));
const amount = Joi.any()
  .custom((value, helpers) => (plainNumber(value) ? value : helpers.error('amount.plain')))
  .messages({ 'amount.plain': '{{#label}} must be a plain amount such as "250000000"' });
const rate = Joi.any()
  .custom((value, helpers) => (plainNumber(value) && Number(value) <= 1 ? value : helpers.error('rate.fraction')))
  .messages({ 'rate.fraction': '{{#label}} must be a fraction between 0 and 1, such as "0.02" for 2%' });
const fundStatus = Joi.string().valid('fundraising', 'investing', 'harvesting', 'closed');
const fundTerms = {
  name: Joi.string().trim().min(1),
  code: Joi.string().trim().min(1),
  type: Joi.string().valid('master', 'feeder', 'parallel', 'subsidiary'),
  vintage: Joi.number().integer().min(1900).max(2100),
  targetSize: amount,
  hardCap: amount.allow(null),
  managementFeeRate: rate,
  carriedInterestRate: rate,
  preferredReturnRate: rate,
  investmentPeriodEnd: Joi.date().allow(null),
  postPeriodFeeRate: rate.allow(null),
  postPeriodFeeBasis: Joi.string().valid('commitments', 'invested_capital', 'nav').allow(null),
  feesOutsideCommitment: Joi.boolean(),
  preferredReturnDateBasis: Joi.string().valid('payment_date', 'call_date'),
  termEnd: Joi.date().allow(null),
  extensionPeriods: Joi.number().integer().min(0).allow(null),
  extensionLength: Joi.number().integer().min(0).allow(null),
  currency: Joi.string().length(3),
  status: fundStatus,
  settings: Joi.object(),
};
const required = (...names: Array<keyof typeof fundTerms>) =>
  Object.fromEntries(names.map((name) => [name, (fundTerms[name] as Joi.Schema).required()]));
const createFund = Joi.object({
  ...fundTerms,
  ...required('name', 'code', 'type', 'vintage', 'targetSize', 'managementFeeRate', 'carriedInterestRate', 'preferredReturnRate'),
  fundFamilyId: Joi.number().integer().positive().required(),
  currency: Joi.string().length(3).default('USD'),
});
const updateFund = Joi.object({ ...fundTerms, fundFamilyId: Joi.number().integer().positive() });
const updateFundStatus = Joi.object({ status: fundStatus.required() });

// Accepts either a bare scenario TermsInput object, `{ waterfallTerms: TermsInput }`, or `{ waterfallTerms: null }` to reset.
const updateWaterfallTermsSchema = Joi.alternatives().try(
  waterfallTermsSchema,
  Joi.object({ waterfallTerms: waterfallTermsSchema.allow(null).required() }),
);
const validateWaterfallTermsBody = (req: Request, _res: Response, next: NextFunction): void => {
  const { error, value } = updateWaterfallTermsSchema.validate(req.body ?? {}, { abortEarly: false, stripUnknown: true });
  if (error) {
    return next(new AppError(error.details.map((detail) => detail.message).join(', '), 400));
  }
  req.body = value;
  next();
};

// Fund CRUD operations
router.post('/', strict(createFund), fundController.createFund);
// The controller filters on these, so the query schema must let them through.
const listFundsQuery = schemas.pagination.keys({
  fundFamilyId: Joi.number().integer().positive(),
  status: Joi.string(),
  vintage: Joi.number().integer(),
  search: Joi.string().allow(''),
});
router.get('/', validateQuery(listFundsQuery), fundController.getFunds);
router.get('/:id', validateParams(schemas.id), fundController.getFundById);
router.patch('/:id', validateParams(schemas.id), strict(updateFund), requireRoleToChange(Fund, ['status']), fundController.updateFund);
router.delete('/:id', validateParams(schemas.id), requireRole('manager'), fundController.deleteFund);

// Fund-specific operations
router.get('/:id/metrics', validateParams(schemas.id), fundController.getFundMetrics);
router.patch('/:id/status', validateParams(schemas.id), requireRole('manager'), strict(updateFundStatus), fundController.updateFundStatus);
router.put('/:id/waterfall-terms', validateParams(schemas.id), requireRole('manager'), validateWaterfallTermsBody, fundController.updateWaterfallTerms);

export default router;