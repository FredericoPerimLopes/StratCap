import { Decimal } from 'decimal.js';

/**
 * Pure waterfall tier math. No database, no clock: every function takes its
 * inputs and returns its output, so every number can be hand-checked.
 *
 * Rates are fractions: 0.08 is an 8% preferred return, 0.2 is 20% carry.
 * Amounts are money. Day count is actual/365.
 */

const DAYS_PER_YEAR = new Decimal(365);

/**
 * Tier 1: return of capital. Limited to the capital still unpaid to LPs;
 * anything above it belongs to later tiers, not this one.
 */
export function returnOfCapital(
  available: Decimal,
  remainingCapital: Decimal
): Decimal {
  return Decimal.min(available, Decimal.max(remainingCapital, new Decimal(0)));
}

/**
 * Tier 2: preferred return accrued on contributed capital, minus what was
 * already paid, limited by what is available to distribute.
 */
export function preferredReturn(
  contributions: Decimal,
  annualRate: Decimal,
  days: number,
  previousPaid: Decimal,
  available: Decimal
): { accrued: Decimal; unpaid: Decimal; toDistribute: Decimal } {
  const accrued = contributions.times(annualRate).times(days).dividedBy(DAYS_PER_YEAR);
  const unpaid = Decimal.max(accrued.minus(previousPaid), new Decimal(0));
  const toDistribute = Decimal.min(unpaid, available);
  return { accrued, unpaid, toDistribute };
}

/**
 * Tier 3: GP catch-up. A full catch-up gives the GP every dollar until the
 * GP's carry equals carriedRate of all profit distributed above return of
 * capital. Solving X = r * (preferred + X) gives X = preferred * r / (1 - r).
 */
export function catchUp(
  preferredPaidNow: Decimal,
  carriedRate: Decimal,
  available: Decimal
): { target: Decimal; toDistribute: Decimal } {
  const denom = new Decimal(1).minus(carriedRate);
  const target = denom.isZero()
    ? new Decimal(0)
    : preferredPaidNow.times(carriedRate).dividedBy(denom);
  const toDistribute = Decimal.min(Decimal.max(target, new Decimal(0)), available);
  return { target, toDistribute };
}

/**
 * Tier 4: residual split. GP gets carriedRate of the residual, LPs the rest.
 */
export function carriedInterestSplit(
  amount: Decimal,
  carriedRate: Decimal
): { gp: Decimal; lp: Decimal } {
  const gp = amount.times(carriedRate);
  return { gp, lp: amount.minus(gp) };
}

/**
 * The annualized fraction of a rate for a period: rate * days / 365.
 */
export function annualizedRate(annualRate: Decimal, days: number): Decimal {
  return annualRate.times(days).dividedBy(DAYS_PER_YEAR);
}
