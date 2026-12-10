import { NextFunction, Response, Router } from 'express';
import Joi from 'joi';
import { AuthRequest, authorize } from '../middleware/auth';
import { validate, validateParams, validateQuery, schemas } from '../middleware/validation';
import ledger from '../services/GeneralLedgerService';
import { draftOnlyUnderSecondApprover, secondApprover } from '../middleware/fourEyes';
import { requireRoleWhen } from '../middleware/access';

// The general ledger: each fund's chart of accounts, the journal, the trial balance and
// period close. Mounted at /api/general-ledger. Anyone signed in can read; writes need a
// manager or admin, except that an analyst may save and edit a draft journal entry.
const router = Router();
const write = authorize('fund_manager', 'accountant', 'admin');
const draft = authorize('fund_manager', 'accountant', 'analyst', 'admin');

const id = Joi.number().integer().positive();
const date = Joi.date().iso();
const amount = Joi.alternatives(Joi.number().min(0), Joi.string().pattern(/^\d+(\.\d+)?$/).allow(''));
const text = Joi.string().allow('', null);
const month = Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/).required().messages({ 'string.pattern.base': 'month must look like 2026-11' });

const createAccount = Joi.object({
  fundId: id.allow(null),
  accountNumber: Joi.string().trim().pattern(/^[A-Za-z0-9.-]{1,20}$/).required(),
  accountName: Joi.string().trim().min(1).max(255).required(),
  accountType: Joi.string().valid('asset', 'liability', 'equity', 'revenue', 'expense').required(),
  category: Joi.string().valid(
    'current_assets', 'non_current_assets', 'current_liabilities', 'non_current_liabilities', 'equity',
    'operating_revenue', 'non_operating_revenue', 'operating_expenses', 'non_operating_expenses'
  ),
  subCategory: text,
  description: text,
});
const updateAccount = Joi.object({ accountName: Joi.string().trim().min(1).max(255), description: text }).min(1);
const entryBody = Joi.object({
  fundId: id.allow(null),
  entryDate: date.required(),
  description: Joi.string().trim().min(1).required(),
  reference: Joi.string().max(100).allow('', null),
  post: Joi.boolean(),
  lineItems: Joi.array().min(2).required().items(Joi.object({
    glAccountId: id.required(),
    debitAmount: amount,
    creditAmount: amount,
    description: text,
    reference: Joi.string().max(100).allow('', null),
    investorId: id.allow(null),
    investmentId: id.allow(null),
  })),
});
const reverseBody = Joi.object({
  reason: Joi.string().trim().min(1),
  reversalReason: Joi.string().trim().min(1),
  date,
}).or('reason', 'reversalReason');
const entryQuery = Joi.object({
  fundId: id, from: date, to: date,
  source: Joi.string().max(40),
  status: Joi.string().valid('draft', 'posted', 'reversed'),
  page: Joi.number().integer().min(1),
  limit: Joi.number().integer().min(1).max(200),
});
const periodBody = Joi.object({ fundId: id.required(), month });

/** Joi checks the body but does not clean it; passing its value on keeps unknown fields out of the model. */
const clean = (schema: Joi.ObjectSchema, body: unknown) => schema.validate(body, { stripUnknown: true }).value;
const day = (value: unknown) => (value ? new Date(String(value)).toISOString().slice(0, 10) : undefined);
const filters = (query: AuthRequest['query']) => ({
  fundId: query.fundId ? Number(query.fundId) : undefined,
  from: day(query.from),
  to: day(query.to),
  source: query.source ? String(query.source) : undefined,
  status: query.status ? String(query.status) : undefined,
  page: query.page ? Number(query.page) : undefined,
  limit: query.limit ? Number(query.limit) : undefined,
});

const handle = (work: (req: AuthRequest) => Promise<unknown>, status = 200) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      res.status(status).json({ success: true, data: await work(req) });
    } catch (error) {
      next(error);
    }
  };

// Chart of accounts
router.get(
  '/accounts',
  validateQuery(Joi.object({ fundId: id, includeInactive: Joi.boolean() })),
  handle((req) => ledger.accounts({
    fundId: req.query.fundId ? Number(req.query.fundId) : undefined,
    includeInactive: String(req.query.includeInactive) === 'true',
  })),
);
router.post('/accounts', write, validate(createAccount), handle((req) => ledger.createAccount(clean(createAccount, req.body)), 201));
router.post('/accounts/setup', write, validate(Joi.object({ fundId: id.required() })), handle((req) => ledger.setUpAccounts(Number(req.body.fundId))));
router.patch('/accounts/:id', write, validateParams(schemas.id), validate(updateAccount),
  handle((req) => ledger.updateAccount(Number(req.params.id), clean(updateAccount, req.body))));
router.post('/accounts/:id/deactivate', write, validateParams(schemas.id), handle((req) => ledger.setAccountActive(Number(req.params.id), false)));
router.post('/accounts/:id/activate', write, validateParams(schemas.id), handle((req) => ledger.setAccountActive(Number(req.params.id), true)));

// Journal
router.get('/journal-entries', validateQuery(entryQuery), handle((req) => ledger.entries(filters(req.query))));
router.get('/journal-entries/export', validateQuery(entryQuery), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const csv = await ledger.exportCsv(filters(req.query));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="journal-entries.csv"');
    res.send(csv);
  } catch (error) {
    next(error);
  }
});
router.post('/journal-entries', draft, validate(entryBody), requireRoleWhen((req) => Boolean(req.body?.post)), draftOnlyUnderSecondApprover, handle((req) => ledger.createEntry(clean(entryBody, req.body), req.user?.id), 201));
router.get('/journal-entries/:id', validateParams(schemas.id), handle((req) => ledger.entry(Number(req.params.id))));
router.patch('/journal-entries/:id', draft, validateParams(schemas.id), validate(entryBody),
  handle((req) => ledger.updateEntry(Number(req.params.id), clean(entryBody, req.body))));
router.delete('/journal-entries/:id', write, validateParams(schemas.id),
  handle(async (req) => { await ledger.deleteDraft(Number(req.params.id)); return null; }));
router.post('/journal-entries/:id/post', write, validateParams(schemas.id), secondApprover('journalEntry'), handle((req) => ledger.postEntry(Number(req.params.id), req.user?.id)));
router.post('/journal-entries/:id/reverse', write, validateParams(schemas.id), validate(reverseBody), handle((req) => {
  const body = clean(reverseBody, req.body);
  return ledger.reverse(Number(req.params.id), { reason: body.reason ?? body.reversalReason, date: day(body.date) }, req.user?.id);
}));

// Trial balance
router.get(
  '/trial-balance',
  validateQuery(Joi.object({ fundId: id, asOfDate: date, includeInactive: Joi.boolean() }).unknown(true)),
  handle((req) => ledger.trialBalance({
    fundId: req.query.fundId ? Number(req.query.fundId) : undefined,
    asOf: day(req.query.asOfDate),
    includeInactive: String(req.query.includeInactive) === 'true',
  })),
);

// Period close
router.get('/periods', validateQuery(Joi.object({ fundId: id.required() })), handle((req) => ledger.periods(Number(req.query.fundId))));
router.post('/periods/close', write, validate(periodBody), handle((req) => ledger.closePeriod(Number(req.body.fundId), req.body.month, req.user?.id)));
router.post('/periods/reopen', write, validate(periodBody), handle((req) => ledger.reopenPeriod(Number(req.body.fundId), req.body.month, req.user?.id)));

export default router;
