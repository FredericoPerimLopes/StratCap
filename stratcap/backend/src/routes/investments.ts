import { NextFunction, Response, Router } from 'express';
import Joi from 'joi';
import { AuthRequest } from '../middleware/auth';
import { validate, validateParams, validateQuery, schemas } from '../middleware/validation';
import portfolio from '../services/PortfolioService';
import { requireRole } from '../middleware/access';

// The fund's portfolio: investments, their valuations, realizations and write-offs, and the
// portfolio value on any date. Mounted at /api/investments behind sign-in.
const router = Router();

const amount = Joi.alternatives(Joi.number(), Joi.string().pattern(/^-?\d+(\.\d+)?$/));
const date = Joi.date().iso();
const text = Joi.string().allow('', null);

const createInvestment = Joi.object({
  fundId: Joi.number().integer().positive().required(),
  name: Joi.string().trim().min(1).required(),
  code: Joi.string().trim().min(1).max(50).required(),
  investmentType: Joi.string().valid('equity', 'debt', 'hybrid', 'other').required(),
  investmentDate: date.required(),
  initialCost: amount.required(),
  sector: text, subSector: text, geography: text, description: text, notes: text,
});
const updateInvestment = Joi.object({
  name: Joi.string().trim().min(1),
  code: Joi.string().trim().min(1).max(50),
  investmentType: Joi.string().valid('equity', 'debt', 'hybrid', 'other'),
  investmentDate: date,
  initialCost: amount,
  sector: text, subSector: text, geography: text, description: text, notes: text,
}).min(1);
const valuation = Joi.object({ date: date.required(), value: amount.required(), method: text, notes: text });
const realization = Joi.object({ date: date.required(), proceeds: amount.required(), remainingValue: amount.required(), notes: text });
const writeOff = Joi.object({ date: date.required(), notes: text });

/** Joi checks the body but does not clean it; passing its value on keeps unknown fields out of the model. */
const clean = (schema: Joi.ObjectSchema, body: unknown) => schema.validate(body, { stripUnknown: true }).value;

const handle = (work: (req: AuthRequest) => Promise<unknown>, status = 200) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      res.status(status).json({ success: true, data: await work(req) });
    } catch (error) {
      next(error);
    }
  };

router.get(
  '/',
  validateQuery(Joi.object({ fundId: Joi.number().integer().positive() })),
  handle((req) => portfolio.list(req.query.fundId ? Number(req.query.fundId) : undefined)),
);
router.get(
  '/portfolio',
  validateQuery(Joi.object({ fundId: Joi.number().integer().positive().required(), asOf: date })),
  handle((req) => portfolio.portfolioAsOf(Number(req.query.fundId), String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10))),
);
router.post('/', validate(createInvestment), handle((req) => portfolio.create(clean(createInvestment, req.body)), 201));
router.get('/:id', validateParams(schemas.id), handle((req) => portfolio.get(Number(req.params.id))));
router.patch('/:id', validateParams(schemas.id), validate(updateInvestment), handle((req) => portfolio.update(Number(req.params.id), clean(updateInvestment, req.body))));
router.delete('/:id', validateParams(schemas.id), requireRole('manager'), handle(async (req) => { await portfolio.remove(Number(req.params.id)); return null; }));
router.post('/:id/valuations', validateParams(schemas.id), validate(valuation),
  handle((req) => portfolio.record(Number(req.params.id), 'valuation', clean(valuation, req.body), req.user?.id), 201));
router.post('/:id/realizations', validateParams(schemas.id), validate(realization),
  handle((req) => portfolio.record(Number(req.params.id), 'realization', clean(realization, req.body), req.user?.id), 201));
router.post('/:id/write-off', validateParams(schemas.id), validate(writeOff),
  handle((req) => portfolio.record(Number(req.params.id), 'write_off', clean(writeOff, req.body), req.user?.id), 201));

export default router;
