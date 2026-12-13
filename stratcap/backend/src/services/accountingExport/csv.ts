/**
 * CSV writing for accounting import files: RFC 4180 quoting plus spreadsheet formula-injection
 * protection. Text cells that a spreadsheet would evaluate (leading = + - @, tab, CR) get a leading
 * apostrophe; numeric cells we generate ourselves are written as-is so negative amounts stay numbers.
 */

export interface NumericCell {
  num: string;
}

export type Cell = string | number | null | undefined | NumericCell;

export const num = (value: string): NumericCell => ({ num: value });

const FORMULA_START = /^[=+\-@\t\r]/;

export function neutralizeFormula(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

export function escapeCsvField(value: string): string {
  return /[",\r\n]/.test(value) || /^\s|\s$/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function cellText(cell: Cell): string {
  if (cell === null || cell === undefined) return '';
  if (typeof cell === 'object') {
    if (!/^-?\d+(\.\d+)?$/.test(cell.num)) throw new Error(`Numeric cell "${cell.num}" is not a plain number`);
    return cell.num;
  }
  // eslint-disable-next-line no-control-regex
  const text = String(cell).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  return neutralizeFormula(text);
}

export function toCsv(header: string[], rows: Cell[][]): string {
  const lines = [header.map(escapeCsvField).join(',')];
  for (const row of rows) {
    if (row.length !== header.length) throw new Error(`CSV row has ${row.length} cells, header has ${header.length}`);
    lines.push(row.map((c) => escapeCsvField(cellText(c))).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function formatDate(isoDate: string, format: string): string {
  const [y, m, d] = isoDate.slice(0, 10).split('-');
  switch (format) {
    case 'MM/DD/YYYY':
      return `${m}/${d}/${y}`;
    case 'DD/MM/YYYY':
      return `${d}/${m}/${y}`;
    case 'YYYY-MM-DD':
      return `${y}-${m}-${d}`;
    default:
      throw new Error(`Unsupported date format ${format}`);
  }
}

export const EXPORT_DATE_FORMATS = ['MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'] as const;
