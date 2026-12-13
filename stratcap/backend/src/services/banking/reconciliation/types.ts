export class ReconciliationError extends Error {
  constructor(message: string, readonly statusCode = 400, readonly details?: unknown) {
    super(message);
    this.name = 'ReconciliationError';
  }
}

export interface ParsedStatementLine {
  bookingDate: string; // YYYY-MM-DD
  valueDate?: string | null;
  /** Positive 2dp string. */
  amount: string;
  direction: 'credit' | 'debit';
  currency: string;
  endToEndId?: string | null;
  bankReference?: string | null;
  reference?: string | null;
  remittanceInfo?: string | null;
  counterpartyName?: string | null;
  counterpartyAccountLast4?: string | null;
  isReversal?: boolean;
  rawData?: Record<string, unknown>;
}

export interface ParsedStatement {
  statementIdentifier: string;
  /** Account identifier as found in the file (IBAN or other id); used only to check it is the right account. */
  accountIdentifier?: string | null;
  currency: string;
  fromDate?: string | null;
  toDate?: string | null;
  openingBalance?: string | null;
  closingBalance?: string | null;
  lines: ParsedStatementLine[];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function assertIsoDate(value: string, label: string): string {
  if (!ISO_DATE.test(value)) throw new ReconciliationError(`${label}: invalid date "${value}"`);
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw new ReconciliationError(`${label}: invalid date "${value}"`);
  }
  return value;
}

export const clip = (value: unknown, max: number): string | null => {
  if (value === null || value === undefined) return null;
  const s = String(value).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};

export const last4 = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const s = String(value).replace(/[^A-Za-z0-9]/g, '');
  return s ? s.slice(-4) : null;
};
