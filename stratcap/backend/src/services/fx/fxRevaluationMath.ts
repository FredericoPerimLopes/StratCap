import { Decimal } from 'decimal.js';

/**
 * Pure period-end FX remeasurement arithmetic (ASC 830-20 / IAS 21.23: monetary items in a foreign
 * currency are remeasured at the closing rate, the difference to their functional carrying amount goes
 * to P&L). No DB access here so every rule is unit-testable.
 *
 * Rounding rule: per account+currency bucket the remeasured amount (foreign balance x closing rate)
 * and the carrying amount are each rounded half-up to 0.01 of the functional currency, and the
 * gain/loss is their difference. The P&L offset lines are exact sums of those already-rounded
 * differences, so the journal entry balances to the cent by construction.
 */

export const MONEY_DECIMALS = 2;
export const RATE_DECIMALS = 8;

export interface AccountClassificationInput {
  accountNumber?: string;
  accountType: string;
  category: string;
  metadata?: Record<string, any> | null;
}

/**
 * Monetary vs non-monetary. GLAccount.metadata.fxMonetary (true/false) overrides; otherwise
 * current assets (cash, receivables) and all liabilities (payables, debt) are monetary, while
 * non-current assets (investments at cost), equity (incl. CTA 3200), revenue and expense are not.
 */
export function isMonetaryAccount(account: AccountClassificationInput): boolean {
  const flag = account.metadata?.fxMonetary;
  if (flag === true || flag === false) return flag;
  if (account.accountType === 'liability') return true;
  if (account.accountType === 'asset') return account.category === 'current_assets';
  return false;
}

export interface BalanceBucket {
  accountId: number;
  accountNumber: string;
  accountName: string;
  accountType: string;
  category: string;
  currency: string;
  /** Net debit (debit - credit) in the foreign currency. */
  foreignBalance: string;
  /** Net debit in functional currency: historical functional amounts plus prior revaluations. */
  carryingAmount: string;
}

export interface FxRateRow {
  baseCurrency: string;
  quoteCurrency: string;
  rate: string;
  rateType: string;
  effectiveDate: string;
  source: string;
}

export interface ClosingRate {
  rate: string;
  effectiveDate: string;
  source: string;
  rateType: string;
  inverted: boolean;
}

const RATE_TYPE_PRIORITY: Record<string, number> = { closing: 0, spot: 1 };

/**
 * Choose the rate that converts 1 unit of `currency` into `functional` from candidate rows already
 * filtered to effectiveDate <= period end. Latest date wins; on the same date an explicit `closing`
 * row beats a `spot` row, then a direct quote beats an inverted one. Inverses are 1/rate rounded
 * half-up to 8 decimals.
 */
export function pickClosingRate(rows: FxRateRow[], currency: string, functional: string): ClosingRate | null {
  const candidates = rows
    .filter(r => r.rateType in RATE_TYPE_PRIORITY)
    .filter(r =>
      (r.baseCurrency === currency && r.quoteCurrency === functional) ||
      (r.baseCurrency === functional && r.quoteCurrency === currency))
    .filter(r => new Decimal(r.rate).gt(0));
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (a.effectiveDate !== b.effectiveDate) return a.effectiveDate < b.effectiveDate ? 1 : -1;
    const typeDiff = RATE_TYPE_PRIORITY[a.rateType] - RATE_TYPE_PRIORITY[b.rateType];
    if (typeDiff !== 0) return typeDiff;
    return (a.baseCurrency === currency ? 0 : 1) - (b.baseCurrency === currency ? 0 : 1);
  });
  const best = candidates[0];
  const inverted = best.baseCurrency !== currency;
  const rate = inverted
    ? new Decimal(1).div(best.rate).toDecimalPlaces(RATE_DECIMALS, Decimal.ROUND_HALF_UP)
    : new Decimal(best.rate).toDecimalPlaces(RATE_DECIMALS, Decimal.ROUND_HALF_UP);
  return { rate: rate.toFixed(RATE_DECIMALS), effectiveDate: best.effectiveDate, source: best.source, rateType: best.rateType, inverted };
}

export type RevaluationLineStatus = 'ok' | 'missing_rate' | 'stale_rate';

export interface RevaluationLine extends BalanceBucket {
  pair: string;
  closingRate: string | null;
  rateDate: string | null;
  rateSource: string | null;
  rateType: string | null;
  rateAgeDays: number | null;
  remeasuredAmount: string | null;
  gainLoss: string | null;
  status: RevaluationLineStatus;
}

export interface RevaluationComputation {
  lines: RevaluationLine[];
  totalGain: string;
  totalLoss: string;
  netGainLoss: string;
  missingPairs: string[];
  stalePairs: string[];
  canPost: boolean;
}

const dayDiff = (later: string, earlier: string) =>
  Math.round((Date.parse(`${later}T00:00:00Z`) - Date.parse(`${earlier}T00:00:00Z`)) / 86400000);

const money = (v: Decimal.Value) => new Decimal(v).toDecimalPlaces(MONEY_DECIMALS, Decimal.ROUND_HALF_UP);

export function computeRevaluation(
  buckets: BalanceBucket[],
  ratesByCurrency: Record<string, ClosingRate | null>,
  opts: { functionalCurrency: string; periodEndDate: string; maxRateAgeDays: number }
): RevaluationComputation {
  let gain = new Decimal(0);
  let loss = new Decimal(0);
  const missing = new Set<string>();
  const stale = new Set<string>();

  const lines: RevaluationLine[] = buckets.map(bucket => {
    const pair = `${bucket.currency}/${opts.functionalCurrency}`;
    const carrying = money(bucket.carryingAmount);
    const rate = ratesByCurrency[bucket.currency] || null;
    const base = { ...bucket, carryingAmount: carrying.toFixed(MONEY_DECIMALS), pair };
    if (!rate) {
      missing.add(pair);
      return { ...base, closingRate: null, rateDate: null, rateSource: null, rateType: null, rateAgeDays: null, remeasuredAmount: null, gainLoss: null, status: 'missing_rate' };
    }
    const ageDays = dayDiff(opts.periodEndDate, rate.effectiveDate);
    const remeasured = money(new Decimal(bucket.foreignBalance).times(rate.rate));
    const diff = remeasured.minus(carrying);
    const isStale = ageDays > opts.maxRateAgeDays;
    if (isStale) {
      stale.add(`${pair} (rate dated ${rate.effectiveDate}, ${ageDays} days before period end; max ${opts.maxRateAgeDays})`);
    } else if (diff.gt(0)) {
      gain = gain.plus(diff);
    } else {
      loss = loss.plus(diff.abs());
    }
    return {
      ...base,
      closingRate: rate.rate,
      rateDate: rate.effectiveDate,
      rateSource: rate.source,
      rateType: rate.rateType,
      rateAgeDays: ageDays,
      remeasuredAmount: remeasured.toFixed(MONEY_DECIMALS),
      gainLoss: diff.toFixed(MONEY_DECIMALS),
      status: isStale ? 'stale_rate' : 'ok',
    };
  });

  return {
    lines,
    totalGain: gain.toFixed(MONEY_DECIMALS),
    totalLoss: loss.toFixed(MONEY_DECIMALS),
    netGainLoss: gain.minus(loss).toFixed(MONEY_DECIMALS),
    missingPairs: Array.from(missing).sort(),
    stalePairs: Array.from(stale).sort(),
    canPost: missing.size === 0 && stale.size === 0,
  };
}

export interface RevaluationJournalLine {
  glAccountId: number;
  debitAmount: string;
  creditAmount: string;
  description: string;
  metadata: Record<string, any>;
}

/**
 * One line per remeasured account+currency (tagged `fxRevaluationCurrency` so the next run sees the
 * new carrying amount), plus per currency one credit to unrealized FX gain for the summed gains and
 * one debit to unrealized FX loss for the summed losses.
 */
export function buildRevaluationJournalLines(
  lines: RevaluationLine[],
  accounts: { gainAccountId: number; lossAccountId: number },
  runId: number
): RevaluationJournalLine[] {
  const out: RevaluationJournalLine[] = [];
  const perCurrency = new Map<string, { gain: Decimal; loss: Decimal }>();
  for (const line of lines) {
    if (line.status !== 'ok' || line.gainLoss === null) continue;
    const diff = new Decimal(line.gainLoss);
    if (diff.isZero()) continue;
    const agg = perCurrency.get(line.currency) || { gain: new Decimal(0), loss: new Decimal(0) };
    if (diff.gt(0)) agg.gain = agg.gain.plus(diff);
    else agg.loss = agg.loss.plus(diff.abs());
    perCurrency.set(line.currency, agg);
    out.push({
      glAccountId: line.accountId,
      debitAmount: diff.gt(0) ? diff.toFixed(MONEY_DECIMALS) : '0',
      creditAmount: diff.lt(0) ? diff.abs().toFixed(MONEY_DECIMALS) : '0',
      description: `FX remeasurement ${line.accountNumber} ${line.currency} @ ${line.closingRate}`,
      metadata: { fxRevaluationCurrency: line.currency, fxRevaluationRunId: runId },
    });
  }
  for (const [currency, agg] of Array.from(perCurrency.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    if (agg.gain.gt(0)) {
      out.push({
        glAccountId: accounts.gainAccountId,
        debitAmount: '0',
        creditAmount: agg.gain.toFixed(MONEY_DECIMALS),
        description: `Unrealized FX gain - ${currency}`,
        metadata: { fxRevaluationOffsetCurrency: currency, fxRevaluationRunId: runId },
      });
    }
    if (agg.loss.gt(0)) {
      out.push({
        glAccountId: accounts.lossAccountId,
        debitAmount: agg.loss.toFixed(MONEY_DECIMALS),
        creditAmount: '0',
        description: `Unrealized FX loss - ${currency}`,
        metadata: { fxRevaluationOffsetCurrency: currency, fxRevaluationRunId: runId },
      });
    }
  }
  return out;
}

export function nextDay(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
