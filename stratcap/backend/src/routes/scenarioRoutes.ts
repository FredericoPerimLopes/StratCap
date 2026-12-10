import { Router, Request, Response, NextFunction } from 'express';
import Joi from 'joi';
import { scenarioController } from '../controllers/scenarioController';
import { protect, authorize } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';

// Rates are fractions (0.08 is 8%). Money is a positive amount with at most 2 decimals. Both are kept as strings.
const fraction = Joi.alternatives().try(Joi.number().min(0).max(1), Joi.string().pattern(/^(0(\.\d{1,6})?|1(\.0{1,6})?)$/))
  .custom(String)
  .messages({ 'alternatives.match': '{{#label}} must be a fraction between 0 and 1 (8% is 0.08)' });
const money = Joi.alternatives().try(Joi.number().positive(), Joi.string().pattern(/^\d+(\.\d{1,2})?$/))
  .custom(String)
  .messages({ 'alternatives.match': '{{#label}} must be a positive amount with at most 2 decimals' });

const terms = Joi.object({
  style: Joi.string().valid('european', 'american').required(),
  compounding: Joi.string().valid('simple', 'compound').required(),
  hurdles: Joi.array().items(Joi.object({
    rate: fraction.required(),
    carry: fraction.required(),
    catchUp: fraction.required(),
  })).min(1).max(6).required(),
});
const cashFlows = Joi.array().items(Joi.object({
  date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required().messages({ 'string.pattern.base': '{{#label}} must be a date as YYYY-MM-DD' }),
  type: Joi.string().valid('contribution', 'distribution').required(),
  amount: money.required(),
  deal: Joi.string().trim().max(100).allow(''),
})).max(1000);

const name = Joi.string().trim().max(255);
const description = Joi.string().trim().max(2000).allow('', null);
const runSchema = Joi.object({ terms: terms.required(), cashFlows: cashFlows.required() });
const createSchema = Joi.object({
  fundId: Joi.number().integer().positive().required(),
  name: name.required(),
  description,
  terms: terms.required(),
  cashFlows: cashFlows.required(),
});
const updateSchema = Joi.object({ name, description, terms, cashFlows }).min(1);
const listSchema = Joi.object({ fundId: Joi.number().integer().positive().required() });

// Replaces the input with the validated value, so unknown keys never reach the handler.
const validate = (part: 'body' | 'query') => (schema: Joi.ObjectSchema) =>
  (req: Request, _res: Response, next: NextFunction): void => {
    const { error, value } = schema.validate(req[part] ?? {}, { abortEarly: false, stripUnknown: true });
    if (error) return next(new AppError(error.details.map((d) => d.message).join(', '), 400));
    req[part] = value;
    next();
  };

const read = authorize('fund_manager', 'analyst', 'viewer');
const write = authorize('fund_manager', 'analyst');
const manage = authorize('fund_manager');

const router = Router();
router.use(protect);

router.get('/', read, validate('query')(listSchema), scenarioController.list);
router.post('/run', read, validate('body')(runSchema), scenarioController.run);
router.post('/', write, validate('body')(createSchema), scenarioController.create);
router.get('/:id(\\d+)', read, scenarioController.get);
router.put('/:id(\\d+)', write, validate('body')(updateSchema), scenarioController.update);
router.delete('/:id(\\d+)', write, scenarioController.remove);
router.post('/:id(\\d+)/adopt', manage, scenarioController.adopt);

export { terms as waterfallTermsSchema };
export default router;
