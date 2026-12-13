import { FxFeedConfig } from '../fxFeedConfig';
import { EcbProvider } from './EcbProvider';
import { OpenExchangeRatesProvider } from './OpenExchangeRatesProvider';
import { FxRateProvider } from './types';

export * from './types';
export { parseEcbXml } from './EcbProvider';
export { parseOxrJson } from './OpenExchangeRatesProvider';
export { deriveCrossRates, FEED_RATE_DECIMALS } from './validation';
export type { DerivedRate } from './validation';

export const FX_FEED_PROVIDER_IDS = ['ecb', 'openexchangerates'] as const;

export function buildProviders(config: FxFeedConfig): Record<string, FxRateProvider> {
  return {
    ecb: new EcbProvider(config.ecbUrl),
    openexchangerates: new OpenExchangeRatesProvider(config.oxrUrl, config.oxrAppId),
  };
}

export function isFeedSource(source: string | null | undefined): boolean {
  return (FX_FEED_PROVIDER_IDS as readonly string[]).includes(String(source || ''));
}
