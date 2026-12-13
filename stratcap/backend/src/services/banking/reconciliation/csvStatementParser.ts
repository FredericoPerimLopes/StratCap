import { Decimal } from 'decimal.js';
import type { CsvColumnMapping } from '../../../models/BankStatementMapping';
import { ParsedStatement, ParsedStatementLine, ReconciliationError, assertIsoDate, clip } from './types';

export const SUPPORTED_DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD.MM.YYYY', 'DD-MM-YYYY', 'MM-DD-YYYY', 'YYYYMMDD'] as const;
const MAX_ROWS = 50_000;

/** RFC 4180 reader: quoted fields, doubled quotes, delimiters and newlines inside quotes, CRLF. */
export function parseCsvRows(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (rows.length > MAX_ROWS) throw new ReconciliationError(`CSV has more than ${MAX_ROWS} rows`);
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new ReconciliationError('CSV has an unterminated quoted field');
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export function parseDate(raw: string, format: string): string {
  const v = raw.trim();
  let y: string, m: string, d: string;
  const parts = (re: RegExp) => {
    const match = v.match(re);
    if (!match) throw new ReconciliationError(`Date "${raw}" does not match format ${format}`);
    return match;
  };
  switch (format) {
    case 'YYYY-MM-DD': {
      const p = parts(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
      [y, m, d] = [p[1], p[2], p[3]];
      break;
    }
    case 'DD/MM/YYYY':
    case 'DD.MM.YYYY':
    case 'DD-MM-YYYY': {
      const p = parts(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
      [d, m, y] = [p[1], p[2], p[3]];
      break;
    }
    case 'MM/DD/YYYY':
    case 'MM-DD-YYYY': {
      const p = parts(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
      [m, d, y] = [p[1], p[2], p[3]];
      break;
    }
    case 'YYYYMMDD': {
      const p = parts(/^(\d{4})(\d{2})(\d{2})$/);
      [y, m, d] = [p[1], p[2], p[3]];
      break;
    }
    default:
      throw new ReconciliationError(`Unsupported date format ${format}; use one of ${SUPPORTED_DATE_FORMATS.join(', ')}`);
  }
  return assertIsoDate(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`, 'date');
}

/**
 * Reads bank amount text: currency symbols, thousands separators, "(1,234.00)" and "1234.00-"
 * negatives, and a decimal comma when the mapping says so. Returns a signed Decimal.
 */
export function parseAmount(raw: string, decimalSeparator: '.' | ',' = '.'): Decimal | null {
  let v = String(raw ?? '').trim();
  if (!v) return null;
  let negative = false;
  if (/^\(.*\)$/.test(v)) {
    negative = true;
    v = v.slice(1, -1);
  }
  if (/-$/.test(v)) {
    negative = !negative;
    v = v.slice(0, -1);
  }
  v = v.replace(/[^\d.,+-]/g, '');
  if (v.startsWith('-')) {
    negative = !negative;
    v = v.slice(1);
  } else if (v.startsWith('+')) {
    v = v.slice(1);
  }
  v = decimalSeparator === ',' ? v.replace(/\./g, '').replace(',', '.') : v.replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(v)) throw new ReconciliationError(`Amount "${raw}" is not a number`);
  const n = new Decimal(v);
  return negative ? n.negated() : n;
}

function resolveColumn(spec: string | number | undefined, header: string[] | null, label: string, required: boolean): number | null {
  if (spec === undefined || spec === null || spec === '') {
    if (required) throw new ReconciliationError(`CSV mapping is missing the ${label} column`);
    return null;
  }
  if (typeof spec === 'number' || /^\d+$/.test(String(spec))) return Number(spec);
  if (!header) throw new ReconciliationError(`CSV mapping names column "${spec}" but the mapping says the file has no header row`);
  const wanted = String(spec).trim().toLowerCase();
  const idx = header.findIndex((h) => h.trim().toLowerCase() === wanted);
  if (idx < 0) {
    if (required) throw new ReconciliationError(`Column "${spec}" (${label}) not found in the CSV header`);
    return null;
  }
  return idx;
}

export function validateCsvMapping(mapping: CsvColumnMapping): void {
  if (!mapping || typeof mapping !== 'object' || !mapping.columns) throw new ReconciliationError('CSV mapping with columns is required');
  const c = mapping.columns;
  if (c.bookingDate === undefined) throw new ReconciliationError('CSV mapping needs a bookingDate column');
  const hasAmount = c.amount !== undefined && c.amount !== '';
  const hasSplit = c.debit !== undefined && c.credit !== undefined;
  if (!hasAmount && !hasSplit) throw new ReconciliationError('CSV mapping needs either an amount column or both debit and credit columns');
  if (mapping.dateFormat && !(SUPPORTED_DATE_FORMATS as readonly string[]).includes(mapping.dateFormat)) {
    throw new ReconciliationError(`Unsupported date format ${mapping.dateFormat}`);
  }
}

export function parseCsvStatement(
  text: string,
  mapping: CsvColumnMapping,
  defaults: { currency: string; statementIdentifier: string },
): ParsedStatement {
  validateCsvMapping(mapping);
  const delimiter = mapping.delimiter && mapping.delimiter.length === 1 ? mapping.delimiter : ',';
  const allRows = parseCsvRows(text, delimiter).slice(Math.max(0, Number(mapping.skipRows) || 0));
  const hasHeader = mapping.hasHeader !== false;
  const header = hasHeader ? allRows[0] || [] : null;
  const rows = hasHeader ? allRows.slice(1) : allRows;
  const dateFormat = mapping.dateFormat || 'YYYY-MM-DD';
  const dec = mapping.decimalSeparator === ',' ? ',' : '.';
  const c = mapping.columns;
  const col = {
    bookingDate: resolveColumn(c.bookingDate, header, 'bookingDate', true)!,
    valueDate: resolveColumn(c.valueDate, header, 'valueDate', false),
    amount: resolveColumn(c.amount, header, 'amount', false),
    debit: resolveColumn(c.debit, header, 'debit', false),
    credit: resolveColumn(c.credit, header, 'credit', false),
    indicator: resolveColumn(c.creditDebitIndicator, header, 'creditDebitIndicator', false),
    currency: resolveColumn(c.currency, header, 'currency', false),
    reference: resolveColumn(c.reference, header, 'reference', false),
    description: resolveColumn(c.description, header, 'description', false),
    counterparty: resolveColumn(c.counterparty, header, 'counterparty', false),
    endToEndId: resolveColumn(c.endToEndId, header, 'endToEndId', false),
    bankReference: resolveColumn(c.bankReference, header, 'bankReference', false),
  };
  if (col.amount === null && (col.debit === null || col.credit === null)) {
    throw new ReconciliationError('Amount column (or debit and credit columns) not found in the CSV');
  }
  const cell = (row: string[], idx: number | null) => (idx === null ? '' : (row[idx] ?? '').trim());
  const defaultCurrency = (mapping.defaultCurrency || defaults.currency || '').toUpperCase();

  const lines: ParsedStatementLine[] = [];
  rows.forEach((row, i) => {
    const rowNo = i + 1 + (hasHeader ? 1 : 0) + (Number(mapping.skipRows) || 0);
    try {
      const rawDate = cell(row, col.bookingDate);
      if (!rawDate) return; // trailer / total rows without a date are skipped
      let signed: Decimal | null;
      if (col.amount !== null) {
        signed = parseAmount(cell(row, col.amount), dec);
        if (signed && col.indicator !== null) {
          const ind = cell(row, col.indicator).toUpperCase();
          if (/^(D|DR|DBIT|DEBIT)$/.test(ind)) signed = signed.abs().negated();
          else if (/^(C|CR|CRDT|CREDIT)$/.test(ind)) signed = signed.abs();
        } else if (signed && mapping.amountSign === 'debit_positive') {
          signed = signed.negated();
        }
      } else {
        const debit = parseAmount(cell(row, col.debit), dec);
        const credit = parseAmount(cell(row, col.credit), dec);
        signed = (credit ? credit.abs() : new Decimal(0)).minus(debit ? debit.abs() : 0);
      }
      if (!signed || signed.isZero()) return;
      const currency = (cell(row, col.currency) || defaultCurrency).toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) throw new ReconciliationError(`currency "${currency}" is not an ISO code`);
      const valueRaw = cell(row, col.valueDate);
      lines.push({
        bookingDate: parseDate(rawDate, dateFormat),
        valueDate: valueRaw ? parseDate(valueRaw, dateFormat) : null,
        amount: signed.abs().toDecimalPlaces(2).toFixed(2),
        direction: signed.isPositive() ? 'credit' : 'debit',
        currency,
        endToEndId: clip(cell(row, col.endToEndId), 35),
        bankReference: clip(cell(row, col.bankReference), 140),
        reference: clip(cell(row, col.reference), 140),
        remittanceInfo: clip(cell(row, col.description), 1000),
        counterpartyName: clip(cell(row, col.counterparty), 140),
        rawData: { row: rowNo },
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ReconciliationError(`CSV row ${rowNo}: ${msg}`);
    }
  });

  const dates = lines.map((l) => l.bookingDate).sort();
  return {
    statementIdentifier: defaults.statementIdentifier,
    currency: defaultCurrency || lines[0]?.currency || 'USD',
    fromDate: dates[0] ?? null,
    toDate: dates[dates.length - 1] ?? null,
    lines,
  };
}

