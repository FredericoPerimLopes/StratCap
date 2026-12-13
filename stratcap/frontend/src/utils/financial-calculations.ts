import Decimal from 'decimal.js';

/**
 * Financial calculation utilities for StratCap.
 *
 * All money math runs on Decimal.js. Rates are passed as percentages
 * (2.0 means 2%), matching how fund terms are entered in the UI.
 */

type Numeric = Decimal | number | string;

const D = (value: Numeric | undefined, fallback: Numeric = 0): Decimal => new Decimal(value ?? fallback);
const pct = (rate: Numeric): Decimal => D(rate).div(100);
const ZERO = new Decimal(0);
const max0 = (value: Decimal): Decimal => Decimal.max(value, ZERO);

// ---------------------------------------------------------------------------
// Management fees
// ---------------------------------------------------------------------------

export interface ManagementFeeParams {
  committedCapital: Numeric;
  /** Annual fee rate in percent (2.0 = 2%). */
  feeRate: Numeric;
  period: 'annual' | 'quarterly' | 'monthly';
  investedCapital?: Numeric;
  /** Charge on invested capital instead of commitments (typical after the investment period). */
  useInvestedCapitalBase?: boolean;
}

const PERIODS_PER_YEAR: Record<ManagementFeeParams['period'], number> = { annual: 1, quarterly: 4, monthly: 12 };

export const calculateManagementFee = (params: ManagementFeeParams): Decimal => {
  const committed = D(params.committedCapital);
  const rate = D(params.feeRate);
  if (!committed.isFinite() || committed.lte(0)) throw new Error('Committed capital must be positive');
  if (!rate.isFinite() || rate.lt(0)) throw new Error('Fee rate must be positive');

  let base = committed;
  if (params.useInvestedCapitalBase) {
    if (params.investedCapital === undefined) throw new Error('Invested capital is required for an invested-capital fee base');
    base = D(params.investedCapital);
    if (base.lt(0)) throw new Error('Invested capital cannot be negative');
  }

  return base.mul(rate).div(100).div(PERIODS_PER_YEAR[params.period]);
};

// ---------------------------------------------------------------------------
// Carried interest
// ---------------------------------------------------------------------------

export interface DealCarryInput {
  invested: Numeric;
  realized: Numeric;
  hurdleRate: Numeric;
  carriedInterestRate: Numeric;
}

export interface CarriedInterestParams {
  /** european = whole-fund carry; american = deal-by-deal carry. */
  waterfallType?: 'european' | 'american';
  // Whole-fund inputs
  totalDistributions?: Numeric;
  totalContributions?: Numeric;
  hurdleRate?: Numeric;
  carriedInterestRate?: Numeric;
  managementFeesReturned?: Numeric;
  includeCatchUp?: boolean;
  /** Share of catch-up-tier dollars paid to the GP, in percent (default 100). */
  catchUpRate?: Numeric;
  // Deal-by-deal inputs
  deals?: DealCarryInput[];
}

export interface CarriedInterestResult {
  carriedInterest: Decimal;
  lpDistribution: Decimal;
  gpDistribution: Decimal;
}

const dealByDealCarry = (deals: DealCarryInput[]): CarriedInterestResult => {
  let carry = ZERO;
  let realized = ZERO;
  for (const deal of deals) {
    const hurdle = D(deal.invested).mul(pct(deal.hurdleRate).plus(1));
    carry = carry.plus(max0(D(deal.realized).minus(hurdle)).mul(pct(deal.carriedInterestRate)));
    realized = realized.plus(D(deal.realized));
  }
  return { carriedInterest: carry, gpDistribution: carry, lpDistribution: realized.minus(carry) };
};

export const calculateCarriedInterest = (params: CarriedInterestParams): CarriedInterestResult => {
  if (params.deals) {
    if (params.waterfallType === 'european') throw new Error('A European (whole-fund) waterfall takes fund totals, not deals');
    return dealByDealCarry(params.deals);
  }

  const distributions = D(params.totalDistributions);
  const contributions = D(params.totalContributions);
  const hurdle = pct(params.hurdleRate ?? 8);
  const carryRate = pct(params.carriedInterestRate ?? 20);
  const fees = D(params.managementFeesReturned);

  let carry: Decimal;
  if (params.includeCatchUp) {
    // Profit above returned capital (and returned fees), split pref → GP catch-up → carry split.
    const profit = max0(distributions.minus(contributions).minus(fees));
    const pref = contributions.mul(hurdle);
    if (profit.lte(pref)) {
      carry = ZERO;
    } else {
      const catchUpShare = pct(params.catchUpRate ?? 100);
      if (catchUpShare.lte(carryRate)) throw new Error('Catch-up rate must exceed the carried interest rate');
      // Tier size x where the GP's catch-up share equals carry on (pref + x).
      const catchUpTier = Decimal.min(profit.minus(pref), carryRate.mul(pref).div(catchUpShare.minus(carryRate)));
      const remaining = profit.minus(pref).minus(catchUpTier);
      carry = catchUpTier.mul(catchUpShare).plus(remaining.mul(carryRate));
    }
  } else {
    const threshold = contributions.mul(hurdle.plus(1)).plus(fees);
    carry = max0(distributions.minus(threshold)).mul(carryRate);
  }

  return { carriedInterest: carry, gpDistribution: carry, lpDistribution: distributions.minus(carry) };
};

// ---------------------------------------------------------------------------
// Net asset value
// ---------------------------------------------------------------------------

export interface NavInvestment {
  cost?: Numeric;
  currentValue: Numeric;
  currency?: string;
  /** Units of base currency per unit of the investment's currency. */
  exchangeRate?: Numeric;
}

export interface NetAssetValueParams {
  investments: NavInvestment[];
  cash?: Numeric;
  reserves?: Numeric;
  expenses?: Numeric;
  baseCurrency?: string;
}

export interface NetAssetValueResult {
  totalNAV: Decimal;
  investmentValue: Decimal;
  totalCost: Decimal;
  unrealizedGain: Decimal;
}

export const calculateNetAssetValue = (params: NetAssetValueParams): NetAssetValueResult => {
  const base = params.baseCurrency || 'USD';
  let value = ZERO;
  let cost = ZERO;
  for (const inv of params.investments) {
    let fx = new Decimal(1);
    if (inv.currency && inv.currency !== base) {
      if (inv.exchangeRate === undefined) throw new Error(`Exchange rate required for ${inv.currency} investment`);
      fx = D(inv.exchangeRate);
    }
    value = value.plus(D(inv.currentValue).mul(fx));
    cost = cost.plus(D(inv.cost).mul(fx));
  }
  const totalNAV = value.plus(D(params.cash)).minus(D(params.reserves)).minus(D(params.expenses));
  return { totalNAV, investmentValue: value, totalCost: cost, unrealizedGain: value.minus(cost) };
};

// ---------------------------------------------------------------------------
// IRR
// ---------------------------------------------------------------------------

export interface DatedCashFlow {
  date: Date;
  amount: Numeric;
}

const DAYS_PER_YEAR = 365.25;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Annualised IRR (XIRR convention) in percent, rounded to 2 decimals.
 * Solved by bisection on the NPV curve, which always converges for a valid sign pattern.
 */
export const calculateIRR = (cashFlows: DatedCashFlow[]): Decimal => {
  if (!cashFlows || cashFlows.length === 0) throw new Error('Cash flows array cannot be empty');
  for (let i = 1; i < cashFlows.length; i++) {
    if (cashFlows[i].date.getTime() < cashFlows[i - 1].date.getTime()) {
      throw new Error('Cash flows must be in chronological order');
    }
  }
  const amounts = cashFlows.map((cf) => D(cf.amount).toNumber());
  if (!amounts.some((a) => a < 0) || !amounts.some((a) => a > 0)) {
    throw new Error('Invalid cash flow pattern: need at least one outflow and one inflow');
  }

  const t0 = cashFlows[0].date.getTime();
  const years = cashFlows.map((cf) => (cf.date.getTime() - t0) / MS_PER_DAY / DAYS_PER_YEAR);
  const npv = (rate: number) => amounts.reduce((sum, a, i) => sum + a / Math.pow(1 + rate, years[i]), 0);

  let lo = -0.9999;
  let hi = 10;
  let fLo = npv(lo);
  if (fLo * npv(hi) > 0) throw new Error('IRR could not be determined for these cash flows');
  for (let i = 0; i < 200 && hi - lo > 1e-12; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (fLo * fMid <= 0) {
      hi = mid;
    } else {
      lo = mid;
      fLo = fMid;
    }
  }
  return new Decimal((lo + hi) / 2).mul(100).toDecimalPlaces(2);
};

// ---------------------------------------------------------------------------
// Multiples
// ---------------------------------------------------------------------------

export interface TVPIParams {
  totalInvested: Numeric;
  totalValue?: Numeric;
  distributions?: Numeric;
  unrealizedValue?: Numeric;
}

/** Total value to paid-in, as a 2-decimal string ("1.50"). */
export const calculateTVPI = (params: TVPIParams): string => {
  const invested = D(params.totalInvested);
  if (invested.isZero()) throw new Error('Total invested cannot be zero');
  const value = params.totalValue !== undefined ? D(params.totalValue) : D(params.distributions).plus(D(params.unrealizedValue));
  return value.div(invested).toFixed(2);
};

export interface DPIParams {
  totalDistributions: Numeric;
  totalInvested: Numeric;
  /** Fee rebates paid out alongside distributions; excluded from DPI. */
  managementFeeDistributions?: Numeric;
}

/** Distributions to paid-in, as a 2-decimal string ("0.75"). */
export const calculateDPI = (params: DPIParams): string => {
  const invested = D(params.totalInvested);
  if (invested.isZero()) throw new Error('Total invested cannot be zero');
  return D(params.totalDistributions).minus(D(params.managementFeeDistributions)).div(invested).toFixed(2);
};

// ---------------------------------------------------------------------------
// Distribution waterfall (whole-fund, single period)
// ---------------------------------------------------------------------------

export interface WaterfallDistributionParams {
  availableForDistribution: Numeric;
  totalContributions: Numeric;
  distributionsToDate?: Numeric;
  hurdleRate: Numeric;
  carriedInterestRate: Numeric;
  /** Preferred return in percent; defaults to the hurdle rate. */
  preferredReturn?: Numeric;
  managementFeesOutstanding?: Numeric;
  /** Full GP catch-up after the preferred return (default true). */
  includeCatchUp?: boolean;
}

export interface WaterfallTierResult {
  name: 'Management Fees' | 'Return of Capital' | 'Preferred Return' | 'Carried Interest';
  amount: Decimal;
  lpShare: Decimal;
  gpShare: Decimal;
}

export interface WaterfallDistributionResult {
  tiers: WaterfallTierResult[];
  totalDistributed: Decimal;
  lpShare: Decimal;
  gpShare: Decimal;
}

export const calculateWaterfallDistribution = (params: WaterfallDistributionParams): WaterfallDistributionResult => {
  let remaining = D(params.availableForDistribution);
  if (remaining.lt(0)) throw new Error('Available for distribution cannot be negative');
  const contributions = D(params.totalContributions);
  const priorDistributions = D(params.distributionsToDate);
  const prefRate = pct(params.preferredReturn ?? params.hurdleRate);
  const carryRate = pct(params.carriedInterestRate);

  const take = (cap: Decimal) => {
    const amount = Decimal.min(remaining, max0(cap));
    remaining = remaining.minus(amount);
    return amount;
  };

  // Prior distributions first repay capital, then the preferred return.
  const fees = take(D(params.managementFeesOutstanding));
  const capital = take(contributions.minus(priorDistributions));
  const prefOwed = contributions.mul(prefRate).minus(max0(priorDistributions.minus(contributions)));
  const pref = take(prefOwed);

  let carryGp = ZERO;
  let carryLp = ZERO;
  const carryTier = remaining;
  if (carryTier.gt(0)) {
    let rest = carryTier;
    if (params.includeCatchUp !== false && carryRate.lt(1)) {
      const catchUp = Decimal.min(rest, pref.mul(carryRate).div(new Decimal(1).minus(carryRate)));
      carryGp = carryGp.plus(catchUp);
      rest = rest.minus(catchUp);
    }
    carryGp = carryGp.plus(rest.mul(carryRate));
    carryLp = carryTier.minus(carryGp);
  }

  const tiers: WaterfallTierResult[] = [
    { name: 'Management Fees', amount: fees, lpShare: ZERO, gpShare: fees },
    { name: 'Return of Capital', amount: capital, lpShare: capital, gpShare: ZERO },
    { name: 'Preferred Return', amount: pref, lpShare: pref, gpShare: ZERO },
    { name: 'Carried Interest', amount: carryTier, lpShare: carryLp, gpShare: carryGp },
  ];
  const lpShare = tiers.reduce((sum, t) => sum.plus(t.lpShare), ZERO);
  const gpShare = tiers.reduce((sum, t) => sum.plus(t.gpShare), ZERO);
  return { tiers, lpShare, gpShare, totalDistributed: lpShare.plus(gpShare) };
};

// ---------------------------------------------------------------------------
// Capital calls
// ---------------------------------------------------------------------------

export interface CapitalCallCommitment {
  investorId: string;
  amount: Numeric;
  calledToDate: Numeric;
  defaulted?: boolean;
}

export interface CapitalCallParams {
  commitments: CapitalCallCommitment[];
  callAmount?: Numeric;
  /** Percent of total commitments to call when no callAmount is given. */
  callPercentage?: Numeric;
  /** Leave defaulted investors out of the call (default true). */
  excludeDefaulted?: boolean;
}

export interface CapitalCallResult {
  totalCallAmount: Decimal;
  calls: Array<{ investorId: string; amount: Decimal; remainingUnfunded: Decimal }>;
}

/**
 * Allocate a call pro rata to commitment size across investors with unfunded capital.
 * Investors that would be over-called are capped at their unfunded amount and the
 * shortfall is spread across the rest. Amounts are rounded to cents, remainder to the largest.
 */
export const calculateCapitalCall = (params: CapitalCallParams): CapitalCallResult => {
  const excludeDefaulted = params.excludeDefaulted !== false;
  const eligible = params.commitments
    .filter((c) => !(excludeDefaulted && c.defaulted))
    .map((c) => ({ investorId: c.investorId, commitment: D(c.amount), unfunded: max0(D(c.amount).minus(D(c.calledToDate))) }))
    .filter((c) => c.unfunded.gt(0));

  const callAmount =
    params.callAmount !== undefined
      ? D(params.callAmount)
      : params.commitments.reduce((sum, c) => sum.plus(D(c.amount)), ZERO).mul(pct(params.callPercentage ?? 0));
  if (callAmount.lte(0)) throw new Error('Call amount must be positive');

  const totalUnfunded = eligible.reduce((sum, c) => sum.plus(c.unfunded), ZERO);
  if (callAmount.gt(totalUnfunded)) throw new Error('Call amount exceeds uncalled commitments');

  const allocation = new Map<string, Decimal>(eligible.map((c) => [c.investorId, ZERO]));
  let open = [...eligible];
  let toAllocate = callAmount;
  while (toAllocate.gt(0) && open.length > 0) {
    const base = open.reduce((sum, c) => sum.plus(c.commitment), ZERO);
    const capped: typeof open = [];
    let allocatedThisRound = ZERO;
    for (const c of open) {
      const already = allocation.get(c.investorId)!;
      const room = c.unfunded.minus(already);
      const share = toAllocate.mul(c.commitment).div(base);
      const amount = Decimal.min(share, room);
      allocation.set(c.investorId, already.plus(amount));
      allocatedThisRound = allocatedThisRound.plus(amount);
      if (amount.gte(room)) capped.push(c);
    }
    toAllocate = toAllocate.minus(allocatedThisRound);
    if (capped.length === 0) break;
    open = open.filter((c) => !capped.includes(c));
  }

  // Round to cents and give any rounding remainder to the largest allocation.
  const rounded = eligible.map((c) => ({ c, amount: allocation.get(c.investorId)!.toDecimalPlaces(2, Decimal.ROUND_DOWN) }));
  const roundedTotal = rounded.reduce((sum, r) => sum.plus(r.amount), ZERO);
  const remainder = callAmount.minus(roundedTotal);
  if (!remainder.isZero() && rounded.length > 0) {
    const largest = rounded.reduce((a, b) => (b.amount.gt(a.amount) ? b : a));
    largest.amount = largest.amount.plus(remainder);
  }

  const calls = rounded
    .filter((r) => r.amount.gt(0))
    .map((r) => ({ investorId: r.c.investorId, amount: r.amount, remainingUnfunded: r.c.unfunded.minus(r.amount) }));
  return { totalCallAmount: callAmount, calls };
};

// ---------------------------------------------------------------------------
// Validation & formatting
// ---------------------------------------------------------------------------

const AMOUNT_PATTERN = /^\$?(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/;
const PERCENT_PATTERN = /^\d+(\.\d+)?%?$/;

/** Validate user-entered money (non-negative, ≤2 decimals, optional $ and thousands commas) or a 0–100 percentage. */
export const validateFinancialAmount = (value: string, kind: 'amount' | 'percentage' = 'amount'): boolean => {
  const v = (value ?? '').trim();
  if (!v) return false;
  if (kind === 'percentage') {
    if (!PERCENT_PATTERN.test(v)) return false;
    const n = parseFloat(v);
    return n >= 0 && n <= 100;
  }
  return AMOUNT_PATTERN.test(v);
};

export const formatCurrency = (amount: Numeric, currency = 'USD'): string =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
    D(amount).toNumber()
  );

/** Format a decimal ratio (0.025) as "2.50%" or, in bps mode, "250 bps". */
export const formatPercentage = (value: Numeric, mode: 'percent' | 'bps' = 'percent'): string => {
  const v = D(value);
  if (mode === 'bps') return `${v.mul(10000).toDecimalPlaces(0).toString()} bps`;
  return `${v.mul(100).toFixed(2)}%`;
};

/** Compound annual growth rate as a decimal (0.12 = 12%). */
export const calculateCAGR = (beginningValue: Numeric, endingValue: Numeric, numberOfPeriods: Numeric): Decimal => {
  const beginning = D(beginningValue);
  const ending = D(endingValue);
  const periods = D(numberOfPeriods);
  if (beginning.lte(0) || ending.lte(0) || periods.lte(0)) return ZERO;
  return ending.div(beginning).pow(new Decimal(1).div(periods)).minus(1);
};

export default {
  calculateManagementFee,
  calculateCarriedInterest,
  calculateNetAssetValue,
  calculateIRR,
  calculateTVPI,
  calculateDPI,
  calculateWaterfallDistribution,
  calculateCapitalCall,
  validateFinancialAmount,
  formatCurrency,
  formatPercentage,
  calculateCAGR,
};
