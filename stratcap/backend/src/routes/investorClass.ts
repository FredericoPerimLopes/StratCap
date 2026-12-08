import { Router } from 'express';
import Joi from 'joi';
import investorClassController from '../controllers/investorClassController';
import { validate, validateParams, schemas } from '../middleware/validation';

const router = Router();
const fundIdParams = Joi.object({ fundId: Joi.number().integer().positive().required() });

router.post(
  '/funds/:fundId/investor-classes',
  validateParams(fundIdParams),
  validate(schemas.createInvestorClass),
  investorClassController.create
);

router.get(
  '/funds/:fundId/investor-classes',
  validateParams(fundIdParams),
  investorClassController.list
);

export default router;
