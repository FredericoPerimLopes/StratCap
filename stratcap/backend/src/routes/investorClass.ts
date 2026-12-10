import { Router } from 'express';
import Joi from 'joi';
import investorClassController from '../controllers/investorClassController';
import { strict, validateParams, schemas } from '../middleware/validation';
import { requireRole } from '../middleware/access';

const router = Router();
const fundIdParams = Joi.object({ fundId: Joi.number().integer().positive().required() });

const fraction = Joi.alternatives()
  .try(Joi.number().min(0).max(1), Joi.string().pattern(/^(0(\.\d{1,6})?|1(\.0{1,6})?)$/))
  .custom(String)
  .messages({ 'alternatives.match': '{{#label}} must be a fraction between 0 and 1 (e.g. "0.02" for 2%)' });

const money = Joi.alternatives()
  .try(Joi.number().min(0), Joi.string().pattern(/^\d{1,18}(\.\d{1,2})?$/))
  .custom(String)
  .messages({ 'alternatives.match': '{{#label}} must be a non-negative amount with at most two decimal places' });

const createClassSchema = Joi.object({
  name: Joi.string().trim().min(1).max(255).required(),
  code: Joi.string().trim().min(1).max(64).required(),
  description: Joi.string().trim().max(2000).allow('', null),
  managementFeeRate: fraction.required(),
  carriedInterestRate: fraction.required(),
  preferredReturnRate: fraction.required(),
  catchUpRate: fraction.allow(null, ''),
  minCommitment: money.allow(null, ''),
  maxCommitment: money.allow(null, ''),
  isDefault: Joi.boolean(),
  priority: Joi.number().integer().min(0),
  feeSchedule: Joi.object().allow(null),
  waterfallStructure: Joi.object().allow(null),
  settings: Joi.object(),
});

const updateClassSchema = Joi.object({
  name: Joi.string().trim().min(1).max(255),
  code: Joi.string().trim().min(1).max(64),
  description: Joi.string().trim().max(2000).allow('', null),
  managementFeeRate: fraction,
  carriedInterestRate: fraction,
  preferredReturnRate: fraction,
  catchUpRate: fraction.allow(null, ''),
  minCommitment: money.allow(null, ''),
  maxCommitment: money.allow(null, ''),
  isDefault: Joi.boolean(),
  priority: Joi.number().integer().min(0),
  feeSchedule: Joi.object().allow(null),
  waterfallStructure: Joi.object().allow(null),
  settings: Joi.object(),
}).min(1);

router.post(
  '/funds/:fundId/investor-classes',
  validateParams(fundIdParams),
  strict(createClassSchema),
  investorClassController.create,
);

router.get(
  '/funds/:fundId/investor-classes',
  validateParams(fundIdParams),
  investorClassController.list,
);

router.patch(
  '/investor-classes/:id',
  validateParams(schemas.id),
  strict(updateClassSchema),
  investorClassController.update,
);

router.delete(
  '/investor-classes/:id',
  validateParams(schemas.id),
  requireRole('manager'),
  investorClassController.remove,
);

export default router;
