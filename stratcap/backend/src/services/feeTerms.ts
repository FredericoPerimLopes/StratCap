import { Decimal } from 'decimal.js';

/**
 * The management fee terms of a fund as pure arithmetic: which rate and basis apply on which days
 * of a fee period, and how an amount is shared out to the cent. No database, no clock.
 */

export type FeeBasisType = 'nav' | 'commitments' | 'invested_capital';

export interface FeeTerms {
  managementFeeRate: string;
  /** Last day of the investment period. */
  investmentPeriodEnd?: Date | string | null;
  postPeriodFeeRate?: string | null;
  postPeriodFeeBasis?: FeeBasisType | null;
}

export interface FeeSegment {
  phase: 'investment_period' | 'post_investment_period';
  startDate: string;
  endDate: string;
  /** Both dates count: July 1 to September 30 is 92 days. */
  days: number;
  basisType: FeeBasisType;
  rate: string;
}

export type RateSource = 'fund' | 'investor_class' | 'side_letter';

export interface CommitmentFeeOverrides {
  managementFeeRate?: string | null;
  postPeriodFeeRate?: string | null;
  feeDiscount?: string | null;
  feeWaived?: boolean;
}

export interface FeeAdjustment {
  kind: 'class_rate' | 'rate_override' | 'post_period_override' | 'discount' | 'waiver';
  source: RateSource;
  label: string;
  rate?: string;
  discount?: string;
}

export interface EffectiveFeeRate {
  baseRate: Decimal;
  effectiveRate: Decimal;
  source: RateSource;
  differsFromFund: boolean;
  adjustments: FeeAdjustment[];
}

const hasValue = (value: unknown): value is string | number =>
  value !== undefined && value !== null && String(value).trim() !== '';

const fmtPct = (rate: Decimal): string => `${rate.times(100).toDecimalPlaces(4).toString()}%`;

/**
 * Resolves the effective annual management fee rate for one commitment in a segment phase.
 *
 * Precedence:
 *   1. Commitment side-letter / feeOverrides
 *   2. InvestorClass.managementFeeRate (only when it differs from the fund's managementFeeRate)
 *   3. Fund rate
 *
 * Post-investment-period rule:
 *   - Use commitment `postPeriodFeeRate` override if set;
 *   - Else use `fund.postPeriodFeeRate` if set;
 *   - Else keep the commitment/class in-period rate.
 *   In all cases, `feeWaived` (0%) or `feeDiscount` (× (1 - discount)) applies on top.
 */
export function effectiveFeeRate(
  terms: Pick<FeeTerms, 'managementFeeRate' | 'postPeriodFeeRate'>,
  investorClass: { name?: string; managementFeeRate?: string | null } | null | undefined,
  feeOverrides: CommitmentFeeOverrides | null | undefined,
  phase: FeeSegment['phase'],
): EffectiveFeeRate {
  const fundInPeriod = new Decimal(terms.managementFeeRate);
  const fundPostPeriod = hasValue(terms.postPeriodFeeRate) ? new Decimal(terms.postPeriodFeeRate) : fundInPeriod;
  const fundPhaseRate = phase === 'post_investment_period' ? fundPostPeriod : fundInPeriod;

  const adjustments: FeeAdjustment[] = [];
  let inPeriodRate = fundInPeriod;
  let inPeriodSource: RateSource = 'fund';
  let inPeriodAdjustment: FeeAdjustment | null = null;

  if (hasValue(feeOverrides?.managementFeeRate)) {
    inPeriodRate = new Decimal(feeOverrides!.managementFeeRate as string);
    inPeriodSource = 'side_letter';
    inPeriodAdjustment = {
      kind: 'rate_override',
      source: 'side_letter',
      label: `Side letter fee rate ${fmtPct(inPeriodRate)}`,
      rate: inPeriodRate.toString(),
    };
  } else if (hasValue(investorClass?.managementFeeRate)) {
    const classRate = new Decimal(investorClass!.managementFeeRate as string);
    if (!classRate.equals(fundInPeriod)) {
      inPeriodRate = classRate;
      inPeriodSource = 'investor_class';
      inPeriodAdjustment = {
        kind: 'class_rate',
        source: 'investor_class',
        label: `${investorClass?.name || 'Class'} fee rate ${fmtPct(classRate)}`,
        rate: classRate.toString(),
      };
    }
  }

  let baseRate: Decimal;
  let source: RateSource;
  if (phase === 'post_investment_period') {
    if (hasValue(feeOverrides?.postPeriodFeeRate)) {
      baseRate = new Decimal(feeOverrides!.postPeriodFeeRate as string);
      source = 'side_letter';
      adjustments.push({
        kind: 'post_period_override',
        source: 'side_letter',
        label: `Side letter post-period fee rate ${fmtPct(baseRate)}`,
        rate: baseRate.toString(),
      });
    } else if (hasValue(terms.postPeriodFeeRate)) {
      baseRate = fundPostPeriod;
      source = 'fund';
    } else {
      baseRate = inPeriodRate;
      source = inPeriodSource;
      if (inPeriodAdjustment) adjustments.push(inPeriodAdjustment);
    }
  } else {
    baseRate = inPeriodRate;
    source = inPeriodSource;
    if (inPeriodAdjustment) adjustments.push(inPeriodAdjustment);
  }

  let effective = baseRate;
  if (feeOverrides?.feeWaived) {
    effective = new Decimal(0);
    source = 'side_letter';
    adjustments.push({
      kind: 'waiver',
      source: 'side_letter',
      label: 'Side letter fee waived (100%)',
      rate: '0',
    });
  } else if (hasValue(feeOverrides?.feeDiscount)) {
    const discount = new Decimal(feeOverrides!.feeDiscount as string);
    if (discount.gt(0)) {
      effective = effective.times(new Decimal(1).minus(discount));
      source = 'side_letter';
      adjustments.push({
        kind: 'discount',
        source: 'side_letter',
        label: `Side letter fee discount ${fmtPct(discount)}`,
        discount: discount.toString(),
        rate: effective.toString(),
      });
    }
  }

  return {
    baseRate,
    effectiveRate: effective,
    source,
    differsFromFund: !effective.equals(fundPhaseRate),
    adjustments,
  };
}

const MS_PER_DAY = 86_400_000;
export const isoDay = (date: Date | string): string => new Date(date).toISOString().slice(0, 10);
const dayNumber = (day: string): number => Math.round(Date.parse(`${day}T00:00:00Z`) / MS_PER_DAY);
const fromDayNumber = (n: number): string => new Date(n * MS_PER_DAY).toISOString().slice(0, 10);
export const daysInclusive = (start: string, end: string): number => dayNumber(end) - dayNumber(start) + 1;

/** A fund steps down when it has an investment period end and a different rate or basis after it. */
export const hasStepDown = (terms: FeeTerms): boolean =>
  Boolean(terms.investmentPeriodEnd) && (terms.postPeriodFeeRate != null || terms.postPeriodFeeBasis != null);

/**
 * Splits a fee period at the end of the investment period. Days up to and including the end date
 * are charged at the fund rate on the basis asked for; days after it at the post-period rate and
 * basis (each falls back to the in-period one when the fund does not set it). A period on one
 * side of the date is a single segment.
 */
export function feeSegments(terms: FeeTerms, periodStart: Date | string, periodEnd: Date | string, basisType: FeeBasisType): FeeSegment[] {
  const start = isoDay(periodStart);
  const end = isoDay(periodEnd);
  const during = (startDate: string, endDate: string): FeeSegment => ({
    phase: 'investment_period', startDate, endDate, days: daysInclusive(startDate, endDate), basisType, rate: String(terms.managementFeeRate),
  });
  if (!hasStepDown(terms)) return [during(start, end)];

  const lastDay = isoDay(terms.investmentPeriodEnd as Date | string);
  const after = (startDate: string, endDate: string): FeeSegment => ({
    phase: 'post_investment_period',
    startDate,
    endDate,
    days: daysInclusive(startDate, endDate),
    basisType: terms.postPeriodFeeBasis ?? basisType,
    rate: String(terms.postPeriodFeeRate ?? terms.managementFeeRate),
  });
  if (end <= lastDay) return [during(start, end)];
  if (start > lastDay) return [after(start, end)];
  return [during(start, lastDay), after(fromDayNumber(dayNumber(lastDay) + 1), end)];
}

/** basis × rate × days / 365, unrounded. */
export const segmentFee = (basis: Decimal.Value, rate: Decimal.Value, days: number): Decimal =>
  new Decimal(basis).times(rate).times(days).dividedBy(365);

/**
 * Shares `total` out by weight in whole cents that add up to `total` exactly. Each share is
 * rounded down, then the cents left over go one each to the largest remainders (ties to the
 * earlier entry), so no share is more than a cent from its exact value. Remainders are compared
 * to nine decimal places (a billionth of a cent), so weights that are a rounding of an exact
 * ratio tie exactly instead of on a difference in their last digits.
 */
export function splitToCents(total: Decimal.Value, weights: Decimal.Value[]): Decimal[] {
  const amount = new Decimal(total).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const sign = amount.isNegative() ? -1 : 1;
  const cents = amount.abs().times(100);
  const parsed = weights.map((weight) => Decimal.max(new Decimal(weight), 0));
  const totalWeight = parsed.reduce((sum, weight) => sum.plus(weight), new Decimal(0));
  if (totalWeight.isZero()) {
    if (!cents.isZero()) throw new Error('Nothing to share the amount by: every weight is zero');
    return parsed.map(() => new Decimal(0));
  }
  const exact = parsed.map((weight) => cents.times(weight).dividedBy(totalWeight));
  const shares = exact.map((value) => value.floor());
  let left = cents.minus(shares.reduce((sum, share) => sum.plus(share), new Decimal(0))).toNumber();
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: Decimal.max(value.minus(shares[index]), new Decimal(0)).toDecimalPlaces(9) }))
    .sort((a, b) => b.remainder.comparedTo(a.remainder) || a.index - b.index);
  for (let i = 0; left > 0; i += 1, left -= 1) {
    shares[byRemainder[i % byRemainder.length].index] = shares[byRemainder[i % byRemainder.length].index].plus(1);
  }
  return shares.map((share) => share.dividedBy(100).times(sign));
}
