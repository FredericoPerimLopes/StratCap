import { Op } from 'sequelize';
import { Decimal } from 'decimal.js';
import Fund from '../models/Fund';
import CapitalActivity from '../models/CapitalActivity';
import CapitalAllocation from '../models/CapitalAllocation';
import { CashFlowInput, TermsInput } from './scenarioEngine';

/**
 * What a fund's own waterfall runs: the fund's preferred return and carry as one
 * whole-fund hurdle, simple interest, full GP catch-up. The fund waterfall and the
 * scenarios base case both read these, so the two cannot disagree.
 */
export function fundTerms(fund: Fund): TermsInput {
  return {
    style: 'european',
    compounding: 'simple',
    hurdles: [{ rate: fund.preferredReturnRate, carry: fund.carriedInterestRate, catchUp: '1' }],
  };
}

const day = (date: Date | string) => new Date(date).toISOString().slice(0, 10);

/**
 * The fund's approved or completed capital calls and distributions as dated cash
 * flows, oldest first. A capital call counts for what investors have paid on it,
 * dated on the call: capital that was never paid in cannot be returned or earn a
 * preferred return. `through` keeps those dated on or before it. `exclude` drops
 * one activity, such as the distribution being calculated.
 */
export async function fundCashFlows(
  fundId: number,
  options: { through?: Date; exclude?: number } = {},
): Promise<CashFlowInput[]> {
  const where: Record<string | symbol, unknown> = {
    fundId,
    eventType: { [Op.in]: ['capital_call', 'distribution'] },
    status: { [Op.in]: ['approved', 'completed'] },
  };
  if (options.through) where.eventDate = { [Op.lte]: options.through };
  if (options.exclude) where.id = { [Op.ne]: options.exclude };
  const activities = await CapitalActivity.findAll({ where, order: [['eventDate', 'ASC'], ['id', 'ASC']] });
  const calls = activities.filter((activity) => activity.eventType === 'capital_call').map((activity) => activity.id);
  const payments = await CapitalAllocation.findAll({ where: { capitalActivityId: { [Op.in]: calls } } });
  const paid = new Map<number, Decimal>();
  for (const payment of payments) {
    paid.set(payment.capitalActivityId, (paid.get(payment.capitalActivityId) ?? new Decimal(0)).plus(payment.paidAmount || '0'));
  }

  return activities
    .map((activity): CashFlowInput => ({
      date: day(activity.eventDate),
      type: activity.eventType === 'capital_call' ? 'contribution' : 'distribution',
      amount: activity.eventType === 'capital_call' ? (paid.get(activity.id) ?? new Decimal(0)).toFixed(2) : activity.totalAmount,
    }))
    .filter((flow) => Number(flow.amount) > 0);
}
