import crypto from 'crypto';
import path from 'path';
import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import sequelize from '../../../db/database';
import BankStatementMapping, { CsvColumnMapping } from '../../../models/BankStatementMapping';
import BankStatement from '../../../models/BankStatement';
import BankStatementLine from '../../../models/BankStatementLine';
import logger from '../../../utils/logger';
import { getStorage, getStorageFor } from '../../storage';
import { maxUploadBytes, sanitizeFilename, validateUpload, UploadValidationError } from '../../storage/uploadValidation';
import { parseCsvStatement } from './csvStatementParser';
import { parseCamt053 } from './camt053Parser';
import { ParsedStatement, ParsedStatementLine, ReconciliationError } from './types';

export type ImportFormat = 'csv' | 'camt053';

/** Keyed hash of a bank account identifier, so the stored value cannot be brute-forced back to the number. */
export function accountIdentifierHash(identifier: string): string {
  const normalized = identifier.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    logger.warn('JWT_SECRET is unset: bank account identifiers are indexed with an unkeyed hash');
    return crypto.createHash('sha256').update(`bank-account:${normalized}`).digest('hex');
  }
  const key = crypto.createHmac('sha256', secret).update('stratcap-bank-account-index-v1').digest();
  return crypto.createHmac('sha256', key).update(normalized).digest('hex');
}

/**
 * Per-line idempotency key. The bank's own reference identifies a transaction when present;
 * otherwise every descriptive field takes part. `occurrence` separates genuinely identical lines
 * inside one statement (two equal payments, same day, same text).
 */
export function lineFingerprint(line: ParsedStatementLine, occurrence: number): string {
  const parts = line.bankReference
    ? ['ref', line.bankReference, line.bookingDate, line.direction, line.amount, line.currency, line.endToEndId || '']
    : [
        'txt', line.bookingDate, line.direction, line.amount, line.currency, line.endToEndId || '', line.reference || '',
        (line.remittanceInfo || '').toLowerCase(), (line.counterpartyName || '').toLowerCase(),
      ];
  parts.push(String(occurrence));
  return crypto.createHash('sha256').update(parts.join('\u001f')).digest('hex');
}

export function fingerprintLines(lines: ParsedStatementLine[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const base = lineFingerprint(line, 0);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n === 0 ? base : lineFingerprint(line, n);
  });
}

export interface BalanceCheck {
  balanceStatus: 'ok' | 'break' | 'not_provided';
  computedClosingBalance: string | null;
  balanceDifference: string | null;
}

/** Opening + credits - debits must equal the stated closing balance. */
export function checkBalances(stmt: Pick<ParsedStatement, 'openingBalance' | 'closingBalance' | 'lines'>): BalanceCheck {
  if (stmt.openingBalance === null || stmt.openingBalance === undefined || stmt.closingBalance === null || stmt.closingBalance === undefined) {
    return { balanceStatus: 'not_provided', computedClosingBalance: null, balanceDifference: null };
  }
  const movement = stmt.lines.reduce(
    (sum, l) => (l.direction === 'credit' ? sum.plus(l.amount) : sum.minus(l.amount)),
    new Decimal(0),
  );
  const computed = new Decimal(stmt.openingBalance).plus(movement);
  const diff = new Decimal(stmt.closingBalance).minus(computed);
  return {
    balanceStatus: diff.isZero() ? 'ok' : 'break',
    computedClosingBalance: computed.toFixed(2),
    balanceDifference: diff.toFixed(2),
  };
}

function validateXmlUpload(buffer: Buffer, originalName: string): { filename: string } {
  if (!buffer.length) throw new UploadValidationError('Uploaded file is empty');
  if (buffer.length > maxUploadBytes()) throw new UploadValidationError('File exceeds the maximum upload size', 413);
  const filename = sanitizeFilename(originalName, 'statement.xml');
  if (path.extname(filename).toLowerCase() !== '.xml') throw new UploadValidationError('camt.053 statements must be .xml files', 415);
  if (buffer.includes(0)) throw new UploadValidationError('File content is not XML text', 415);
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new UploadValidationError('camt.053 file must be UTF-8 text', 415);
  }
  const head = buffer.subarray(0, 200).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (!head.startsWith('<')) throw new UploadValidationError('File content does not match its .xml extension', 415);
  return { filename };
}

export interface ImportInput {
  bankAccountId: number;
  format: ImportFormat;
  buffer: Buffer;
  originalName: string;
  openingBalance?: string | null;
  closingBalance?: string | null;
  csvMapping?: CsvColumnMapping | null;
  userId?: number | null;
}

export interface ImportResult {
  duplicateFile: boolean;
  statements: BankStatement[];
  linesCreated: number;
  linesSkippedAsDuplicate: number;
  newLineIds: number[];
}

const optionalMoney = (v: unknown, label: string): string | null => {
  if (v === undefined || v === null || v === '') return null;
  try {
    const d = new Decimal(String(v));
    if (!d.isFinite()) throw new Error('not finite');
    return d.toDecimalPlaces(2).toFixed(2);
  } catch {
    throw new ReconciliationError(`${label} must be a number`);
  }
};

export async function importStatement(input: ImportInput): Promise<ImportResult> {
  const account = await BankStatementMapping.findByPk(input.bankAccountId);
  if (!account || !account.isActive) throw new ReconciliationError('Bank account not found', 404);

  let filename: string;
  let contentType: string;
  if (input.format === 'csv') {
    const v = validateUpload(input.buffer, input.originalName);
    if (!['csv', 'txt'].includes(v.extension)) throw new UploadValidationError('CSV statements must be .csv or .txt files', 415);
    filename = v.filename;
    contentType = v.mimeType;
  } else {
    filename = validateXmlUpload(input.buffer, input.originalName).filename;
    contentType = 'application/xml';
  }

  const fileHash = crypto.createHash('sha256').update(input.buffer).digest('hex');
  const existing = await BankStatement.findAll({ where: { bankAccountMappingId: account.id, fileHash }, order: [['id', 'ASC']] });
  if (existing.length) {
    return { duplicateFile: true, statements: existing, linesCreated: 0, linesSkippedAsDuplicate: 0, newLineIds: [] };
  }

  const text = input.buffer.toString('utf8');
  let parsed: ParsedStatement[];
  if (input.format === 'csv') {
    const mapping = input.csvMapping || account.csvMapping;
    if (!mapping) throw new ReconciliationError('This bank account has no saved CSV mapping; save one or send it with the upload');
    const stmt = parseCsvStatement(text, mapping, { currency: account.currency, statementIdentifier: `csv-${fileHash.slice(0, 16)}` });
    stmt.openingBalance = optionalMoney(input.openingBalance, 'openingBalance');
    stmt.closingBalance = optionalMoney(input.closingBalance, 'closingBalance');
    parsed = [stmt];
  } else {
    parsed = parseCamt053(text);
  }

  for (const stmt of parsed) {
    if (account.accountHash && stmt.accountIdentifier && accountIdentifierHash(stmt.accountIdentifier) !== account.accountHash) {
      throw new ReconciliationError(`Statement ${stmt.statementIdentifier} is for a different bank account than "${account.name}"`, 422);
    }
    if (stmt.currency && stmt.currency !== account.currency) {
      throw new ReconciliationError(`Statement ${stmt.statementIdentifier} is in ${stmt.currency}; the bank account is ${account.currency}`, 422);
    }
  }

  const ext = input.format === 'csv' ? 'csv' : 'xml';
  const storageKey = `bank-statements/fund-${account.fundId}/${crypto.randomUUID()}.${ext}`;
  const stored = await getStorage().put(storageKey, input.buffer, { contentType, contentLength: input.buffer.length });

  try {
    const result = await sequelize.transaction(async (transaction) => {
      const statements: BankStatement[] = [];
      const newLineIds: number[] = [];
      let skipped = 0;
      for (const stmt of parsed) {
        const balance = checkBalances(stmt);
        const prints = fingerprintLines(stmt.lines);
        const already = new Set(
          (await BankStatementLine.findAll({
            where: { bankAccountMappingId: account.id, lineFingerprint: { [Op.in]: prints } },
            attributes: ['lineFingerprint'],
            transaction,
          })).map((l) => l.lineFingerprint),
        );
        const fresh = stmt.lines
          .map((line, i) => ({ line, print: prints[i], seq: i + 1 }))
          .filter(({ print }) => !already.has(print));
        skipped += stmt.lines.length - fresh.length;

        const statement = await BankStatement.create({
          fundId: account.fundId,
          bankAccountMappingId: account.id,
          format: input.format,
          statementIdentifier: stmt.statementIdentifier,
          fileHash,
          fileName: filename,
          storageDriver: stored.driver,
          storageKey: stored.key,
          currency: stmt.currency || account.currency,
          fromDate: stmt.fromDate ?? null,
          toDate: stmt.toDate ?? null,
          openingBalance: stmt.openingBalance ?? null,
          closingBalance: stmt.closingBalance ?? null,
          computedClosingBalance: balance.computedClosingBalance,
          balanceStatus: balance.balanceStatus,
          balanceDifference: balance.balanceDifference,
          lineCount: fresh.length,
          duplicateLineCount: stmt.lines.length - fresh.length,
          importedBy: input.userId ?? null,
        }, { transaction });

        for (const { line, print, seq } of fresh) {
          const row = await BankStatementLine.create({
            statementId: statement.id,
            bankAccountMappingId: account.id,
            fundId: account.fundId,
            lineFingerprint: print,
            sequence: seq,
            bookingDate: line.bookingDate,
            valueDate: line.valueDate ?? null,
            amount: line.amount,
            direction: line.direction,
            currency: line.currency,
            endToEndId: line.endToEndId ?? null,
            bankReference: line.bankReference ?? null,
            reference: line.reference ?? null,
            remittanceInfo: line.remittanceInfo ?? null,
            counterpartyName: line.counterpartyName ?? null,
            counterpartyAccountLast4: line.counterpartyAccountLast4 ?? null,
            isReversal: Boolean(line.isReversal),
            rawData: line.rawData ?? null,
          }, { transaction });
          newLineIds.push(row.id);
        }
        statements.push(statement);
      }
      return { statements, newLineIds, skipped };
    });
    return {
      duplicateFile: false,
      statements: result.statements,
      linesCreated: result.newLineIds.length,
      linesSkippedAsDuplicate: result.skipped,
      newLineIds: result.newLineIds,
    };
  } catch (error) {
    await getStorageFor(stored.driver).delete(stored.key).catch((e) =>
      logger.warn(`Could not remove stored statement ${stored.key} after a failed import: ${(e as Error).message}`),
    );
    if ((error as any)?.name === 'SequelizeUniqueConstraintError') {
      throw new ReconciliationError('The same statement lines are being imported concurrently; retry', 409);
    }
    throw error;
  }
}
