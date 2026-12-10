// What finalizing a later close would charge and hand back, investor by investor and call by
// call: a preview while the close is a draft, and what was recorded once it is finalized.
// The arithmetic is in closingEqualization.ts; finalize and reopen are in closingFinalize.ts.
import { Decimal } from 'decimal.js';
import { Op, Transaction as DbTransaction } from 'sequelize';
import { CapitalActivity, Closing, ClosingLine, Commitment, EqualizationLine, Fund, InvestorEntity } from '../models';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import { AppError } from '../middleware/errorHandler';
import closingService from './ClosingService';
import { EqualizationRow, PriorCall, equalize } from './closingEqualization';
import { equalizationOf } from './equalizationHooks';

const ZERO = new Decimal(0);
const day = (date: Date | string) => new Date(date).toISOString().slice(0, 10);
const add = (values: Decimal.Value[]) => values.reduce<Decimal>((sum, value) => sum.plus(value), ZERO);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * Paid-in capital on each ordinary capital call of the fund, by commitment: what was paid on
 * the call (less any fee outside commitment), moved by the true-ups of earlier closes.
 */
async function priorCalls(fundId: number, transaction?: DbTransaction) {
  const activities = (await CapitalActivity.findAll({
    where: { fundId, eventType: 'capital_call', status: { [Op.in]: ['approved', 'completed'] } },
    order: [['eventDate', 'ASC'], ['id', 'ASC']],
    transaction,
  })).filter((activity) => !equalizationOf(activity));
  const shares = new Map(activities.map((activity) => [activity.id, new Map<number, Decimal>()]));
  const move = (activityId: number, commitmentId: number, amount: Decimal) => {
    const call = shares.get(activityId);
    if (call) {
      call.set(commitmentId, (call.get(commitmentId) ?? ZERO).plus(amount));
    }
  };

  const allocations = await CapitalAllocation.findAll({
    where: { capitalActivityId: activities.map((activity) => activity.id), status: { [Op.ne]: 'waived' } },
    transaction,
  });
  for (const allocation of allocations) {
    const fee = (allocation as { feeOutsideCommitment?: string }).feeOutsideCommitment || 0;
    move(allocation.capitalActivityId, allocation.commitmentId, Decimal.max(new Decimal(allocation.paidAmount || 0).minus(fee), 0));
  }
  const earlier = await EqualizationLine.findAll({
    include: [{ model: Closing, as: 'closing', attributes: [], required: true, where: { fundId, status: 'completed' } }],
    transaction,
  });
  for (const line of earlier) {
    move(line.sourceActivityId, line.commitmentId, new Decimal(line.capital).times(line.lineType === 'catch_up' ? 1 : -1));
  }

  const calls: PriorCall[] = activities.map((activity) => ({
    id: activity.id,
    date: day(activity.dueDate ?? activity.eventDate),
    shares: shares.get(activity.id)!,
  }));
  return { activities, calls };
}

/** Why the fund's books are not settled enough to true up a close. Empty when they are. */
async function blockers(fundId: number, transaction?: DbTransaction): Promise<string[]> {
  const open = await CapitalActivity.findAll({
    where: {
      fundId,
      eventType: { [Op.in]: ['capital_call', 'distribution'] },
      status: { [Op.in]: ['draft', 'pending', 'approved'] },
    },
    order: [['eventDate', 'ASC'], ['id', 'ASC']],
    transaction,
  });
  const reasons: string[] = [];
  for (const activity of open) {
    const isCall = activity.eventType === 'capital_call';
    if (!isCall && !equalizationOf(activity)) {
      continue;
    }
    const kind = equalizationOf(activity) ? (isCall ? 'Equalization call' : 'Equalization distribution') : 'Capital call';
    if (activity.status !== 'approved') {
      reasons.push(
        isCall && !equalizationOf(activity)
          ? `${kind} ${activity.eventNumber} is a draft. Approve it and record its payments, or delete it: its allocations were worked out before this close.`
          : `${kind} ${activity.eventNumber} of an earlier close has not been approved and settled.`
      );
      continue;
    }
    const where = { capitalActivityId: activity.id };
    const unsettled = isCall
      ? await CapitalAllocation.count({ where: { ...where, status: { [Op.notIn]: ['paid', 'waived'] } }, transaction })
      : await DistributionAllocation.count({ where: { ...where, status: { [Op.notIn]: ['paid', 'cancelled'] } }, transaction });
    if (unsettled) {
      reasons.push(
        isCall
          ? `${kind} ${activity.eventNumber} has ${plural(unsettled, 'unpaid allocation')}.`
          : `${kind} ${activity.eventNumber} has ${plural(unsettled, 'allocation')} not paid out yet.`
      );
    }
  }
  return reasons;
}

export interface Workings {
  closing: Closing;
  fund: Fund;
  lines: ClosingLine[];
  existing: Commitment[];
  activities: CapitalActivity[];
  calls: PriorCall[];
  rows: EqualizationRow[];
  totalBefore: Decimal;
  totalAfter: Decimal;
  capital: Decimal;
  interest: Decimal;
  blockers: string[];
}

/** Everything the true-up of a close is worked out from, and its result. */
export async function work(closingId: number, transaction?: DbTransaction): Promise<Workings> {
  const closing = await closingService.get(closingId, transaction);
  const fund = (await Fund.findByPk(closing.fundId, { transaction })) as Fund;
  const lines: ClosingLine[] = (closing as any).lines ?? [];
  const existing = await Commitment.findAll({
    where: { fundId: fund.id, status: { [Op.in]: ['active', 'suspended'] } },
    include: [{ model: InvestorEntity, as: 'investorEntity', attributes: ['id', 'name'] }],
    order: [['id', 'ASC']],
    transaction,
  });
  const { activities, calls } = await priorCalls(fund.id, transaction);
  const result = equalize({
    closeDate: day(closing.closingDate),
    rate: closing.equalizationInterestRate ?? '0',
    calls,
    existing: existing.map((commitment) => ({ commitmentId: commitment.id, amount: commitment.commitmentAmount })),
    lines: lines.map((line) => ({ commitmentId: line.commitmentId, amount: line.amount })),
  });
  return {
    closing, fund, lines, existing, activities, calls,
    rows: result.rows,
    totalBefore: add(existing.map((commitment) => commitment.commitmentAmount)),
    totalAfter: result.totalCommitments,
    capital: result.capital,
    interest: result.interest,
    blockers: await blockers(fund.id, transaction),
  };
}

export const sumOf = (rows: Array<{ capital: Decimal.Value; interest: Decimal.Value }>) => ({
  capital: add(rows.map((row) => row.capital)),
  interest: add(rows.map((row) => row.interest)),
});

/**
 * What finalizing a draft close would charge and hand back, investor by investor and call by
 * call. For a finalized close it shows what was recorded and where the two activities stand.
 */
export async function previewEqualization(closingId: number) {
  const closing = await closingService.get(closingId);
  if (closing.closingType === 'initial') {
    throw new AppError('The initial close has nothing before it to equalize', 400);
  }
  if (closing.status === 'completed') {
    return recorded(closing);
  }
  const w = await work(closingId);
  const byId = new Map(w.existing.map((commitment) => [commitment.id, commitment]));
  const lineOf = new Map(w.lines.map((line) => [line.commitmentId, line]));
  const ids = [...new Set([...w.lines.map((line) => line.commitmentId), ...w.existing.map((commitment) => commitment.id)])];

  const investors = ids.map((commitmentId) => {
    const line = lineOf.get(commitmentId);
    const commitment = byId.get(commitmentId) ?? (line as any).commitment as Commitment;
    const charged = sumOf(w.rows.filter((row) => row.commitmentId === commitmentId && row.kind === 'catch_up'));
    const returned = sumOf(w.rows.filter((row) => row.commitmentId === commitmentId && row.kind === 'refund'));
    const before = line?.lineType === 'new' ? ZERO : new Decimal(commitment.commitmentAmount);
    const after = before.plus(line?.amount ?? 0);
    const paidIn = new Decimal(commitment.capitalCalled).plus(charged.capital).minus(returned.capital);
    return {
      commitmentId,
      investorEntityId: commitment.investorEntityId,
      investorName: commitment.investorEntity?.name,
      role: line ? line.lineType : 'existing',
      commitmentBefore: before.toFixed(2),
      added: new Decimal(line?.amount ?? 0).toFixed(2),
      commitmentAfter: after.toFixed(2),
      paidInBefore: new Decimal(commitment.capitalCalled).toFixed(2),
      catchUp: charged.capital.toFixed(2),
      interestCharged: charged.interest.toFixed(2),
      refund: returned.capital.toFixed(2),
      interestReceived: returned.interest.toFixed(2),
      paidInAfter: paidIn.toFixed(2),
      calledPercentAfter: after.gt(0) ? paidIn.div(after).times(100).toFixed(4) : '0.0000',
    };
  });

  return {
    closingId: w.closing.id,
    status: w.closing.status,
    closingDate: day(w.closing.closingDate),
    rate: w.closing.equalizationInterestRate ?? '0.0000',
    totalCommitmentsBefore: w.totalBefore.toFixed(2),
    totalCommitmentsAfter: w.totalAfter.toFixed(2),
    catchUp: w.capital.toFixed(2),
    interest: w.interest.toFixed(2),
    calls: callSummaries(w.activities, w.rows, w.calls),
    investors,
    blockers: w.blockers,
    activities: null,
  };
}

function callSummaries(
  activities: CapitalActivity[],
  rows: Array<{ callId: number; kind: string; capital: Decimal.Value; interest: Decimal.Value; days: number }>,
  calls?: PriorCall[]
) {
  return activities
    .map((activity) => {
      const charged = rows.filter((row) => row.callId === activity.id && row.kind === 'catch_up');
      const paid = calls?.find((call) => call.id === activity.id);
      return {
        id: activity.id,
        eventNumber: activity.eventNumber,
        interestFrom: day(activity.dueDate ?? activity.eventDate),
        days: charged[0]?.days ?? 0,
        paidIn: paid ? add([...paid.shares.values()]).toFixed(2) : null,
        catchUp: sumOf(charged).capital.toFixed(2),
        interest: sumOf(charged).interest.toFixed(2),
      };
    })
    .filter((call) => call.paidIn !== null || Number(call.catchUp) > 0);
}

async function recorded(closing: Closing) {
  const lines: ClosingLine[] = (closing as any).lines ?? [];
  const stored = await EqualizationLine.findAll({ where: { closingId: closing.id }, order: [['id', 'ASC']] });
  const rows = stored.map((line) => ({
    commitmentId: line.commitmentId, callId: line.sourceActivityId, kind: line.lineType,
    capital: line.capital, interest: line.interest, days: line.days,
  }));
  const ids = [...new Set([...lines.map((line) => line.commitmentId), ...rows.map((row) => row.commitmentId)])];
  const commitments = new Map((await Commitment.findAll({
    where: { id: ids },
    include: [{ model: InvestorEntity, as: 'investorEntity', attributes: ['id', 'name'] }],
  })).map((commitment) => [commitment.id, commitment]));
  const lineOf = new Map(lines.map((line) => [line.commitmentId, line]));
  const summary = closing.capitalEqualization ?? {};
  const activityIds = [summary.callActivityId, summary.distributionActivityId].filter(Boolean);
  const [call, distribution] = await Promise.all(
    [summary.callActivityId, summary.distributionActivityId].map((id: number | undefined) => (id ? CapitalActivity.findByPk(id) : null))
  );
  const state = (activity: CapitalActivity | null) =>
    activity && { id: activity.id, eventNumber: activity.eventNumber, status: activity.status, totalAmount: activity.totalAmount };
  const sources = await CapitalActivity.findAll({ where: { id: [...new Set(rows.map((row) => row.callId))] }, order: [['eventDate', 'ASC'], ['id', 'ASC']] });

  return {
    closingId: closing.id,
    status: closing.status,
    closingDate: day(closing.closingDate),
    rate: closing.equalizationInterestRate ?? '0.0000',
    totalCommitmentsBefore: new Decimal(closing.totalCommitments).minus(closing.newCommitments).toFixed(2),
    totalCommitmentsAfter: new Decimal(closing.totalCommitments).toFixed(2),
    catchUp: new Decimal(summary.catchUp ?? 0).toFixed(2),
    interest: new Decimal(summary.interest ?? 0).toFixed(2),
    calls: callSummaries(sources, rows),
    investors: ids.map((commitmentId) => {
      const commitment = commitments.get(commitmentId);
      const line = lineOf.get(commitmentId);
      const charged = sumOf(rows.filter((row) => row.commitmentId === commitmentId && row.kind === 'catch_up'));
      const returned = sumOf(rows.filter((row) => row.commitmentId === commitmentId && row.kind === 'refund'));
      return {
        commitmentId,
        investorEntityId: commitment?.investorEntityId,
        investorName: commitment?.investorEntity?.name,
        role: line ? line.lineType : 'existing',
        added: new Decimal(line?.amount ?? 0).toFixed(2),
        catchUp: charged.capital.toFixed(2),
        interestCharged: charged.interest.toFixed(2),
        refund: returned.capital.toFixed(2),
        interestReceived: returned.interest.toFixed(2),
      };
    }),
    blockers: [],
    activities: activityIds.length ? { call: state(call), distribution: state(distribution) } : null,
  };
}
