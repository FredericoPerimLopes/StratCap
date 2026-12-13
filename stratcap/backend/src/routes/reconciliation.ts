import { Router } from 'express';
import Joi from 'joi';
import { authorize } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { validate, validateParams, validateQuery } from '../middleware/validation';
import * as C from '../controllers/ReconciliationController';
import { SUPPORTED_DATE_FORMATS } from '../services/banking/reconciliation/csvStatementParser';

/** Bank reconciliation. Mounted at /api/reconciliation behind `protect`. GP finance roles only. */
const router = Router();
const READ = authorize('admin', 'manager', 'analyst');
const WRITE = authorize('admin', 'manager');

const id = Joi.number().integer().positive();
const isoDate = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/);
const column = Joi.alternatives(Joi.string().max(100), Joi.number().integer().min(0).max(200));
const money = Joi.string().pattern(/^-?\d{1,18}(\.\d{1,2})?$/);

const csvMapping = Joi.object({
  delimiter: Joi.string().valid(',', ';', '\t', '|'),
  hasHeader: Joi.boolean(),
  skipRows: Joi.number().integer().min(0).max(50),
  dateFormat: Joi.string().valid(...SUPPORTED_DATE_FORMATS),
  decimalSeparator: Joi.string().valid('.', ','),
  amountSign: Joi.string().valid('credit_positive', 'debit_positive'),
  defaultCurrency: Joi.string().pattern(/^[A-Za-z]{3}$/),
  columns: Joi.object({
    bookingDate: column.required(),
    valueDate: column,
    amount: column,
    debit: column,
    credit: column,
    creditDebitIndicator: column,
    currency: column,
    reference: column,
    description: column,
    counterparty: column,
    endToEndId: column,
    bankReference: column,
  }).required(),
});

const idParam = validateParams(Joi.object({ id: id.required() }));
const reason = Joi.string().trim().min(3).max(500).required();

router.get('/bank-accounts', READ, validateQuery(Joi.object({ fundId: id.required() })), C.listBankAccounts);
router.post(
  '/bank-accounts',
  WRITE,
  validate(Joi.object({
    fundId: id.required(),
    name: Joi.string().trim().min(1).max(120).required(),
    currency: Joi.string().pattern(/^[A-Za-z]{3}$/).required(),
    bankName: Joi.string().trim().max(120).allow('', null),
    accountNumber: Joi.string().trim().pattern(/^[A-Za-z0-9 -]{4,40}$/).allow('', null),
    csvMapping: csvMapping.allow(null),
  })),
  C.createBankAccount,
);
router.put(
  '/bank-accounts/:id',
  WRITE,
  idParam,
  validate(Joi.object({
    name: Joi.string().trim().min(1).max(120),
    bankName: Joi.string().trim().max(120).allow('', null),
    accountNumber: Joi.string().trim().pattern(/^[A-Za-z0-9 -]{4,40}$/).allow('', null),
    csvMapping: csvMapping.allow(null),
    isActive: Joi.boolean(),
  }).min(1)),
  C.updateBankAccount,
);
// Multipart: file + format (+ csvMapping JSON, openingBalance, closingBalance); validated in the controller and import service.
router.post('/bank-accounts/:id/statements', WRITE, idParam, C.uploadStatementFile, (req, _res, next) => {
  const { error } = Joi.object({
    format: Joi.string().valid('csv', 'camt053').required(),
    csvMapping: Joi.string().max(10_000),
    openingBalance: money.allow(''),
    closingBalance: money.allow(''),
  }).validate(req.body || {});
  if (error) return next(new AppError(error.message, 400));
  next();
}, C.importBankStatement);

router.get('/statements', READ, validateQuery(Joi.object({ fundId: id.required(), bankAccountId: id })), C.listStatements);
router.get(
  '/lines',
  READ,
  validateQuery(Joi.object({
    fundId: id.required(),
    statementId: id,
    status: Joi.string().valid('unmatched', 'suggested', 'matched', 'ignored'),
    from: isoDate,
    to: isoDate,
    page: Joi.number().integer().min(1),
    limit: Joi.number().integer().min(1).max(500),
  })),
  C.listLines,
);
router.get('/lines/:id', READ, idParam, C.getLine);
router.get('/lines/:id/candidates', READ, idParam, C.matchCandidates);
router.post('/lines/rematch', WRITE, validate(Joi.object({ fundId: id.required() })), C.rematch);
router.post('/lines/:id/confirm', WRITE, idParam, validate(Joi.object({ suggestionIndex: Joi.number().integer().min(0).max(10).default(0) })), C.confirmLine);
router.post(
  '/lines/:id/match',
  WRITE,
  idParam,
  validate(Joi.object({
    targets: Joi.array().min(1).max(20).items(Joi.object({
      targetType: Joi.string().valid('capital_allocation', 'payment_instruction').required(),
      targetId: id.required(),
      amount: Joi.string().pattern(/^\d{1,18}(\.\d{1,2})?$/).required(),
      action: Joi.string().valid('settle', 'return'),
    })).required(),
  })),
  C.matchLine,
);
router.post('/lines/:id/unmatch', WRITE, idParam, validate(Joi.object({ reason })), C.unmatch);
router.post('/lines/:id/ignore', WRITE, idParam, validate(Joi.object({ reason })), C.ignore);
router.get('/summary', READ, validateQuery(Joi.object({ fundId: id.required(), from: isoDate, to: isoDate })), C.summary);

export default router;
