import { Decimal } from 'decimal.js';

/**
 * Pure waterfall scenario engine. No database, no clock: dated cash flows and
 * waterfall terms go in, dated LP and GP cash flows come out, with the step
 * behind every number.
 *
 * Rates are fractions (0.08 is an 8% hurdle). Day count is actual/365.
 *
 * The cascade, for each distribution:
 *   1. Return of capital: 100% to LPs until contributed capital is back.
 *   2. Preferred return: 100% to LPs until the first hurdle is paid.
 *   3. Catch-up: the GP takes `catchUp` of each dollar until the GP holds
 *      `carry` of all profit distributed so far.
 *   4. Split: (1 - carry) to LPs, carry to the GP, until LPs reach the next
 *      hurdle. Steps 3 and 4 then repeat with that hurdle's carry and catch-up.
 *
 * European (whole fund) runs one cascade over every cash flow. American (deal
 * by deal) runs one cascade per deal, and reports what the GP would owe back
 * if the fund were settled on a whole-fund basis (the clawback exposure).
 */

export interface HurdleInput {
  /** Annual return LPs must reach before this tier's carry applies. */
  rate: string | number;
  /** GP share of profit once this hurdle is cleared. */
  carry: string | number;
  /** GP share of each dollar while catching up to `carry`. 0 is no catch-up, 1 is a full catch-up. */
  catchUp: string | number;
}

export interface TermsInput {
  style: 'european' | 'american';
  /** simple: the hurdle accrues on unreturned capital. compound: on unreturned capital plus unpaid hurdle, annually. */
  compounding: 'simple' | 'compound';
  hurdles: HurdleInput[];
}

export interface CashFlowInput {
  date: string;
  type: 'contribution' | 'distribution';
  amount: string | number;
  /** Groups cash flows into deals. Only the American style reads it. */
  deal?: string;
}

export type Tier = 'return_of_capital' | 'preferred_return' | 'catch_up' | 'carry_split';

export interface Step {
  deal?: string;
  /** Position in the input cash flows of the distribution this step paid out of. */
  cashFlow?: number;
  tier: Tier;
  /** The hurdle this step belongs to, counted from 1. 0 for return of capital. */
  hurdle: number;
  amount: Decimal;
  lp: Decimal;
  gp: Decimal;
  /** How the amount was arrived at, in words and numbers. */
  basis: string;
}

export interface Period {
  date: string;
  contributions: Decimal;
  distributions: Decimal;
  lp: { returnOfCapital: Decimal; preferredReturn: Decimal; profitShare: Decimal; total: Decimal };
  gp: { catchUp: Decimal; carry: Decimal; total: Decimal };
  cumulativeLp: Decimal;
  cumulativeGp: Decimal;
  unreturnedCapital: Decimal;
  steps: Step[];
}

export type Milestone = { date: string; years: number } | null;

export interface ScenarioResult {
  periods: Period[];
  totals: {
    contributions: Decimal;
    distributions: Decimal;
    lp: Decimal;
    gp: Decimal;
    returnOfCapital: Decimal;
    preferredReturn: Decimal;
    lpProfitShare: Decimal;
    catchUp: Decimal;
    carry: Decimal;
    profit: Decimal;
  };
  metrics: {
    /** GP distributions over all profit distributed. */
    gpShareOfProfit: number | null;
    /** LP distributions over LP contributions. */
    lpMultiple: number | null;
    /** Annual return on the LP cash flows, after carry. */
    lpIrr: number | null;
  };
  /** A milestone holds only if it is still true at the end of the scenario. Years count from the first contribution. */
  milestones: {
    firstContribution: string | null;
    capitalReturned: Milestone;
    hurdlesCleared: Milestone[];
    catchUpComplete: Milestone;
    firstCarry: Milestone;
  };
  ending: { asOf: string | null; unreturnedCapital: Decimal; unpaidPreferred: Decimal[] };
  /** American style only: what the GP received beyond its whole-fund entitlement. */
  clawback?: { wholeFundGp: Decimal; exposure: Decimal };
}

interface Hurdle {
  rate: Decimal;
  carry: Decimal;
  catchUp: Decimal;
}

interface Pool {
  day: number;
  capital: Decimal;
  /** Unpaid hurdle return, one balance per hurdle. */
  pref: Decimal[];
  lpProfit: Decimal;
  gpProfit: Decimal;
}

const ZERO = new Decimal(0);
const ONE = new Decimal(1);
/** Balances below a ten-thousandth of a cent are division residue, not money. */
const EPS = new Decimal('0.000001');
const DAYS_PER_YEAR = 365;
const MS_PER_DAY = 86400000;
const MAX_HURDLES = 6;
const UNALLOCATED = 'Unallocated';

const sum = (values: Decimal[]): Decimal => values.reduce((total, value) => total.plus(value), ZERO);
const money = (value: Decimal): string => value.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const percent = (value: Decimal): string => `${value.times(100).toFixed()}%`;

function toDay(date: string): number {
  const ms = Date.parse(`${String(date).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new Error(`Invalid date: ${date}`);
  return Math.round(ms / MS_PER_DAY);
}

function parseTerms(terms: TermsInput): Hurdle[] {
  if (!terms.hurdles?.length) throw new Error('A scenario needs at least one hurdle tier');
  if (terms.hurdles.length > MAX_HURDLES) throw new Error(`A scenario takes at most ${MAX_HURDLES} hurdle tiers`);
  const hurdles = terms.hurdles.map((h) => ({
    rate: new Decimal(h.rate),
    carry: new Decimal(h.carry),
    catchUp: new Decimal(h.catchUp),
  }));
  hurdles.forEach((h, i) => {
    const label = `Hurdle ${i + 1}`;
    if (h.rate.lt(0) || h.rate.gt(1)) throw new Error(`${label}: the rate must be a fraction between 0 and 1`);
    if (h.carry.lt(0) || h.carry.gte(1)) throw new Error(`${label}: carry must be a fraction below 1`);
    if (h.catchUp.lt(0) || h.catchUp.gt(1)) throw new Error(`${label}: catch-up must be a fraction between 0 and 1`);
    if (h.catchUp.gt(0) && h.catchUp.lte(h.carry)) {
      throw new Error(`${label}: a catch-up must be above the carry rate, or the GP never catches up. Use 0 for no catch-up`);
    }
    if (i > 0 && h.rate.lte(hurdles[i - 1].rate)) throw new Error(`${label}: each hurdle rate must be above the one before it`);
  });
  return hurdles;
}

/** Grows each unpaid hurdle balance from the pool's last date to `day`. */
function accrue(pool: Pool, hurdles: Hurdle[], compounding: TermsInput['compounding'], day: number): void {
  const days = day - pool.day;
  pool.day = day;
  if (days <= 0) return;
  const years = new Decimal(days).dividedBy(DAYS_PER_YEAR);
  pool.pref = pool.pref.map((unpaid, k) => {
    const rate = hurdles[k].rate;
    const growth = compounding === 'compound'
      ? pool.capital.plus(unpaid).times(ONE.plus(rate).pow(years).minus(1))
      : pool.capital.times(rate).times(years);
    return unpaid.plus(growth);
  });
}

/** Profit paid to LPs counts toward every hurdle that is still unpaid. */
function payLpProfit(pool: Pool, amount: Decimal): void {
  pool.lpProfit = pool.lpProfit.plus(amount);
  pool.pref = pool.pref.map((unpaid) => {
    const left = unpaid.minus(amount);
    return left.lt(EPS) ? ZERO : left;
  });
}

/** Runs one distribution through a pool's cascade and returns the steps it took. */
function distribute(pool: Pool, hurdles: Hurdle[], total: Decimal): Step[] {
  const steps: Step[] = [];
  let available = total;

  // Each pass either uses up the distribution or closes a tier, so the cascade ends within a few passes per hurdle.
  for (let pass = 0; pass < 4 * hurdles.length + 4 && available.gt(EPS); pass++) {
    if (pool.capital.gt(EPS)) {
      const amount = Decimal.min(available, pool.capital);
      steps.push({
        tier: 'return_of_capital', hurdle: 0, amount, lp: amount, gp: ZERO,
        basis: `min(available ${money(available)}, unreturned capital ${money(pool.capital)})`,
      });
      pool.capital = pool.capital.minus(amount);
      available = available.minus(amount);
      continue;
    }
    pool.capital = ZERO;

    const firstUnpaid = pool.pref.findIndex((unpaid) => unpaid.gt(EPS));
    const cleared = firstUnpaid === -1 ? hurdles.length : firstUnpaid;

    if (cleared === 0) {
      const amount = Decimal.min(available, pool.pref[0]);
      steps.push({
        tier: 'preferred_return', hurdle: 1, amount, lp: amount, gp: ZERO,
        basis: `min(available ${money(available)}, unpaid ${percent(hurdles[0].rate)} preferred return ${money(pool.pref[0])})`,
      });
      payLpProfit(pool, amount);
      available = available.minus(amount);
      continue;
    }

    // The carry and catch-up of the last hurdle cleared apply until the next one is cleared.
    const { carry, catchUp } = hurdles[cleared - 1];
    const next = cleared < hurdles.length ? pool.pref[cleared] : null;
    const shortfall = carry.times(pool.lpProfit.plus(pool.gpProfit)).minus(pool.gpProfit);
    const catchingUp = catchUp.gt(0) && shortfall.gt(EPS);
    const gpShare = catchingUp ? catchUp : carry;
    const lpShare = ONE.minus(gpShare);

    const limits: Array<[Decimal, string]> = [[available, `available ${money(available)}`]];
    if (catchingUp) {
      limits.push([
        shortfall.dividedBy(catchUp.minus(carry)),
        `GP shortfall ${money(shortfall)} / (${percent(catchUp)} catch-up - ${percent(carry)} carry)`,
      ]);
    }
    if (next && lpShare.gt(0)) {
      limits.push([
        next.dividedBy(lpShare),
        `unpaid ${percent(hurdles[cleared].rate)} hurdle ${money(next)} / ${percent(lpShare)} LP share`,
      ]);
    }
    const amount = Decimal.min(...limits.map(([limit]) => limit));
    const gp = amount.times(gpShare);
    const lp = amount.minus(gp);
    steps.push({
      tier: catchingUp ? 'catch_up' : 'carry_split', hurdle: cleared, amount, lp, gp,
      basis: `${percent(gpShare)} to GP of min(${limits.map(([, text]) => text).join(', ')})`,
    });
    pool.gpProfit = pool.gpProfit.plus(gp);
    payLpProfit(pool, lp);
    available = available.minus(amount);
  }

  return steps;
}

/** Annual return that discounts the dated cash flows to zero, or null when there is none. */
export function xirr(flows: Array<{ day: number; amount: number }>): number | null {
  if (!flows.some((f) => f.amount > 0) || !flows.some((f) => f.amount < 0)) return null;
  const start = flows[0].day;
  const npv = (rate: number) =>
    flows.reduce((total, f) => total + f.amount / Math.pow(1 + rate, (f.day - start) / DAYS_PER_YEAR), 0);
  let low = -0.9999;
  let high = 100;
  if (npv(low) * npv(high) > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (low + high) / 2;
    if (npv(low) * npv(mid) <= 0) high = mid;
    else low = mid;
  }
  return (low + high) / 2;
}

function simulate(hurdles: Hurdle[], terms: TermsInput, cashFlows: CashFlowInput[]): ScenarioResult {
  const flows = cashFlows
    .map((flow, index) => {
      const amount = new Decimal(flow.amount);
      if (!amount.isFinite() || amount.lte(0)) throw new Error(`Cash flow ${index + 1}: the amount must be above zero`);
      if (flow.type !== 'contribution' && flow.type !== 'distribution') {
        throw new Error(`Cash flow ${index + 1}: type must be contribution or distribution`);
      }
      return { ...flow, amount, day: toDay(flow.date), index };
    })
    // Same-day contributions land before distributions.
    .sort((a, b) => a.day - b.day || (a.type === b.type ? a.index - b.index : a.type === 'contribution' ? -1 : 1));

  const byDeal = terms.style === 'american';
  const pools = new Map<string, Pool>();
  const periods: Period[] = [];
  const lpFlows: Array<{ day: number; amount: number }> = [];
  const firstDay = flows.find((f) => f.type === 'contribution')?.day ?? null;
  const milestones: Record<string, Milestone> = {};
  let cumulativeLp = ZERO;
  let cumulativeGp = ZERO;

  const everyPool = (test: (pool: Pool) => boolean) => pools.size > 0 && [...pools.values()].every(test);
  const hold = (key: string, reached: boolean, date: string, day: number) => {
    if (!reached) milestones[key] = null;
    else if (!milestones[key]) milestones[key] = { date, years: firstDay === null ? 0 : (day - firstDay) / DAYS_PER_YEAR };
  };

  for (let i = 0; i < flows.length;) {
    const day = flows[i].day;
    const date = new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
    const steps: Step[] = [];
    let contributions = ZERO;
    let distributions = ZERO;

    for (; i < flows.length && flows[i].day === day; i++) {
      const flow = flows[i];
      const deal = byDeal ? flow.deal?.trim() || UNALLOCATED : undefined;
      const key = deal ?? '';
      let pool = pools.get(key);
      if (!pool) {
        pool = { day, capital: ZERO, pref: hurdles.map(() => ZERO), lpProfit: ZERO, gpProfit: ZERO };
        pools.set(key, pool);
      }
      accrue(pool, hurdles, terms.compounding, day);
      if (flow.type === 'contribution') {
        pool.capital = pool.capital.plus(flow.amount);
        contributions = contributions.plus(flow.amount);
      } else {
        steps.push(...distribute(pool, hurdles, flow.amount).map((step) => ({ ...(deal ? { deal } : {}), cashFlow: flow.index, ...step })));
        distributions = distributions.plus(flow.amount);
      }
    }
    // Pools without a cash flow today still accrue, so the balances below are all as of this date.
    pools.forEach((pool) => accrue(pool, hurdles, terms.compounding, day));

    const of = (tier: Tier, side: 'lp' | 'gp') => sum(steps.filter((s) => s.tier === tier).map((s) => s[side]));
    const lp = {
      returnOfCapital: of('return_of_capital', 'lp'),
      preferredReturn: of('preferred_return', 'lp'),
      profitShare: of('catch_up', 'lp').plus(of('carry_split', 'lp')),
      total: sum(steps.map((s) => s.lp)),
    };
    const gp = { catchUp: of('catch_up', 'gp'), carry: of('carry_split', 'gp'), total: sum(steps.map((s) => s.gp)) };
    cumulativeLp = cumulativeLp.plus(lp.total);
    cumulativeGp = cumulativeGp.plus(gp.total);
    lpFlows.push({ day, amount: lp.total.minus(contributions).toNumber() });

    const capitalBack = everyPool((pool) => pool.capital.lte(EPS));
    hold('capitalReturned', firstDay !== null && capitalBack, date, day);
    hurdles.forEach((_, k) => hold(`hurdle${k}`, firstDay !== null && capitalBack && everyPool((p) => p.pref[k].lte(EPS)), date, day));
    hold(
      'catchUpComplete',
      hurdles[0].catchUp.gt(0) && cumulativeGp.gt(0) && capitalBack && everyPool((p) =>
        p.pref[0].lte(EPS) && hurdles[0].carry.times(p.lpProfit.plus(p.gpProfit)).minus(p.gpProfit).lte(EPS)),
      date,
      day,
    );
    if (!milestones.firstCarry && gp.total.gt(0)) hold('firstCarry', true, date, day);

    periods.push({
      date, contributions, distributions, lp, gp, cumulativeLp, cumulativeGp,
      unreturnedCapital: sum([...pools.values()].map((pool) => pool.capital)),
      steps,
    });
  }

  const total = (pick: (period: Period) => Decimal) => sum(periods.map(pick));
  const totals = {
    contributions: total((p) => p.contributions),
    distributions: total((p) => p.distributions),
    lp: cumulativeLp,
    gp: cumulativeGp,
    returnOfCapital: total((p) => p.lp.returnOfCapital),
    preferredReturn: total((p) => p.lp.preferredReturn),
    lpProfitShare: total((p) => p.lp.profitShare),
    catchUp: total((p) => p.gp.catchUp),
    carry: total((p) => p.gp.carry),
    profit: ZERO,
  };
  totals.profit = totals.distributions.minus(totals.returnOfCapital);
  const last = periods[periods.length - 1];

  return {
    periods,
    totals,
    metrics: {
      gpShareOfProfit: totals.profit.gt(0) ? totals.gp.dividedBy(totals.profit).toNumber() : null,
      lpMultiple: totals.contributions.gt(0) ? totals.lp.dividedBy(totals.contributions).toNumber() : null,
      lpIrr: xirr(lpFlows),
    },
    milestones: {
      firstContribution: firstDay === null ? null : new Date(firstDay * MS_PER_DAY).toISOString().slice(0, 10),
      capitalReturned: milestones.capitalReturned ?? null,
      hurdlesCleared: hurdles.map((_, k) => milestones[`hurdle${k}`] ?? null),
      catchUpComplete: milestones.catchUpComplete ?? null,
      firstCarry: milestones.firstCarry ?? null,
    },
    ending: {
      asOf: last?.date ?? null,
      unreturnedCapital: last?.unreturnedCapital ?? ZERO,
      unpaidPreferred: hurdles.map((_, k) => sum([...pools.values()].map((pool) => pool.pref[k]))),
    },
  };
}

export function runScenario(terms: TermsInput, cashFlows: CashFlowInput[]): ScenarioResult {
  if (terms.style !== 'european' && terms.style !== 'american') throw new Error('Waterfall style must be european or american');
  if (terms.compounding !== 'simple' && terms.compounding !== 'compound') throw new Error('Compounding must be simple or compound');
  const hurdles = parseTerms(terms);
  const result = simulate(hurdles, terms, cashFlows);
  if (terms.style === 'american') {
    const wholeFundGp = simulate(hurdles, { ...terms, style: 'european' }, cashFlows).totals.gp;
    result.clawback = { wholeFundGp, exposure: Decimal.max(result.totals.gp.minus(wholeFundGp), ZERO) };
  }
  return result;
}

/** The result as JSON: money as strings with two decimals, everything else unchanged. */
export function toJson(value: unknown): unknown {
  if (Decimal.isDecimal(value)) return (value as Decimal).toFixed(2);
  if (Array.isArray(value)) return value.map(toJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, toJson(entry)]));
  }
  return value;
}
