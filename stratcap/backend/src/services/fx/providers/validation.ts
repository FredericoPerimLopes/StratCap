import { Decimal } from 'decimal.js';
import { FxFeedFetchError, FxFeedValidationError, RateSnapshot } from './types';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const RATE_TEXT_RE = /^\d+(\.\d+)?$/;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** Feed rates are stored at the FXRates column precision. */
export const FEED_RATE_DECIMALS = 8;

export function parseRateText(raw: unknown, currency: string): Decimal {
  const text = typeof raw === 'number' ? String(raw) : String(raw ?? '').trim();
  if (!RATE_TEXT_RE.test(text)) {
    throw new FxFeedValidationError(`Rate for ${currency} is not a plain positive number: "${String(raw).slice(0, 40)}"`);
  }
  const value = new Decimal(text);
  if (!value.isFinite() || value.lte(0)) {
    throw new FxFeedValidationError(`Rate for ${currency} must be positive and finite`);
  }
  return value;
}

export function assertCurrencyCode(raw: unknown): string {
  const code = String(raw ?? '').trim();
  if (!CURRENCY_RE.test(code)) {
    throw new FxFeedValidationError(`Invalid currency code "${code.slice(0, 10)}"`);
  }
  return code;
}

const toUtcDay = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

/** Rejects malformed dates, dates in the future (beyond one day of clock skew) and stale dates. */
export function assertSaneRateDate(raw: unknown, now: Date, maxAgeDays: number): string {
  const text = String(raw ?? '').trim();
  if (!ISO_DATE_RE.test(text)) {
    throw new FxFeedValidationError(`Rate date "${text.slice(0, 20)}" is not YYYY-MM-DD`);
  }
  const parsed = new Date(`${text}T00:00:00Z`);
  if (isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw new FxFeedValidationError(`Rate date "${text}" is not a real calendar date`);
  }
  const ageDays = Math.round((toUtcDay(now) - parsed.getTime()) / 86400000);
  if (ageDays < -1) {
    throw new FxFeedValidationError(`Rate date ${text} is in the future`);
  }
  if (ageDays > maxAgeDays) {
    throw new FxFeedValidationError(`Rate date ${text} is ${ageDays} days old (max ${maxAgeDays})`);
  }
  return text;
}

/** Final whole-snapshot checks shared by every provider. */
export function assertSnapshot(
  snapshot: RateSnapshot,
  expected: { required: string[]; minCount: number }
): RateSnapshot {
  const codes = Object.keys(snapshot.rates);
  if (codes.length < expected.minCount) {
    throw new FxFeedValidationError(
      `${snapshot.provider} returned ${codes.length} currencies, expected at least ${expected.minCount}`
    );
  }
  const missing = expected.required.filter(c => c !== snapshot.anchorCurrency && !snapshot.rates[c]);
  if (missing.length > 0) {
    throw new FxFeedValidationError(`${snapshot.provider} payload lacks expected currencies: ${missing.join(', ')}`);
  }
  return snapshot;
}

export interface DerivedRate {
  baseCurrency: string;
  quoteCurrency: string;
  rate: string;
}

/**
 * Cross every requested base against every requested quote through the provider's anchor
 * (rate(B/Q) = units of Q per anchor / units of B per anchor), computed at full Decimal precision
 * and rounded half-up once to FEED_RATE_DECIMALS. Throws if a requested currency is not offered,
 * so a partial batch is never stored.
 */
export function deriveCrossRates(snapshot: RateSnapshot, bases: string[], quotes: string[]): DerivedRate[] {
  const unitsPerAnchor = (c: string): Decimal | undefined =>
    c === snapshot.anchorCurrency ? new Decimal(1) : snapshot.rates[c];

  const missing = Array.from(new Set([...bases, ...quotes])).filter(c => !unitsPerAnchor(c));
  if (missing.length > 0) {
    throw new FxFeedValidationError(
      `${snapshot.provider} does not publish requested currencies: ${missing.join(', ')}`
    );
  }

  const out: DerivedRate[] = [];
  for (const base of bases) {
    for (const quote of quotes) {
      if (base === quote) continue;
      const rate = unitsPerAnchor(quote)!
        .div(unitsPerAnchor(base)!)
        .toDecimalPlaces(FEED_RATE_DECIMALS, Decimal.ROUND_HALF_UP);
      if (rate.lte(0)) {
        throw new FxFeedValidationError(`${base}/${quote} rounds to zero at ${FEED_RATE_DECIMALS} decimals`);
      }
      out.push({ baseCurrency: base, quoteCurrency: quote, rate: rate.toFixed(FEED_RATE_DECIMALS) });
    }
  }
  return out;
}

/** GET with a hard timeout and body cap. The URL is never put in error messages (it may carry an API key). */
export async function fetchText(url: string, timeoutMs: number, label: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: '*/*', 'User-Agent': 'stratcap-fx-feed' } });
    if (!res.ok) {
      throw new FxFeedFetchError(`${label} responded HTTP ${res.status}`);
    }
    const body = await res.text();
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      throw new FxFeedValidationError(`${label} response exceeds ${MAX_BODY_BYTES} bytes`);
    }
    return body;
  } catch (error: any) {
    if (error instanceof FxFeedFetchError || error instanceof FxFeedValidationError) throw error;
    if (error?.name === 'AbortError') {
      throw new FxFeedFetchError(`${label} request timed out after ${timeoutMs} ms`);
    }
    const cause = error?.cause?.code || error?.cause?.message || error?.message || 'unknown error';
    throw new FxFeedFetchError(`${label} request failed: ${cause}`);
  } finally {
    clearTimeout(timer);
  }
}
