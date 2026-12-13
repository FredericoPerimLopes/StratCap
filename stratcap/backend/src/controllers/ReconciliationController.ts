import { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { Op } from 'sequelize';
import { AppError } from '../middleware/errorHandler';
import BankStatementMapping from '../models/BankStatementMapping';
import BankStatement from '../models/BankStatement';
import BankStatementLine from '../models/BankStatementLine';
import { maxUploadBytes, UploadValidationError } from '../services/storage/uploadValidation';
import { accountIdentifierHash, importStatement } from '../services/banking/reconciliation/statementImport';
import { validateCsvMapping } from '../services/banking/reconciliation/csvStatementParser';
import {
  confirmSuggestion,
  ignoreLine,
  lineApplications,
  loadAllocationCandidates,
  loadInstructionCandidates,
  manualMatch,
  runMatching,
  unmatchLine,
} from '../services/banking/reconciliation/matchService';
import { reconciliationSummary } from '../services/banking/reconciliation/summaryService';
import { ReconciliationError, last4 } from '../services/banking/reconciliation/types';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxUploadBytes(), files: 1 } });

const userIdOf = (req: Request): number => {
  const id = Number((req as any).user?.id);
  if (!Number.isInteger(id) || id <= 0) throw new AppError('User not authenticated', 401);
  return id;
};

const positiveId = (raw: unknown, label: string): number => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new AppError(`Valid ${label} is required`, 400);
  return n;
};

/** Domain errors carry their own status; anything else goes to the global handler. */
function handle(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof ReconciliationError || error instanceof UploadValidationError) {
    res.status(error.statusCode).json({
      success: false,
      error: error.message,
      ...(error instanceof ReconciliationError && error.details ? { details: error.details } : {}),
    });
    return;
  }
  next(error);
}

const wrap = (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => fn(req, res).catch((e) => handle(e, res, next));

export const uploadStatementFile = (req: Request, res: Response, next: NextFunction): void => {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ success: false, error: err.message });
      return;
    }
    next(err);
  });
};

export const listBankAccounts = wrap(async (req, res) => {
  const fundId = positiveId(req.query.fundId, 'fundId');
  const rows = await BankStatementMapping.findAll({ where: { fundId }, order: [['name', 'ASC']] });
  res.json({ success: true, data: rows });
});

export const createBankAccount = wrap(async (req, res) => {
  const { fundId, name, currency, bankName, accountNumber, csvMapping } = req.body;
  if (csvMapping) validateCsvMapping(csvMapping);
  const row = await BankStatementMapping.create({
    fundId,
    name,
    currency: String(currency).toUpperCase(),
    bankName: bankName || null,
    accountLast4: accountNumber ? last4(accountNumber) : null,
    accountHash: accountNumber ? accountIdentifierHash(accountNumber) : null,
    csvMapping: csvMapping || null,
    createdBy: userIdOf(req),
  });
  res.status(201).json({ success: true, data: row });
});

export const updateBankAccount = wrap(async (req, res) => {
  const row = await BankStatementMapping.findByPk(positiveId(req.params.id, 'id'));
  if (!row) throw new ReconciliationError('Bank account not found', 404);
  const { name, bankName, accountNumber, csvMapping, isActive } = req.body;
  if (csvMapping) validateCsvMapping(csvMapping);
  await row.update({
    ...(name !== undefined ? { name } : {}),
    ...(bankName !== undefined ? { bankName } : {}),
    ...(csvMapping !== undefined ? { csvMapping } : {}),
    ...(isActive !== undefined ? { isActive } : {}),
    ...(accountNumber ? { accountLast4: last4(accountNumber), accountHash: accountIdentifierHash(accountNumber) } : {}),
  });
  res.json({ success: true, data: row });
});

export const importBankStatement = wrap(async (req, res) => {
  const bankAccountId = positiveId(req.params.id, 'bank account id');
  const file = (req as any).file as Express.Multer.File | undefined;
  if (!file) throw new ReconciliationError('No file uploaded (multipart field "file")');
  const format = String(req.body.format || '').toLowerCase();
  if (!['csv', 'camt053'].includes(format)) throw new ReconciliationError('format must be csv or camt053');
  let csvMapping = null;
  if (req.body.csvMapping) {
    try {
      csvMapping = typeof req.body.csvMapping === 'string' ? JSON.parse(req.body.csvMapping) : req.body.csvMapping;
    } catch {
      throw new ReconciliationError('csvMapping must be valid JSON');
    }
    validateCsvMapping(csvMapping);
  }
  const result = await importStatement({
    bankAccountId,
    format: format as 'csv' | 'camt053',
    buffer: file.buffer,
    originalName: file.originalname,
    openingBalance: req.body.openingBalance,
    closingBalance: req.body.closingBalance,
    csvMapping,
    userId: userIdOf(req),
  });
  const matching = result.newLineIds.length ? await runMatching(result.statements[0].fundId, result.newLineIds) : null;
  res.status(result.duplicateFile ? 200 : 201).json({
    success: true,
    data: {
      duplicateFile: result.duplicateFile,
      message: result.duplicateFile ? 'This file was already imported for this bank account; nothing was added' : undefined,
      statements: result.statements,
      linesCreated: result.linesCreated,
      linesSkippedAsDuplicate: result.linesSkippedAsDuplicate,
      matching,
    },
  });
});

export const listStatements = wrap(async (req, res) => {
  const fundId = positiveId(req.query.fundId, 'fundId');
  const where: any = { fundId };
  if (req.query.bankAccountId) where.bankAccountMappingId = positiveId(req.query.bankAccountId, 'bankAccountId');
  const rows = await BankStatement.findAll({ where, order: [['id', 'DESC']], limit: 200 });
  res.json({ success: true, data: rows });
});

export const listLines = wrap(async (req, res) => {
  const fundId = positiveId(req.query.fundId, 'fundId');
  const where: any = { fundId };
  if (req.query.statementId) where.statementId = positiveId(req.query.statementId, 'statementId');
  if (req.query.status) where.matchStatus = String(req.query.status);
  if (req.query.from || req.query.to) {
    where.bookingDate = { [Op.between]: [String(req.query.from || '1900-01-01'), String(req.query.to || '9999-12-31')] };
  }
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const { rows, count } = await BankStatementLine.findAndCountAll({
    where,
    order: [['bookingDate', 'DESC'], ['id', 'DESC']],
    limit,
    offset: (page - 1) * limit,
  });
  res.json({ success: true, data: rows, pagination: { page, limit, total: count } });
});

export const getLine = wrap(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  const line = await BankStatementLine.findByPk(id);
  if (!line) throw new ReconciliationError('Bank statement line not found', 404);
  res.json({ success: true, data: { line, applications: await lineApplications(id) } });
});

export const matchCandidates = wrap(async (req, res) => {
  const line = await BankStatementLine.findByPk(positiveId(req.params.id, 'id'));
  if (!line) throw new ReconciliationError('Bank statement line not found', 404);
  const data = line.direction === 'credit'
    ? { allocations: await loadAllocationCandidates(line.fundId), instructions: (await loadInstructionCandidates(line.fundId)).filter((i) => i.status !== 'pending') }
    : { allocations: [], instructions: (await loadInstructionCandidates(line.fundId)).filter((i) => ['included', 'sent'].includes(i.status)) };
  res.json({ success: true, data });
});

export const rematch = wrap(async (req, res) => {
  const counts = await runMatching(req.body.fundId);
  res.json({ success: true, data: counts });
});

export const confirmLine = wrap(async (req, res) => {
  const line = await confirmSuggestion(positiveId(req.params.id, 'id'), Number(req.body.suggestionIndex ?? 0), userIdOf(req));
  res.json({ success: true, data: line });
});

export const matchLine = wrap(async (req, res) => {
  const line = await manualMatch(positiveId(req.params.id, 'id'), req.body.targets, userIdOf(req));
  res.json({ success: true, data: line });
});

export const unmatch = wrap(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  const line = await unmatchLine(id, req.body.reason, userIdOf(req));
  await runMatching(line.fundId, [id]);
  res.json({ success: true, data: await BankStatementLine.findByPk(id) });
});

export const ignore = wrap(async (req, res) => {
  const line = await ignoreLine(positiveId(req.params.id, 'id'), req.body.reason, userIdOf(req));
  res.json({ success: true, data: line });
});

export const summary = wrap(async (req, res) => {
  const fundId = positiveId(req.query.fundId, 'fundId');
  const today = new Date().toISOString().slice(0, 10);
  const data = await reconciliationSummary(fundId, String(req.query.from || '1900-01-01'), String(req.query.to || today));
  res.json({ success: true, data });
});
