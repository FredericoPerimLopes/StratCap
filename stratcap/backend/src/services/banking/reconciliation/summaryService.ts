import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import CapitalAllocation from '../../../models/CapitalAllocation';
import CapitalActivity from '../../../models/CapitalActivity';
import InvestorEntity from '../../../models/InvestorEntity';
import PaymentInstruction from '../../../models/PaymentInstruction';
import BankStatement from '../../../models/BankStatement';
import BankStatementLine, { MATCH_STATUSES } from '../../../models/BankStatementLine';

export const AGING_BUCKETS = ['not_yet_due', '1_30', '31_60', '61_90', 'over_90'] as const;
type Bucket = typeof AGING_BUCKETS[number];

export function agingBucket(dueDate: string | null, asOf: string): { bucket: Bucket; daysPastDue: number } {
  if (!dueDate) return { bucket: 'not_yet_due', daysPastDue: 0 };
  const days = Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86_400_000);
  if (days <= 0) return { bucket: 'not_yet_due', daysPastDue: Math.max(days, 0) };
  if (days <= 30) return { bucket: '1_30', daysPastDue: days };
  if (days <= 60) return { bucket: '31_60', daysPastDue: days };
  if (days <= 90) return { bucket: '61_90', daysPastDue: days };
  return { bucket: 'over_90', daysPastDue: days };
}

const iso = (d: Date | string | null | undefined): string | null => {
  if (!d) return null;
  const date = d instanceof Date ? d : new Date(d);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

export async function reconciliationSummary(fundId: number, from: string, to: string) {
  const lines = await BankStatementLine.findAll({
    where: { fundId, bookingDate: { [Op.between]: [from, to] } },
    attributes: ['matchStatus', 'direction', 'amount', 'matchedAmount'],
  });
  const lineStats: Record<string, { count: number; credits: string; debits: string }> = {};
  for (const status of MATCH_STATUSES) {
    const rows = lines.filter((l) => l.matchStatus === status);
    lineStats[status] = {
      count: rows.length,
      credits: rows.filter((l) => l.direction === 'credit').reduce((s, l) => s.plus(l.amount), new Decimal(0)).toFixed(2),
      debits: rows.filter((l) => l.direction === 'debit').reduce((s, l) => s.plus(l.amount), new Decimal(0)).toFixed(2),
    };
  }

  // Receivables: issued capital calls still owed, aged by days past due as of the period end.
  const allocations = await CapitalAllocation.findAll({
    where: { fundId, status: { [Op.notIn]: ['paid', 'waived'] } },
    include: [
      { model: CapitalActivity, as: 'capitalActivity', where: { eventType: 'capital_call', status: { [Op.in]: ['approved', 'completed'] } }, required: true },
      { model: InvestorEntity, as: 'investorEntity', attributes: ['id', 'name'], required: false },
    ],
  });
  const buckets: Record<Bucket, { count: number; amount: string }> = Object.fromEntries(
    AGING_BUCKETS.map((b) => [b, { count: 0, amount: '0.00' }]),
  ) as any;
  const receivables: any[] = [];
  let totalOutstanding = new Decimal(0);
  for (const a of allocations as any[]) {
    const outstanding = new Decimal(a.allocationAmount).minus(a.paidAmount || 0);
    if (outstanding.lte(0)) continue;
    const due = iso(a.dueDate || a.capitalActivity.dueDate);
    const { bucket, daysPastDue } = agingBucket(due, to);
    buckets[bucket].count++;
    buckets[bucket].amount = new Decimal(buckets[bucket].amount).plus(outstanding).toFixed(2);
    totalOutstanding = totalOutstanding.plus(outstanding);
    receivables.push({
      allocationId: a.id,
      eventNumber: a.capitalActivity.eventNumber,
      investorEntityId: a.investorEntityId,
      investorName: a.investorEntity?.name ?? null,
      currency: a.capitalActivity.currency,
      allocationAmount: new Decimal(a.allocationAmount).toFixed(2),
      paidAmount: new Decimal(a.paidAmount || 0).toFixed(2),
      outstanding: outstanding.toFixed(2),
      dueDate: due,
      daysPastDue,
      bucket,
    });
  }

  const unsettled = await PaymentInstruction.findAll({
    where: { fundId, status: { [Op.in]: ['pending', 'included', 'sent'] } },
    attributes: ['id', 'status', 'amount', 'currency', 'endToEndId', 'creditorName', 'createdAt'],
  });
  const unsettledByCurrency: Record<string, { count: number; amount: string }> = {};
  for (const p of unsettled) {
    const c = (unsettledByCurrency[p.currency] ||= { count: 0, amount: '0.00' });
    c.count++;
    c.amount = new Decimal(c.amount).plus(p.amount).toFixed(2);
  }

  const statements = await BankStatement.findAll({
    where: {
      fundId,
      [Op.or]: [{ toDate: { [Op.between]: [from, to] } }, { fromDate: { [Op.between]: [from, to] } }],
    },
    attributes: ['id', 'statementIdentifier', 'fromDate', 'toDate', 'openingBalance', 'closingBalance', 'computedClosingBalance', 'balanceStatus', 'balanceDifference', 'bankAccountMappingId'],
    order: [['id', 'ASC']],
  });

  return {
    fundId,
    period: { from, to },
    lines: lineStats,
    receivables: {
      asOf: to,
      totalOutstanding: totalOutstanding.toFixed(2),
      buckets,
      items: receivables.sort((a, b) => b.daysPastDue - a.daysPastDue),
    },
    unsettledPayments: {
      count: unsettled.length,
      byCurrency: unsettledByCurrency,
      items: unsettled.map((p) => ({ id: p.id, status: p.status, amount: new Decimal(p.amount).toFixed(2), currency: p.currency, endToEndId: p.endToEndId, beneficiary: p.creditorName })),
    },
    statements: {
      count: statements.length,
      breaks: statements.filter((s) => s.balanceStatus === 'break').map((s) => s.toJSON()),
      notProvided: statements.filter((s) => s.balanceStatus === 'not_provided').length,
    },
  };
}
