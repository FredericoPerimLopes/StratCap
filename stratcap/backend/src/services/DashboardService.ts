import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import Fund from '../models/Fund';
import Commitment from '../models/Commitment';
import { fundCashFlows } from './fundWaterfall';
import { xirr } from './scenarioEngine';
import portfolio from './PortfolioService';

const dayNumber = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
const ratio = (top: Decimal, bottom: Decimal) => (bottom.gt(0) ? Number(top.dividedBy(bottom).toFixed(4)) : null);

/** A fund's cash flows through a date and what it still holds then: the portfolio at value plus cash not yet invested or paid out. */
export async function fundValueHeld(fundId: number, asOf: string) {
  const flows = await fundCashFlows(fundId, { through: new Date(`${asOf}T23:59:59Z`) });
  const paidIn = flows.filter((f) => f.type === 'contribution').reduce((sum, f) => sum.plus(f.amount), new Decimal(0));
  const distributed = flows.filter((f) => f.type === 'distribution').reduce((sum, f) => sum.plus(f.amount), new Decimal(0));
  const held = await portfolio.portfolioAsOf(fundId, asOf);
  // Cash not yet invested or paid out. A credit line drawn and owed cancels out, so it needs no term here.
  // Fees and expenses are not recorded, so this overstates cash by what they cost; it never goes below zero.
  const cashLeft = Decimal.max(paidIn.plus(held.realized).minus(held.cost).minus(distributed), 0);
  const valueHeld = new Decimal(held.unrealized).plus(cashLeft);
  return { flows, paidIn, distributed, held, cashLeft, valueHeld };
}

/**
 * The figures on the dashboard, per fund and for all funds together. Paid-in and distributed
 * come from approved or completed capital activities (the same cash flows the waterfall uses).
 * Value held is the recorded portfolio at value plus the cash not yet invested or paid out
 * (paid in + realized proceeds − cost − distributed). Fees and expenses are not recorded, so it
 * is an estimate; the multiples and IRR count it as the value still to come.
 */
export async function dashboardSummary(asOf = new Date().toISOString().slice(0, 10)) {
  const funds = await Fund.findAll({ order: [['name', 'ASC']] });
  const commitments = await Commitment.findAll({ where: { status: { [Op.in]: ['active', 'suspended'] } } });
  const pooled: Array<{ day: number; amount: number }> = [];
  const totals = { committed: new Decimal(0), unfunded: new Decimal(0), paidIn: new Decimal(0), distributed: new Decimal(0), valueHeld: new Decimal(0) };

  const rows = [];
  for (const fund of funds) {
    const mine = commitments.filter((commitment) => commitment.fundId === fund.id);
    const committed = mine.reduce((sum, c) => sum.plus(c.commitmentAmount || 0), new Decimal(0));
    const called = mine.reduce((sum, c) => sum.plus(c.capitalCalled || 0), new Decimal(0));
    const { flows, paidIn, distributed, held, cashLeft, valueHeld } = await fundValueHeld(fund.id, asOf);

    // Investor cash flows: paid in is money out, distributions money back, and what is still held counts as returned today.
    const cash = flows.map((f) => ({ day: dayNumber(f.date), amount: (f.type === 'contribution' ? -1 : 1) * Number(f.amount) }));
    if (valueHeld.gt(0)) cash.push({ day: dayNumber(asOf), amount: valueHeld.toNumber() });
    cash.sort((a, b) => a.day - b.day);
    pooled.push(...cash);

    const unfunded = Decimal.max(committed.minus(called), 0);
    totals.committed = totals.committed.plus(committed);
    totals.unfunded = totals.unfunded.plus(unfunded);
    totals.paidIn = totals.paidIn.plus(paidIn);
    totals.distributed = totals.distributed.plus(distributed);
    totals.valueHeld = totals.valueHeld.plus(valueHeld);

    rows.push({
      id: fund.id,
      name: fund.name,
      code: fund.code,
      status: fund.status,
      investors: new Set(mine.map((c) => c.investorEntityId)).size,
      committed: committed.toFixed(2),
      unfunded: unfunded.toFixed(2),
      paidIn: paidIn.toFixed(2),
      distributed: distributed.toFixed(2),
      portfolio: new Decimal(held.unrealized).toFixed(2),
      cash: cashLeft.toFixed(2),
      valueHeld: valueHeld.toFixed(2),
      tvpi: ratio(distributed.plus(valueHeld), paidIn),
      dpi: ratio(distributed, paidIn),
      irr: xirr(cash),
    });
  }

  pooled.sort((a, b) => a.day - b.day);
  return {
    asOf,
    funds: rows,
    totals: {
      funds: funds.length,
      openFunds: funds.filter((fund) => fund.status !== 'closed').length,
      investors: new Set(commitments.map((c) => c.investorEntityId)).size,
      committed: totals.committed.toFixed(2),
      unfunded: totals.unfunded.toFixed(2),
      paidIn: totals.paidIn.toFixed(2),
      distributed: totals.distributed.toFixed(2),
      valueHeld: totals.valueHeld.toFixed(2),
      tvpi: ratio(totals.distributed.plus(totals.valueHeld), totals.paidIn),
      dpi: ratio(totals.distributed, totals.paidIn),
      irr: xirr(pooled),
    },
  };
}
