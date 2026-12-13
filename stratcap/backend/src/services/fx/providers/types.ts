import { Decimal } from 'decimal.js';

/**
 * A validated snapshot from one provider: `rates[C]` is the number of units of C per one unit of
 * `anchorCurrency` on `rateDate` (the date the provider says the rates are for, never the fetch date).
 */
export interface RateSnapshot {
  provider: string;
  anchorCurrency: string;
  rateDate: string;
  rates: Record<string, Decimal>;
}

export interface FetchContext {
  timeoutMs: number;
  now: Date;
  maxRateAgeDays: number;
}

export interface FxRateProvider {
  readonly id: string;
  readonly label: string;
  readonly anchorCurrency: string;
  isConfigured(): boolean;
  fetchSnapshot(ctx: FetchContext): Promise<RateSnapshot>;
}

/** The provider answered, but with something we refuse to store. The whole batch is rejected. */
export class FxFeedValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FxFeedValidationError';
  }
}

/** Network / HTTP level failure (timeout, DNS, non-2xx). */
export class FxFeedFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FxFeedFetchError';
  }
}
