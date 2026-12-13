import logger from '../../utils/logger';

export const DEFAULT_ECB_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
export const DEFAULT_OXR_URL = 'https://openexchangerates.org/api/latest.json';

export interface FxFeedConfig {
  enabled: boolean;
  provider: string;
  intervalMinutes: number;
  currencies: string[];
  baseCurrencies: string[];
  timeoutMs: number;
  maxRateAgeDays: number;
  ecbUrl: string;
  oxrUrl: string;
  oxrAppId: string | null;
}

const warned = new Set<string>();
const warnOnce = (key: string, message: string) => {
  if (warned.has(key)) return;
  warned.add(key);
  logger.warn(message);
};

const intEnv = (name: string, fallback: number, min: number, max: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    warnOnce(name, `${name}="${raw}" is invalid (integer ${min}-${max} expected); using ${fallback}`);
    return fallback;
  }
  return n;
};

const currencyListEnv = (name: string, fallback: string[]): string[] => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const list = Array.from(new Set(raw.split(',').map(c => c.trim().toUpperCase()).filter(Boolean)));
  const bad = list.filter(c => !/^[A-Z]{3}$/.test(c));
  if (bad.length > 0 || list.length === 0) {
    warnOnce(name, `${name}="${raw}" contains invalid currency codes (${bad.join(', ')}); using ${fallback.join(',')}`);
    return fallback;
  }
  return list;
};

/** Read on every call so tests and operators can change env without a restart of the module graph. */
export function getFxFeedConfig(): FxFeedConfig {
  const appId = (process.env.OPENEXCHANGERATES_APP_ID || '').trim();
  return {
    enabled: process.env.FX_FEED_ENABLED === 'true',
    provider: (process.env.FX_FEED_PROVIDER || 'ecb').trim().toLowerCase(),
    intervalMinutes: intEnv('FX_FEED_INTERVAL_MINUTES', 240, 5, 10080),
    currencies: currencyListEnv('FX_FEED_CURRENCIES', ['USD', 'EUR', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD']),
    baseCurrencies: currencyListEnv('FX_FEED_BASE_CURRENCIES', ['USD', 'EUR', 'GBP']),
    timeoutMs: intEnv('FX_FEED_TIMEOUT_MS', 15000, 1000, 120000),
    maxRateAgeDays: intEnv('FX_FEED_MAX_RATE_AGE_DAYS', 7, 1, 60),
    ecbUrl: (process.env.FX_FEED_ECB_URL || DEFAULT_ECB_URL).trim(),
    oxrUrl: (process.env.FX_FEED_OXR_URL || DEFAULT_OXR_URL).trim(),
    oxrAppId: appId || null,
  };
}

export function getRevaluationMaxRateAgeDays(): number {
  return intEnv('FX_REVALUATION_MAX_RATE_AGE_DAYS', 5, 0, 60);
}
