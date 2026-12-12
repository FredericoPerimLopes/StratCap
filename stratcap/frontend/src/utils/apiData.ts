/**
 * Helpers for reading StratCap API responses.
 *
 * Backend list endpoints are not uniform: some return `{ data: [...] }`,
 * others `{ data: { funds: [...], pagination } }` or `{ activities: [...] }`.
 * These helpers normalise them so pages render whatever the API returns.
 */

const LIST_KEYS = [
  'items',
  'rows',
  'results',
  'funds',
  'fundFamilies',
  'investors',
  'commitments',
  'transactions',
  'activities',
  'calculations',
  'facilities',
  'creditFacilities',
  'accounts',
  'entries',
  'journalEntries',
  'investorClasses',
  'classes',
  'allocations',
  'drawdowns',
  'paydowns',
];

/** Extract an array from an axios response body (or any nested payload). */
export const asList = <T = any>(payload: any): T[] => {
  if (Array.isArray(payload)) return payload as T[];
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload.data)) return payload.data as T[];
  for (const key of LIST_KEYS) {
    if (Array.isArray(payload[key])) return payload[key] as T[];
  }
  if (payload.data && typeof payload.data === 'object') return asList<T>(payload.data);
  return [];
};

/** Extract the single record from an axios response body. */
export const asRecord = <T = any>(payload: any): T | null => {
  if (!payload || typeof payload !== 'object') return null;
  if ('success' in payload && 'data' in payload) return (payload.data ?? null) as T | null;
  if ('data' in payload && payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
    return payload.data as T;
  }
  return payload as T;
};

/** Parse a decimal string / number safely, returning 0 for blanks and NaN. */
export const toNumber = (value: unknown): number => {
  if (value === null || value === undefined || value === '') return 0;
  const n = typeof value === 'number' ? value : parseFloat(String(value));
  return Number.isFinite(n) ? n : 0;
};

export const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD', 'SGD'] as const;

/** Format money in the given ISO currency, falling back to USD on bad codes. */
export const formatMoney = (
  value: unknown,
  currency: string = 'USD',
  options: { compact?: boolean } = {}
): string => {
  const amount = toNumber(value);
  const fmt = (code: string) =>
    new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
      notation: options.compact ? 'compact' : 'standard',
      maximumFractionDigits: options.compact ? 1 : code === 'JPY' ? 0 : 2,
    }).format(amount);
  try {
    return fmt(currency || 'USD');
  } catch {
    return fmt('USD');
  }
};

/** Convert a stored decimal rate (0.02) to a percent string for inputs (2). */
export const rateToPercent = (rate: unknown): string => {
  if (rate === null || rate === undefined || rate === '') return '';
  const n = toNumber(rate);
  return String(parseFloat((n * 100).toFixed(6)));
};

/** Convert a percent input (2 / "2.0") to the decimal string the API stores ("0.02"). */
export const percentToRate = (percent: unknown): string => {
  const n = toNumber(percent);
  return String(parseFloat((n / 100).toFixed(8)));
};

/** Format a stored decimal rate (0.08) as "8.00%". */
export const formatRate = (rate: unknown, decimals = 2): string =>
  `${(toNumber(rate) * 100).toFixed(decimals)}%`;

/** Format an MM-DD fiscal year end as "Dec 31". */
export const formatFiscalYearEnd = (value?: string | null): string => {
  if (!value) return '—';
  const match = /^(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (month < 1 || month > 12) return value;
  return `${names[month - 1]} ${day}`;
};

/** Format an ISO date/datetime as a short readable date. */
export const formatDateShort = (value?: string | Date | null): string => {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
};

/** Today's date as YYYY-MM-DD. */
export const todayISO = (): string => new Date().toISOString().split('T')[0];

/** Pull a human-readable message out of an axios error. */
export const apiErrorMessage = (error: any, fallback = 'Request failed'): string => {
  const data = error?.response?.data;
  if (data) {
    if (typeof data === 'string') return data;
    if (Array.isArray(data.errors) && data.errors.length) {
      return data.errors.map((e: any) => e.msg || e.message || String(e)).join(', ');
    }
    if (data.message) return data.details ? `${data.message}: ${data.details}` : data.message;
    if (data.error) {
      const err = typeof data.error === 'string' ? data.error : data.error.message;
      return data.details ? `${err}: ${data.details}` : err;
    }
  }
  return error?.message || fallback;
};

/** Remove keys whose value is '', null or undefined (optional fields the API rejects when blank). */
export const stripEmpty = <T extends Record<string, any>>(obj: T): Partial<T> => {
  const out: Record<string, any> = {};
  Object.entries(obj).forEach(([k, v]) => {
    if (v === '' || v === null || v === undefined) return;
    out[k] = typeof v === 'string' ? v.trim() : v;
  });
  return out as Partial<T>;
};
