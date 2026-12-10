import { Op } from 'sequelize';
import { Decimal } from 'decimal.js';
import Fund from '../models/Fund';
import CapitalActivity from '../models/CapitalActivity';
import CapitalAllocation from '../models/CapitalAllocation';
import FundTransaction from '../models/Transaction';
import { CashFlowInput, TermsInput, runScenario } from './scenarioEngine';
import { AppError } from '../middleware/errorHandler';

export type PreferredReturnDateBasis = 'payment_date' | 'call_date';

const isFraction = (value: unknown): boolean => {
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  const text = String(value).trim();
  if (!text) return false;
  try {
    const n = new Decimal(text);
    return n.isFinite() && n.gte(0) && n.lte(1);
  } catch {
    return false;
  }
};

/** Checks that a stored JSONB value is a complete, runnable TermsInput structure. */
export function isValidWaterfallTerms(value: unknown): value is TermsInput {
  if (!value || typeof value !== 'object') return false;
  const terms = value as Record<string, unknown>;
  if (terms.style !== 'european' && terms.style !== 'american') return false;
  if (terms.compounding !== 'simple' && terms.compounding !== 'compound') return false;
  if (!Array.isArray(terms.hurdles) || terms.hurdles.length < 1 || terms.hurdles.length > 6) return false;
  return terms.hurdles.every((h) =>
    Boolean(h && typeof h === 'object') &&
    isFraction((h as Record<string, unknown>).rate) &&
    isFraction((h as Record<string, unknown>).carry) &&
    isFraction((h as Record<string, unknown>).catchUp)
  );
}

/** Normalizes and validates waterfall terms through the scenario engine rules, throwing AppError(400) if invalid. */
export function normalizeAndValidateWaterfallTerms(raw: unknown): TermsInput {
  if (!isValidWaterfallTerms(raw)) {
    throw new AppError('Waterfall terms must specify style (european/american), compounding (simple/compound), and 1-6 valid hurdles', 400);
  }
  const normalized: TermsInput = {
    style: raw.style,
    compounding: raw.compounding,
    hurdles: raw.hurdles.map((h) => ({
      rate: String(h.rate),
      carry: String(h.carry),
      catchUp: String(h.catchUp),
    })),
  };
  try {
    runScenario(normalized, []);
  } catch (error) {
    throw new AppError(error instanceof Error ? error.message : 'Invalid waterfall terms', 400);
  }
  return normalized;
}

/**
 * What a fund's own waterfall runs: the fund's adopted `waterfallTerms` when set,
 * otherwise its preferred return and carry as one whole-fund hurdle, simple interest,
 * full GP catch-up. The fund waterfall and the scenarios base case both read these,
 * so the two cannot disagree.
 */
export function fundTerms(fund: Fund): TermsInput {
  if (isValidWaterfallTerms(fund.waterfallTerms)) {
    return {
      style: fund.waterfallTerms.style,
      compounding: fund.waterfallTerms.compounding,
      hurdles: fund.waterfallTerms.hurdles.map((h) => ({
        rate: String(h.rate),
        carry: String(h.carry),
        catchUp: String(h.catchUp),
      })),
    };
  }
  return {
    style: 'european',
    compounding: 'simple',
    hurdles: [{ rate: fund.preferredReturnRate, carry: fund.carriedInterestRate, catchUp: '1' }],
  };
}

const day = (date: Date | string) => new Date(date).toISOString().slice(0, 10);

/**
 * The fund's approved or completed capital calls and distributions as dated cash
 * flows, oldest first. A capital call counts for what investors have paid on it:
 * capital that was never paid in cannot be returned or earn a preferred return.
 *
 * By default (`payment_date`), each payment is dated when cash was received
 * (using individual payment transactions when present, falling back to the
 * allocation's `paidDate` and then the call's `eventDate`). When the fund is
 * configured for `call_date`, paid capital is dated on the capital call's
 * `eventDate`. `through` keeps cash flows dated on or before it. `exclude` drops
 * one activity, such as the distribution being calculated.
 */
export async function fundCashFlows(
  fundId: number,
  options: { through?: Date; exclude?: number; dateBasis?: PreferredReturnDateBasis } = {},
): Promise<CashFlowInput[]> {
  let dateBasis = options.dateBasis;
  if (!dateBasis) {
    const fund = await Fund.findByPk(fundId, { attributes: ['id', 'preferredReturnDateBasis'] });
    dateBasis = fund?.preferredReturnDateBasis === 'call_date' ? 'call_date' : 'payment_date';
  }
  const throughDay = options.through ? day(options.through) : null;

  const where: Record<string | symbol, unknown> = {
    fundId,
    eventType: { [Op.in]: ['capital_call', 'distribution'] },
    status: { [Op.in]: ['approved', 'completed'] },
  };
  if (options.through && dateBasis === 'call_date') where.eventDate = { [Op.lte]: options.through };
  if (options.exclude) where.id = { [Op.ne]: options.exclude };
  // A later close's true-up moves capital between investors: the fund neither gains nor returns any.
  const activities = (await CapitalActivity.findAll({ where, order: [['eventDate', 'ASC'], ['id', 'ASC']] }))
    .filter((activity) => !activity.metadata?.equalization);
  const calls = activities.filter((activity) => activity.eventType === 'capital_call').map((activity) => activity.id);

  const payments = calls.length
    ? await CapitalAllocation.findAll({ where: { capitalActivityId: { [Op.in]: calls } }, order: [['id', 'ASC']] })
    : [];
  const allocsByCall = new Map<number, CapitalAllocation[]>();
  for (const payment of payments) {
    const list = allocsByCall.get(payment.capitalActivityId) ?? [];
    list.push(payment);
    allocsByCall.set(payment.capitalActivityId, list);
  }

  const txsByCall = new Map<number, FundTransaction[]>();
  if (dateBasis === 'payment_date' && calls.length) {
    const txs = await FundTransaction.findAll({
      where: {
        fundId,
        capitalActivityId: { [Op.in]: calls },
        transactionType: 'capital_call',
        isReversed: false,
      },
      order: [['effectiveDate', 'ASC'], ['id', 'ASC']],
    });
    for (const tx of txs) {
      if (!tx.capitalActivityId) continue;
      const list = txsByCall.get(tx.capitalActivityId) ?? [];
      list.push(tx);
      txsByCall.set(tx.capitalActivityId, list);
    }
  }

  const flows: CashFlowInput[] = [];
  for (const activity of activities) {
    const deal = activity.metadata?.deal ? String(activity.metadata.deal) : undefined;
    if (activity.eventType === 'distribution') {
      const amount = new Decimal(activity.totalAmount || '0');
      const date = day(activity.eventDate);
      if (amount.gt(0) && (!throughDay || date <= throughDay)) {
        flows.push({ date, type: 'distribution', amount: amount.toFixed(2), ...(deal ? { deal } : {}) });
      }
      continue;
    }

    const allocs = allocsByCall.get(activity.id) ?? [];
    const totalPaid = allocs.reduce((sum, p) => sum.plus(p.paidAmount || '0'), new Decimal(0));
    if (totalPaid.lte(0)) continue;

    if (dateBasis === 'call_date') {
      const date = day(activity.eventDate);
      if (!throughDay || date <= throughDay) {
        flows.push({ date, type: 'contribution', amount: totalPaid.toFixed(2), ...(deal ? { deal } : {}) });
      }
      continue;
    }

    // payment_date: prefer individual payment transactions when they account for the full paid amount
    // (preserving multi-instalment dates even across secondary transfers); otherwise use each allocation's paidDate.
    const txs = txsByCall.get(activity.id) ?? [];
    const txTotal = txs.reduce((sum, tx) => sum.plus(tx.amount || '0'), new Decimal(0));
    const byDate = new Map<string, Decimal>();
    if (txs.length > 0 && txTotal.equals(totalPaid)) {
      for (const tx of txs) {
        const amt = new Decimal(tx.amount || '0');
        if (amt.lte(0)) continue;
        const d = day(tx.effectiveDate ?? tx.transactionDate);
        byDate.set(d, (byDate.get(d) ?? new Decimal(0)).plus(amt));
      }
    } else {
      for (const alloc of allocs) {
        const amt = new Decimal(alloc.paidAmount || '0');
        if (amt.lte(0)) continue;
        const d = day(alloc.paidDate ?? activity.eventDate);
        byDate.set(d, (byDate.get(d) ?? new Decimal(0)).plus(amt));
      }
    }

    for (const [date, amount] of [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (amount.gt(0) && (!throughDay || date <= throughDay)) {
        flows.push({ date, type: 'contribution', amount: amount.toFixed(2), ...(deal ? { deal } : {}) });
      }
    }
  }

  flows.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.type === b.type ? 0 : a.type === 'contribution' ? -1 : 1) ||
      (a.deal ?? '').localeCompare(b.deal ?? ''),
  );
  return flows;
}
