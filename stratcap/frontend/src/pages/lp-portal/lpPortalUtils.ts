import { apiErrorMessage, toNumber } from '../../utils/apiData';
import { pick } from '../../utils/strategy';

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);

/** Unwrap `{ success, data }` envelopes. */
export const unwrap = (payload: unknown): unknown =>
  isRow(payload) && 'success' in payload && 'data' in payload ? payload.data : payload;

/** Array from a response body: the body itself, or the first of `keys` that holds an array. */
export const listFrom = (payload: unknown, ...keys: string[]): Row[] => {
  const body = unwrap(payload);
  if (Array.isArray(body)) return body.filter(isRow);
  if (!isRow(body)) return [];
  for (const key of keys) {
    const v = body[key];
    if (Array.isArray(v)) return v.filter(isRow);
  }
  return [];
};

/** Object from a response body (the unwrapped data). */
export const recordFrom = (payload: unknown): Row | null => {
  const body = unwrap(payload);
  return isRow(body) ? body : null;
};

/** Nested object at `key`, if the API sent one. */
export const section = (record: unknown, ...keys: string[]): Row | null => {
  const v = pick(record, ...keys);
  return isRow(v) ? v : null;
};

/** Display text for an optional scalar. */
export const text = (value: unknown, fallback = '—'): string =>
  value === undefined || value === null || value === '' ? fallback : String(value);

/** Name of the fund a record belongs to. */
export const fundName = (record: unknown): string => {
  const fund = section(record, 'fund');
  return text(pick(fund, 'name') ?? pick(record, 'fundName') ?? (pick(record, 'fundId') ? `Fund #${pick(record, 'fundId')}` : undefined));
};

/** Currency of a record's fund, else the fallback. */
export const fundCurrency = (record: unknown, fallback = 'USD'): string =>
  String(pick(section(record, 'fund'), 'currency') ?? pick(record, 'currency') ?? fallback);

/** True when the value is a number-like amount the API sent (not a blank). */
export const hasValue = (value: unknown): boolean => value !== undefined && value !== null && value !== '';

/** Sum a field across rows. */
export const sumOf = (rows: Row[], ...keys: string[]) => rows.reduce((acc, r) => acc + toNumber(pick(r, ...keys)), 0);

/** Save a Blob to the user's disk. */
export const saveBlob = (blob: Blob, filename: string) => {
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(url);
};

/** Server error text from a blob response (downloads use responseType: 'blob'). */
export const blobErrorMessage = async (err: unknown, fallback: string): Promise<string> => {
  const data = (err as { response?: { data?: unknown } })?.response?.data;
  if (data instanceof Blob) {
    try {
      const parsed = JSON.parse(await data.text());
      return parsed.error || parsed.message || fallback;
    } catch {
      return fallback;
    }
  }
  return apiErrorMessage(err, fallback);
};

/** Filename from a Content-Disposition header, else the fallback. */
export const filenameFrom = (headers: unknown, fallback: string): string => {
  const disposition = String(pick(headers, 'content-disposition', 'Content-Disposition') ?? '');
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  return match ? decodeURIComponent(match[1]) : fallback;
};
