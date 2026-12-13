import { Decimal } from 'decimal.js';
import { nachaText } from './validators';

/**
 * NACHA ACH file writer (credits; PPD for individuals, CCD for entities). Every record is exactly
 * 94 characters; the file is padded with all-9 records to a multiple of 10 records (one block).
 * Amounts travel as integer cents (BigInt) end to end, never as floating point.
 */

export const NACHA_RECORD_LENGTH = 94;
export const NACHA_BLOCKING_FACTOR = 10;
export const NACHA_MAX_ENTRY_CENTS = 9_999_999_999n; // 10-digit amount field

export interface NachaOriginator {
  /** ODFI routing number (9 digits); the file's immediate destination. */
  odfiRoutingNumber: string;
  odfiBankName: string;
  /** 10 characters (b + 9 digits, or 1 + EIN as assigned by the bank); a 9-digit value is space-prefixed. */
  immediateOrigin: string;
  immediateOriginName: string;
  companyName: string;
  companyIdentification: string;
  companyEntryDescription: string;
  /** When set, each batch carries a balancing debit to this ODFI account (service class 200). */
  offsetAccountNumber?: string | null;
  offsetAccountType?: 'checking' | 'savings';
}

export interface NachaEntryInput {
  ref: string | number;
  secCode: 'PPD' | 'CCD';
  receiverName: string;
  /** Individual identification / receiver id (15). */
  receiverId: string;
  routingNumber: string;
  accountNumber: string;
  accountType: 'checking' | 'savings';
  amount: string;
}

export interface NachaBuildInput {
  originator: NachaOriginator;
  entries: NachaEntryInput[];
  /** YYYY-MM-DD */
  effectiveEntryDate: string;
  createdAt: Date;
  fileIdModifier?: string;
  referenceCode?: string;
}

export interface NachaBuildResult {
  content: string;
  lines: string[];
  traceNumbers: Record<string, string>;
  totalCreditCents: bigint;
  totalDebitCents: bigint;
  entryAddendaCount: number;
  entryHash: string;
  batchCount: number;
  blockCount: number;
}

export class NachaFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NachaFormatError';
  }
}

/** Decimal amount string -> integer cents; refuses fractions of a cent and negatives. */
export function toCents(amount: string | number): bigint {
  const d = new Decimal(amount);
  if (d.isNegative()) throw new NachaFormatError(`Negative amount ${amount}`);
  const cents = d.times(100);
  if (!cents.isInteger()) throw new NachaFormatError(`Amount ${amount} has fractions of a cent`);
  return BigInt(cents.toFixed(0));
}

/** Left-justified, space-filled alphameric field. */
export const alpha = (value: unknown, length: number): string => nachaText(value).slice(0, length).padEnd(length, ' ');

/** Right-justified, zero-filled numeric field; overflow is an error, never a silent truncation. */
export function numeric(value: bigint | number | string, length: number, label = 'field'): string {
  const digits = String(value);
  if (!/^\d+$/.test(digits)) throw new NachaFormatError(`${label} must be numeric`);
  if (digits.length > length) throw new NachaFormatError(`${label} ${digits} exceeds ${length} digits`);
  return digits.padStart(length, '0');
}

const yymmdd = (iso: string): string => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new NachaFormatError(`Invalid date ${iso}`);
  return iso.slice(2, 4) + iso.slice(5, 7) + iso.slice(8, 10);
};

const assertLength = (record: string, kind: string): string => {
  if (record.length !== NACHA_RECORD_LENGTH) {
    throw new NachaFormatError(`${kind} record is ${record.length} characters, expected ${NACHA_RECORD_LENGTH}`);
  }
  return record;
};

const transactionCode = (accountType: 'checking' | 'savings', direction: 'credit' | 'debit'): string => {
  if (accountType === 'savings') return direction === 'credit' ? '32' : '37';
  return direction === 'credit' ? '22' : '27';
};

export function immediateOriginField(value: string): string {
  const v = value.trim();
  if (/^\d{9}$/.test(v)) return ` ${v}`;
  if (/^[0-9A-Z ]{10}$/i.test(v)) return v.toUpperCase();
  throw new NachaFormatError('immediateOrigin must be 9 digits or 10 characters');
}

interface BuiltEntry {
  record: string;
  routing8: string;
  cents: bigint;
  direction: 'credit' | 'debit';
}

export function buildNachaFile(input: NachaBuildInput): NachaBuildResult {
  const { originator } = input;
  const odfi = originator.odfiRoutingNumber;
  if (!/^\d{9}$/.test(odfi)) throw new NachaFormatError('ODFI routing number must be 9 digits');
  if (!input.entries.length) throw new NachaFormatError('A NACHA file needs at least one entry');
  const odfi8 = odfi.slice(0, 8);
  const created = input.createdAt;
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const fileDate = `${pad2(created.getUTCFullYear() % 100)}${pad2(created.getUTCMonth() + 1)}${pad2(created.getUTCDate())}`;
  const fileTime = `${pad2(created.getUTCHours())}${pad2(created.getUTCMinutes())}`;
  const modifier = (input.fileIdModifier || 'A').toUpperCase();
  if (!/^[A-Z0-9]$/.test(modifier)) throw new NachaFormatError('File ID modifier must be A-Z or 0-9');

  const lines: string[] = [];
  lines.push(assertLength(
    '1'
    + '01'
    + ` ${odfi}`
    + immediateOriginField(originator.immediateOrigin)
    + fileDate
    + fileTime
    + modifier
    + '094'
    + '10'
    + '1'
    + alpha(originator.odfiBankName, 23)
    + alpha(originator.immediateOriginName, 23)
    + alpha(input.referenceCode ?? '', 8),
    'File header',
  ));

  const traceNumbers: Record<string, string> = {};
  let traceSeq = 0;
  let fileEntryCount = 0;
  let fileHash = 0n;
  let fileCredit = 0n;
  let fileDebit = 0n;
  let batchNumber = 0;
  const effective = yymmdd(input.effectiveEntryDate);
  const companyId = alpha(originator.companyIdentification, 10);

  for (const sec of ['PPD', 'CCD'] as const) {
    const group = input.entries.filter((e) => e.secCode === sec);
    if (!group.length) continue;
    batchNumber += 1;
    const built: BuiltEntry[] = [];
    const nextTrace = (): string => {
      traceSeq += 1;
      return odfi8 + numeric(traceSeq, 7, 'trace sequence');
    };
    for (const entry of group) {
      if (!/^\d{9}$/.test(entry.routingNumber)) throw new NachaFormatError(`Entry ${entry.ref}: routing number must be 9 digits`);
      const account = String(entry.accountNumber ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (!account || account.length > 17) throw new NachaFormatError(`Entry ${entry.ref}: account number must be 1-17 characters`);
      const cents = toCents(entry.amount);
      if (cents <= 0n) throw new NachaFormatError(`Entry ${entry.ref}: amount must be positive`);
      if (cents > NACHA_MAX_ENTRY_CENTS) throw new NachaFormatError(`Entry ${entry.ref}: amount exceeds the NACHA entry limit`);
      const trace = nextTrace();
      traceNumbers[String(entry.ref)] = trace;
      built.push({
        record: assertLength(
          '6'
          + transactionCode(entry.accountType, 'credit')
          + entry.routingNumber.slice(0, 8)
          + entry.routingNumber.slice(8)
          + account.padEnd(17, ' ')
          + numeric(cents, 10, 'amount')
          + alpha(entry.receiverId, 15)
          + alpha(entry.receiverName, 22)
          + '  '
          + '0'
          + trace,
          'Entry detail',
        ),
        routing8: entry.routingNumber.slice(0, 8),
        cents,
        direction: 'credit',
      });
    }
    const batchCredit = built.reduce((sum, e) => sum + e.cents, 0n);
    if (originator.offsetAccountNumber) {
      const account = originator.offsetAccountNumber.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (!account || account.length > 17) throw new NachaFormatError('Offset account number must be 1-17 characters');
      if (batchCredit > NACHA_MAX_ENTRY_CENTS) throw new NachaFormatError('Batch total exceeds the NACHA entry limit for an offset entry');
      built.push({
        record: assertLength(
          '6'
          + transactionCode(originator.offsetAccountType ?? 'checking', 'debit')
          + odfi8
          + odfi.slice(8)
          + account.padEnd(17, ' ')
          + numeric(batchCredit, 10, 'offset amount')
          + alpha('OFFSET', 15)
          + alpha(originator.companyName, 22)
          + '  '
          + '0'
          + nextTrace(),
          'Offset entry',
        ),
        routing8: odfi8,
        cents: batchCredit,
        direction: 'debit',
      });
    }
    const serviceClass = originator.offsetAccountNumber ? '200' : '220';
    const batchDebit = built.filter((e) => e.direction === 'debit').reduce((sum, e) => sum + e.cents, 0n);
    const batchHashFull = built.reduce((sum, e) => sum + BigInt(e.routing8), 0n);
    const batchHash = numeric(batchHashFull % 10_000_000_000n, 10, 'entry hash');
    lines.push(assertLength(
      '5'
      + serviceClass
      + alpha(originator.companyName, 16)
      + ' '.repeat(20)
      + companyId
      + sec
      + alpha(originator.companyEntryDescription, 10)
      + ' '.repeat(6)
      + effective
      + '   '
      + '1'
      + odfi8
      + numeric(batchNumber, 7, 'batch number'),
      'Batch header',
    ));
    lines.push(...built.map((e) => e.record));
    lines.push(assertLength(
      '8'
      + serviceClass
      + numeric(built.length, 6, 'entry/addenda count')
      + batchHash
      + numeric(batchDebit, 12, 'batch debit total')
      + numeric(batchCredit, 12, 'batch credit total')
      + companyId
      + ' '.repeat(19)
      + ' '.repeat(6)
      + odfi8
      + numeric(batchNumber, 7, 'batch number'),
      'Batch control',
    ));
    fileEntryCount += built.length;
    fileHash += batchHashFull;
    fileCredit += batchCredit;
    fileDebit += batchDebit;
  }

  const recordsWithControl = lines.length + 1;
  const blockCount = Math.ceil(recordsWithControl / NACHA_BLOCKING_FACTOR);
  const entryHash = numeric(fileHash % 10_000_000_000n, 10, 'entry hash');
  lines.push(assertLength(
    '9'
    + numeric(batchNumber, 6, 'batch count')
    + numeric(blockCount, 6, 'block count')
    + numeric(fileEntryCount, 8, 'entry/addenda count')
    + entryHash
    + numeric(fileDebit, 12, 'file debit total')
    + numeric(fileCredit, 12, 'file credit total')
    + ' '.repeat(39),
    'File control',
  ));
  while (lines.length % NACHA_BLOCKING_FACTOR !== 0) lines.push('9'.repeat(NACHA_RECORD_LENGTH));

  return {
    content: `${lines.join('\n')}\n`,
    lines,
    traceNumbers,
    totalCreditCents: fileCredit,
    totalDebitCents: fileDebit,
    entryAddendaCount: fileEntryCount,
    entryHash,
    batchCount: batchNumber,
    blockCount,
  };
}

export const centsToDecimalString = (cents: bigint): string => {
  const s = cents.toString().padStart(3, '0');
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
};
