import { XMLParser } from 'fast-xml-parser';
import { Decimal } from 'decimal.js';
import { FetchContext, FxFeedValidationError, FxRateProvider, RateSnapshot } from './types';
import { assertCurrencyCode, assertSaneRateDate, assertSnapshot, fetchText, parseRateText } from './validation';

/** Currencies the ECB reference set has published continuously; their absence means a broken payload. */
const ECB_REQUIRED = ['USD', 'GBP', 'JPY', 'CHF'];
const ECB_MIN_CURRENCIES = 10;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  removeNSPrefix: true,
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: false,
});

const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/**
 * Parse the ECB daily reference-rate XML (EUR-anchored). The rate date is the `time` attribute
 * of the day Cube: the ECB publishes only on TARGET business days, so on weekends and holidays the
 * feed still carries the previous business day and that is the date we store.
 */
export function parseEcbXml(xml: string, ctx: Pick<FetchContext, 'now' | 'maxRateAgeDays'>): RateSnapshot {
  if (typeof xml !== 'string' || !xml.includes('Cube')) {
    throw new FxFeedValidationError('ECB payload is not the eurofxref XML');
  }
  let doc: any;
  try {
    doc = parser.parse(xml, true);
  } catch (error: any) {
    throw new FxFeedValidationError(`ECB payload is not valid XML: ${String(error?.message || error).slice(0, 120)}`);
  }
  const outer = doc?.Envelope?.Cube;
  const days = asArray(outer?.Cube);
  if (days.length !== 1) {
    throw new FxFeedValidationError(`ECB payload must contain exactly one day of rates, found ${days.length}`);
  }
  const day = days[0];
  const rateDate = assertSaneRateDate(day?.time, ctx.now, ctx.maxRateAgeDays);

  const rates: Record<string, Decimal> = {};
  for (const entry of asArray<any>(day?.Cube)) {
    const currency = assertCurrencyCode(entry?.currency);
    if (currency === 'EUR') {
      throw new FxFeedValidationError('ECB payload quotes EUR against itself');
    }
    if (rates[currency]) {
      throw new FxFeedValidationError(`ECB payload lists ${currency} twice`);
    }
    rates[currency] = parseRateText(entry?.rate, currency);
  }

  return assertSnapshot(
    { provider: 'ecb', anchorCurrency: 'EUR', rateDate, rates },
    { required: ECB_REQUIRED, minCount: ECB_MIN_CURRENCIES }
  );
}

export class EcbProvider implements FxRateProvider {
  readonly id = 'ecb';
  readonly label = 'European Central Bank reference rates';
  readonly anchorCurrency = 'EUR';

  constructor(private readonly url: string) {}

  isConfigured(): boolean {
    return true;
  }

  async fetchSnapshot(ctx: FetchContext): Promise<RateSnapshot> {
    const xml = await fetchText(this.url, ctx.timeoutMs, 'ECB feed');
    return parseEcbXml(xml, ctx);
  }
}
