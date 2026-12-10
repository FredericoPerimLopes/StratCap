import { NextFunction, Response, Router } from 'express';
import Joi from 'joi';
import { AuthRequest } from '../middleware/auth';
import { requireRole } from '../middleware/access';
import { validate, validateParams, validateQuery, schemas } from '../middleware/validation';
import closings from '../services/ClosingService';
import { finalizeClosing, reopenClosing } from '../services/closingFinalize';
import { previewEqualization } from '../services/closingPreview';

// A fund's closes: the initial close, and later closes with their commitments and true-up.
// Mounted at /api/closings behind sign-in.
const router = Router();

const id = Joi.number().integer().positive();
const amount = Joi.string().pattern(/^\d{1,18}(\.\d{1,2})?$/).messages({
  'string.pattern.base': 'amount must be a plain amount with at most two decimal places, such as "2500000.00"',
});
// The service checks the range, so a refusal reads the same whichever form the rate came in.
const rate = Joi.alternatives(Joi.number(), Joi.string().pattern(/^\d+(\.\d+)?$/));
const text = Joi.string().allow('', null);

const createClosing = Joi.object({
  fundId: id.required(),
  closingDate: Joi.date().iso().required(),
  equalizationInterestRate: rate,
  notes: text,
});
const updateClosing = Joi.object({ closingDate: Joi.date().iso(), equalizationInterestRate: rate, notes: text }).min(1);
const addLine = Joi.object({ investorEntityId: id.required(), investorClassId: id, amount: amount.required(), notes: text });
const lineParams = Joi.object({ id: id.required(), lineId: id.required() });

const clean = (schema: Joi.ObjectSchema, body: unknown) => schema.validate(body, { stripUnknown: true }).value;

const handle = (work: (req: AuthRequest) => Promise<unknown>, status = 200) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      res.status(status).json({ success: true, data: await work(req) });
    } catch (error) {
      next(error);
    }
  };

router.get('/', validateQuery(Joi.object({ fundId: id.required() })), handle((req) => closings.list(Number(req.query.fundId))));
router.post('/', validate(createClosing), handle((req) => closings.create(clean(createClosing, req.body), req.user?.id), 201));
router.get('/:id', validateParams(schemas.id), handle((req) => closings.get(Number(req.params.id))));
router.patch('/:id', validateParams(schemas.id), validate(updateClosing),
  handle((req) => closings.update(Number(req.params.id), clean(updateClosing, req.body))));
router.delete('/:id', validateParams(schemas.id), requireRole('manager'), handle(async (req) => { await closings.remove(Number(req.params.id)); return null; }));
router.post('/:id/commitments', validateParams(schemas.id), validate(addLine),
  handle((req) => closings.addLine(Number(req.params.id), clean(addLine, req.body)), 201));
router.delete('/:id/commitments/:lineId', validateParams(lineParams),
  handle(async (req) => { await closings.removeLine(Number(req.params.id), Number(req.params.lineId)); return null; }));
router.get('/:id/equalization', validateParams(schemas.id), handle((req) => previewEqualization(Number(req.params.id))));
router.post('/:id/finalize', validateParams(schemas.id), requireRole('manager'), handle((req) => finalizeClosing(Number(req.params.id), req.user?.id)));
router.post('/:id/reopen', validateParams(schemas.id), requireRole('manager'), handle((req) => reopenClosing(Number(req.params.id))));

export default router;
