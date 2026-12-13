import { Decimal } from 'decimal.js';
import { FetchContext, FxFeedValidationError, FxRateProvider, RateSnapshot } from './types';
import { assertCurrencyCode, assertSaneRateDate, assertSnapshot, fetchText, parseRateText } from './validation';

const OXR_REQUIRED = ['EUR', 'GBP', 'JPY', 'CHF'];
const OXR_MIN_CURRENCIES = 20;

/**
 * Parse an Open Exchange Rates `latest.json` payload (USD-anchored on the free plan).
 * The rate date is the UTC calendar date of the payload `timestamp`, not the fetch time.
 * JSON numbers are read through their shortest round-trip string (OXR quotes at most 6 decimals,
 * well inside double precision), then handled as Decimal.
 */
export function parseOxrJson(text: string, ctx: Pick<FetchContext, 'now' | 'maxRateAgeDays'>): RateSnapshot {
  let doc: any;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new FxFeedValidationError('Open Exchange Rates payload is not valid JSON');
  }
  if (!doc || typeof doc !== 'object') {
    throw new FxFeedValidationError('Open Exchange Rates payload is not an object');
  }
  if (doc.error) {
    throw new FxFeedValidationError(`Open Exchange Rates error: ${String(doc.message || doc.description || 'unknown').slice(0, 120)}`);
  }
  if (doc.base !== 'USD') {
    throw new FxFeedValidationError(`Open Exchange Rates base must be USD, got "${String(doc.base).slice(0, 10)}"`);
  }
  if (!Number.isInteger(doc.timestamp) || doc.timestamp <= 0) {
    throw new FxFeedValidationError('Open Exchange Rates payload has no valid timestamp');
  }
  const rateDate = assertSaneRateDate(new Date(doc.timestamp * 1000).toISOString().slice(0, 10), ctx.now, ctx.maxRateAgeDays);
  if (!doc.rates || typeof doc.rates !== 'object' || Array.isArray(doc.rates)) {
    throw new FxFeedValidationError('Open Exchange Rates payload has no rates object');
  }

  const rates: Record<string, Decimal> = {};
  for (const [rawCode, rawRate] of Object.entries(doc.rates)) {
    const currency = assertCurrencyCode(rawCode);
    if (currency === 'USD') {
      if (!new Decimal(String(rawRate)).equals(1)) {
        throw new FxFeedValidationError('Open Exchange Rates USD/USD is not 1');
      }
      continue;
    }
    if (typeof rawRate !== 'number' && typeof rawRate !== 'string') {
      throw new FxFeedValidationError(`Rate for ${currency} is not numeric`);
    }
    rates[currency] = parseRateText(rawRate, currency);
  }

  return assertSnapshot(
    { provider: 'openexchangerates', anchorCurrency: 'USD', rateDate, rates },
    { required: OXR_REQUIRED, minCount: OXR_MIN_CURRENCIES }
  );
}

export class OpenExchangeRatesProvider implements FxRateProvider {
  readonly id = 'openexchangerates';
  readonly label = 'Open Exchange Rates';
  readonly anchorCurrency = 'USD';

  constructor(private readonly url: string, private readonly appId: string | null) {}

  isConfigured(): boolean {
    return Boolean(this.appId);
  }

  async fetchSnapshot(ctx: FetchContext): Promise<RateSnapshot> {
    if (!this.appId) {
      throw new FxFeedValidationError('OPENEXCHANGERATES_APP_ID is not set');
    }
    const sep = this.url.includes('?') ? '&' : '?';
    const body = await fetchText(`${this.url}${sep}app_id=${encodeURIComponent(this.appId)}`, ctx.timeoutMs, 'Open Exchange Rates');
    return parseOxrJson(body, ctx);
  }
}
