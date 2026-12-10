import { NextFunction, Response, Router } from 'express';
import Joi from 'joi';
import { AuthRequest } from '../middleware/auth';
import { requireRole } from '../middleware/access';
import { validate, validateParams, validateQuery, schemas } from '../middleware/validation';
import transfers from '../services/TransferService';

// Transfers of commitments between investors: draft, approve, complete. Mounted at /api/investor-transfers behind sign-in.
const router = Router();

const id = Joi.number().integer().positive();
const amount = Joi.string().pattern(/^\d{1,18}(\.\d{1,2})?$/).messages({
  'string.pattern.base': 'transferAmount must be a plain amount with at most two decimal places, such as "250000.00"',
});
const percentage = Joi.string().pattern(/^\d{1,3}(\.\d{1,4})?$/).messages({
  'string.pattern.base': 'transferPercentage is a percentage of the commitment, such as "25" or "33.3333"',
});
const text = Joi.string().allow('', null);

const terms = {
  commitmentId: id.required(),
  transfereeId: id,
  transferAmount: amount,
  transferPercentage: percentage,
  effectiveDate: Joi.date().iso().required(),
};
const createTransfer = Joi.object({
  ...terms,
  newTransferee: Joi.object({
    name: Joi.string().trim().min(1).required(),
    legalName: text,
    type: Joi.string().valid('individual', 'institution', 'fund', 'trust', 'other').required(),
    domicile: Joi.string().trim().min(1).required(),
  }),
  transferReason: text,
  notes: text,
}).xor('transferAmount', 'transferPercentage').xor('transfereeId', 'newTransferee');
const previewTransfer = Joi.object(terms).xor('transferAmount', 'transferPercentage');
const listQuery = Joi.object({
  fundId: id,
  investorEntityId: id,
  status: Joi.string().valid('draft', 'approved', 'completed', 'cancelled'),
});

const clean = (schema: Joi.ObjectSchema, body: unknown) => schema.validate(body, { stripUnknown: true }).value;

const handle = (work: (req: AuthRequest) => Promise<unknown>, status = 200) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      res.status(status).json({ success: true, data: await work(req) });
    } catch (error) {
      next(error);
    }
  };

router.get('/', validateQuery(listQuery), handle((req) => transfers.list({
  fundId: req.query.fundId ? Number(req.query.fundId) : undefined,
  investorEntityId: req.query.investorEntityId ? Number(req.query.investorEntityId) : undefined,
  status: req.query.status ? String(req.query.status) : undefined,
})));
router.post('/', validate(createTransfer), handle((req) => transfers.create(clean(createTransfer, req.body), req.user?.id), 201));
router.post('/preview', validate(previewTransfer), handle((req) => transfers.preview(clean(previewTransfer, req.body))));
router.get('/:id', validateParams(schemas.id), handle((req) => transfers.get(Number(req.params.id))));
router.post('/:id/approve', validateParams(schemas.id), requireRole('manager'), handle((req) => transfers.approve(Number(req.params.id), req.user?.id)));
router.post('/:id/complete', validateParams(schemas.id), requireRole('manager'), handle((req) => transfers.complete(Number(req.params.id))));
router.post('/:id/cancel', validateParams(schemas.id), requireRole('manager'), validate(Joi.object({ reason: text })),
  handle((req) => transfers.cancel(Number(req.params.id), req.body?.reason || undefined)));

export default router;
