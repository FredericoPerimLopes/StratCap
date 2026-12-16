import type { ApiFailure, ApiSuccess } from '../types/api';

/**
 * Readers for StratCap API responses. Every JSON answer is `{ success: true, data }` or
 * `{ success: false, error }` (see backend/src/utils/respond.ts), so nothing here guesses.
 */

const describe = (value: unknown): string => {
  if (Array.isArray(value)) return 'a list';
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'object') return `an object with ${Object.keys(value).join(', ') || 'no fields'}`;
  return `a ${typeof value}`;
};

/** The `data` of a successful response body (`response.data` in axios). */
export const dataOf = <T = any>(body: unknown): T => {
  if (!body || typeof body !== 'object' || (body as ApiSuccess<T>).success !== true || !('data' in body)) {
    throw new Error(`Expected { success: true, data } from the server, got ${describe(body)}`);
  }
  return (body as ApiSuccess<T>).data;
};

/** The rows of a list response. A list endpoint puts its rows in `data` itself. */
export const rowsOf = <T = any>(body: unknown): T[] => {
  const data = dataOf<unknown>(body);
  if (!Array.isArray(data)) {
    throw new Error(`Expected a list in data, got ${describe(data)}. Read the field you need with dataOf.`);
  }
  return data as T[];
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

/** The message of a failed request: the server's `error`, with its details when they are text. */
export const apiErrorMessage = (error: any, fallback = 'Request failed'): string => {
  const body: Partial<ApiFailure> | string | undefined = error?.response?.data;
  if (typeof body === 'string' && body) return body;
  if (body && typeof body === 'object' && typeof body.error === 'string') {
    const { details } = body;
    if (typeof details === 'string' && details) return `${body.error}: ${details}`;
    // Field-by-field validation failures arrive as a list of { msg } or { message }.
    if (Array.isArray(details) && details.length) {
      return `${body.error}: ${details.map((d: any) => d?.msg || d?.message || String(d)).join(', ')}`;
    }
    return body.error;
  }
  return error?.message || fallback;
};

/** What a failed request says beyond its message (`details` in the body), when it says anything. */
export const apiErrorDetails = <T = unknown>(error: unknown): T | undefined =>
  (error as { response?: { data?: Partial<ApiFailure> } })?.response?.data?.details as T | undefined;

/** The message of a failed download. Its body arrives as a Blob, because the request asked for one. */
export const blobErrorMessage = async (error: unknown, fallback: string): Promise<string> => {
  const body = (error as { response?: { data?: unknown } })?.response?.data;
  if (!(body instanceof Blob)) return apiErrorMessage(error, fallback);
  try {
    return apiErrorMessage({ response: { data: JSON.parse(await body.text()) } }, fallback);
  } catch {
    return fallback;
  }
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
