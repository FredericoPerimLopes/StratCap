import { Decimal } from 'decimal.js';
import { FeeSegment } from './feeTerms';

export interface TrailSource {
  label: string;
  amount: string;
  date?: string;
  reference?: string;
}

export interface PricedSegment extends FeeSegment {
  basisAmount: Decimal;
  fee: Decimal;
  sourceKind: 'commitments' | 'fee_basis' | 'custom';
  sources: TrailSource[];
}

interface TrailInput {
  fund: { id: number; name: string; managementFeeRate: string; investmentPeriodEnd?: string; postPeriodFeeRate?: string | null; postPeriodFeeBasis?: string | null };
  periodStart: string;
  periodEnd: string;
  segments: PricedSegment[];
  gross: Decimal;
  offsets: { total: Decimal; items: TrailSource[] };
  waivers: { total: Decimal; items: TrailSource[] };
  net: Decimal;
}

const basisFormula = (segment: PricedSegment, end: string): string => {
  if (segment.sourceKind === 'custom') return 'custom basis amount provided at calculation time';
  if (segment.sourceKind === 'commitments') return `sum of commitments dated on or before ${end}`;
  return `latest ${segment.basisType} basis on or before ${end}`;
};
const phaseName = (segment: PricedSegment) => (segment.phase === 'investment_period' ? 'investment period' : 'after the investment period');

/** The working behind a management fee: every number it rests on, with its formula and sources. */
export function managementFeeTrail(input: TrailInput) {
  const { fund, segments, gross, offsets, waivers, net } = input;
  const stepped = segments.length > 1 || segments[0].phase === 'post_investment_period';
  const steps: Array<{ label: string; formula: string; result: string | number; sources?: TrailSource[] }> = [];

  if (!stepped) {
    const [only] = segments;
    const annualizedRate = new Decimal(only.rate).times(only.days).dividedBy(365);
    steps.push(
      { label: 'Basis', formula: only.sourceKind === 'commitments' ? 'sum of commitments dated on or before the period end' : basisFormula(only, 'the period end'), result: only.basisAmount.toString(), sources: only.sources },
      { label: 'Period days', formula: 'period end − period start + 1 (both dates inclusive)', result: only.days },
      { label: 'Annualized rate', formula: `${new Decimal(only.rate).toString()} × ${only.days} / 365`, result: annualizedRate.toString() },
      { label: 'Gross fee', formula: `${only.basisAmount.toString()} × ${annualizedRate.toString()}`, result: gross.toString() },
    );
  } else {
    steps.push({
      label: 'Step-down',
      formula: `the investment period ends ${fund.investmentPeriodEnd}: the fund rate applies through that day, the post-period rate and basis from the next`,
      result: segments.length > 1 ? `${segments.length} parts, split by days` : 'whole period is after the investment period',
    });
    for (const segment of segments) {
      steps.push(
        { label: `Basis, ${phaseName(segment)}`, formula: basisFormula(segment, segment.endDate), result: segment.basisAmount.toString(), sources: segment.sources },
        {
          label: `Fee, ${phaseName(segment)}`,
          formula: `${segment.basisAmount.toString()} × ${new Decimal(segment.rate).toString()} × ${segment.days} / 365 (${segment.startDate} to ${segment.endDate}, ${segment.days} days)`,
          result: segment.fee.toString(),
        },
      );
    }
    steps.push({ label: 'Gross fee', formula: 'sum of the parts', result: gross.toString() });
  }

  steps.push(
    { label: 'Approved offsets', formula: 'sum of approved fee offsets against this calculation', result: offsets.total.toString(), sources: offsets.items },
    { label: 'Approved waivers', formula: 'sum of approved active fee waivers against this calculation', result: waivers.total.toString(), sources: waivers.items },
    { label: 'Net fee', formula: 'gross fee − offsets − waivers (not below zero)', result: net.toString() },
  );

  return {
    headline: stepped
      ? 'net fee = Σ (basis × rate × days / 365) for each part of the period − approved offsets − approved waivers'
      : 'net fee = (basis × annualized rate) − approved offsets − approved waivers',
    inputs: {
      fund,
      feeType: 'management',
      period: { startDate: input.periodStart, endDate: input.periodEnd, dayCount: 'actual/365, inclusive of both period dates' },
    },
    steps,
  };
}
