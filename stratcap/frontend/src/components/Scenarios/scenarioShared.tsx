// What the scenario list, editor and results have in common. Rates are fractions: 0.08 is 8%.
import { formatCurrency } from '../../utils/formatters';
import { fractionToPercent } from '../../utils/rates';

export interface Hurdle {
  rate: string;
  carry: string;
  catchUp: string;
}

export interface Terms {
  style: 'european' | 'american';
  compounding: 'simple' | 'compound';
  hurdles: Hurdle[];
}

export interface CashFlow {
  date: string;
  type: 'contribution' | 'distribution';
  amount: string;
  deal?: string;
}

export type Milestone = { date: string; years: number } | null;

export interface Step {
  deal?: string;
  tier: 'return_of_capital' | 'preferred_return' | 'catch_up' | 'carry_split';
  hurdle: number;
  amount: string;
  lp: string;
  gp: string;
  basis: string;
}

export interface Period {
  date: string;
  contributions: string;
  distributions: string;
  lp: { returnOfCapital: string; preferredReturn: string; profitShare: string; total: string };
  gp: { catchUp: string; carry: string; total: string };
  cumulativeLp: string;
  cumulativeGp: string;
  unreturnedCapital: string;
  steps: Step[];
}

export interface Result {
  /** Lists leave the periods out. */
  periods?: Period[];
  totals: {
    contributions: string; distributions: string; lp: string; gp: string; returnOfCapital: string;
    preferredReturn: string; lpProfitShare: string; catchUp: string; carry: string; profit: string;
  };
  metrics: { gpShareOfProfit: number | null; lpMultiple: number | null; lpIrr: number | null };
  milestones: {
    firstContribution: string | null;
    capitalReturned: Milestone;
    hurdlesCleared: Milestone[];
    catchUpComplete: Milestone;
    firstCarry: Milestone;
  };
  ending: { asOf: string | null; unreturnedCapital: string; unpaidPreferred: string[] };
  clawback?: { wholeFundGp: string; exposure: string };
}

export interface Scenario {
  id: number;
  fundId: number;
  name: string;
  description?: string | null;
  terms: Terms;
  cashFlows: CashFlow[];
  result: Result;
}

export const STYLE_LABELS: Record<Terms['style'], string> = {
  european: 'European (whole fund)',
  american: 'American (deal by deal)',
};

export const money = (value: string | number) => formatCurrency(Number(value));

/** Whole dollars, for side-by-side comparison. */
export const dollars = (value: string | number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(Number(value));

/** A fraction as a percentage, without trailing zeros: 0.08 is "8%". */
export const rate = (fraction: string | number) => `${fractionToPercent(fraction)}%`;

/** A computed ratio as a percentage with one decimal. */
export const ratio = (value: number | null) => (value === null ? '-' : `${(value * 100).toFixed(1)}%`);

export const multiple = (value: number | null) => (value === null ? '-' : `${value.toFixed(2)}x`);

// Dates are calendar days; formatting them in local time can show the day before.
export const formatDay = (value?: string | null) =>
  value ? new Intl.DateTimeFormat('en-US', { timeZone: 'UTC' }).format(new Date(value)) : '-';

/** How long a milestone took, counted from the first contribution. */
export const timing = (milestone: Milestone) =>
  milestone ? `${milestone.years.toFixed(1)} yrs · ${formatDay(milestone.date)}` : 'Not reached';

/** One line per waterfall: "European · 8% hurdle, 20% carry, 100% catch-up · 12% hurdle, 30% carry". */
export const describeTerms = (terms: Terms) => [
  terms.style === 'european' ? 'European' : 'American',
  ...terms.hurdles.map((h) =>
    `${rate(h.rate)} hurdle, ${rate(h.carry)} carry${Number(h.catchUp) > 0 ? `, ${rate(h.catchUp)} catch-up` : ''}`),
  terms.compounding === 'compound' ? 'compounding' : 'simple',
].join(' · ');

export const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong');
