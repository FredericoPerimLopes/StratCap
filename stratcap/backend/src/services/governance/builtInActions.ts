import { Decimal } from 'decimal.js';
import { Transaction } from 'sequelize';
import CapitalActivity from '../../models/CapitalActivity';
import WaterfallCalculation from '../../models/WaterfallCalculation';
import DistributionEvent from '../../models/DistributionEvent';
import { JournalEntry } from '../../models/JournalEntry';
import type { ApprovalService } from './approvalService';
import { registerFxExecutors } from './fxActions';
import type { ExecutionContext, SubmitInput } from './types';

/**
 * Gate inputs and executors for the existing money-moving endpoints.
 *
 * Each builder snapshots the figure the checker is approving (amount / totals); each executor
 * re-reads the entity and refuses to run if it changed since the request was made, so what gets
 * executed is what was approved. Builders return null when the action would be refused anyway
 * (wrong status, missing row): the endpoint then answers exactly as it did before governance.
 */

export type GateInput = Omit<SubmitInput, 'maker'>;

const sameAmount = (a: unknown, b: unknown): boolean => {
  try {
    return new Decimal(String(a ?? '0')).eq(new Decimal(String(b ?? '0')));
  } catch {
    return false;
  }
};

const changedSinceRequest = (what: string) => new Error(`${what} changed since approval was requested; submit it again`);

const governanceStamp = (ctx: ExecutionContext) => ({
  approvalRequestId: ctx.approvalRequestId,
  makerId: ctx.makerId,
  approverIds: ctx.approverIds,
  executedAt: new Date().toISOString(),
});

// ---------- capital calls & distributions ----------

export const capitalActivityActionType = (activity: { eventType?: string }): string | null => {
  if (activity.eventType === 'capital_call') return 'capital_call_approval';
  if (activity.eventType === 'distribution') return 'distribution_approval';
  return null;
};

export const capitalActivityApprovalInput = (activity: CapitalActivity): GateInput | null => {
  const actionType = capitalActivityActionType(activity);
  if (!actionType || activity.status !== 'draft') return null;
  const label = activity.eventType === 'capital_call' ? 'capital call' : 'distribution';
  return {
    actionType,
    entityType: 'capital_activity',
    entityId: activity.id,
    fundId: activity.fundId,
    amount: activity.totalAmount,
    summary: `Approve ${label} ${activity.eventNumber ?? activity.id} for ${activity.totalAmount}`,
    payload: {
      capitalActivityId: activity.id,
      eventType: activity.eventType,
      eventNumber: activity.eventNumber ?? null,
      totalAmount: String(activity.totalAmount),
    },
  };
};

const executeCapitalActivity = async (payload: Record<string, unknown>, ctx: ExecutionContext) => {
  const activity = await CapitalActivity.findByPk(Number(payload.capitalActivityId));
  if (!activity) throw new Error('Capital activity not found');
  if (activity.eventType !== payload.eventType || !sameAmount(activity.totalAmount, payload.totalAmount)) {
    throw changedSinceRequest('Capital activity');
  }
  // CapitalCallService / DistributionService manage their own writes (no transaction parameter).
  if (activity.eventType === 'capital_call') {
    const { default: CapitalCallService } = await import('../CapitalCallService');
    await new CapitalCallService().approveCapitalCall(activity.id, ctx.actor.id);
  } else {
    const { default: DistributionService } = await import('../DistributionService');
    await new DistributionService().approveDistribution(activity.id, ctx.actor.id);
  }
  await CapitalActivity.update(
    { metadata: { ...(activity.metadata ?? {}), governance: governanceStamp(ctx) } } as any,
    { where: { id: activity.id } },
  );
  return { message: 'Capital activity approved successfully', capitalActivityId: activity.id };
};

// ---------- waterfall ----------

export const waterfallApprovalInput = (calculation: WaterfallCalculation, approvalNotes?: unknown): GateInput => ({
  actionType: 'waterfall_approval',
  entityType: 'waterfall_calculation',
  entityId: calculation.id,
  fundId: calculation.fundId,
  amount: calculation.totalDistribution,
  summary: `Approve waterfall calculation ${calculation.id} distributing ${calculation.totalDistribution}`,
  payload: {
    calculationId: calculation.id,
    totalDistribution: String(calculation.totalDistribution),
    approvalNotes: typeof approvalNotes === 'string' ? approvalNotes : null,
  },
});

const executeWaterfallApproval = async (payload: Record<string, unknown>, ctx: ExecutionContext) => {
  const transaction = ctx.transaction as Transaction;
  const calculation = await WaterfallCalculation.findByPk(Number(payload.calculationId), { transaction, lock: Transaction.LOCK.UPDATE });
  if (!calculation) throw new Error('Waterfall calculation not found');
  if (calculation.status !== 'calculated') throw new Error('Only calculated waterfall calculations can be approved');
  if (!sameAmount(calculation.totalDistribution, payload.totalDistribution)) throw changedSinceRequest('Waterfall calculation');
  const { default: TierAuditService } = await import('../TierAuditService');
  const validation = await new TierAuditService().validateWaterfallCalculation(calculation.id);
  if (!validation.isValid) throw new Error('Cannot approve calculation with validation errors');
  await calculation.update(
    {
      status: 'approved',
      approvedBy: ctx.actor.id,
      approvedAt: new Date(),
      metadata: {
        ...calculation.metadata,
        approvalNotes: payload.approvalNotes ?? undefined,
        approvalTimestamp: new Date().toISOString(),
        governance: governanceStamp(ctx),
      },
    } as any,
    { transaction },
  );
  return { message: 'Waterfall calculation approved successfully', calculationId: calculation.id };
};

export const distributionPaidInput = (event: DistributionEvent, body: Record<string, unknown>): GateInput => ({
  actionType: 'waterfall_distribution_paid',
  entityType: 'distribution_event',
  entityId: event.id,
  amount: event.distributionAmount,
  summary: `Mark distribution event ${event.id} (${event.distributionAmount}) as paid`,
  payload: {
    eventId: event.id,
    distributionAmount: String(event.distributionAmount),
    paymentDate: body.paymentDate ?? null,
    paymentReference: body.paymentReference ?? null,
    notes: body.notes ?? null,
  },
});

const executeDistributionPaid = async (payload: Record<string, unknown>, ctx: ExecutionContext) => {
  const transaction = ctx.transaction as Transaction;
  const event = await DistributionEvent.findByPk(Number(payload.eventId), { transaction, lock: Transaction.LOCK.UPDATE });
  if (!event) throw new Error('Distribution event not found');
  if (!sameAmount(event.distributionAmount, payload.distributionAmount)) throw changedSinceRequest('Distribution event');
  const update: Record<string, unknown> = { paymentStatus: 'paid' };
  if (payload.paymentDate) update.paymentDate = new Date(String(payload.paymentDate));
  if (payload.paymentReference) update.paymentReference = payload.paymentReference;
  if (payload.notes) update.processingNotes = payload.notes;
  update.metadata = { ...(event.metadata ?? {}), governance: governanceStamp(ctx) };
  await event.update(update as any, { transaction });
  return { message: 'Distribution event status updated successfully', eventId: event.id };
};

// ---------- journal entries ----------

export const journalEntryInput = async (
  rawId: unknown,
  mode: 'post' | 'reverse',
  reversalReason?: unknown,
): Promise<GateInput | null> => {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const entry = await JournalEntry.findByPk(id);
  if (!entry) return null;
  if (mode === 'post' ? !entry.canPost() : !entry.canReverse()) return null;
  return {
    actionType: mode === 'post' ? 'journal_entry_post' : 'journal_entry_reverse',
    entityType: 'journal_entry',
    entityId: entry.id,
    fundId: entry.fundId ?? null,
    amount: entry.totalDebitAmount,
    summary: `${mode === 'post' ? 'Post' : 'Reverse'} journal entry ${entry.entryNumber} (${entry.totalDebitAmount}): ${entry.description ?? ''}`,
    payload: {
      journalEntryId: entry.id,
      entryNumber: entry.entryNumber,
      totalDebitAmount: String(entry.totalDebitAmount),
      ...(mode === 'reverse' ? { reversalReason: typeof reversalReason === 'string' ? reversalReason : null } : {}),
    },
  };
};

const executeJournalEntry = (mode: 'post' | 'reverse') => async (payload: Record<string, unknown>, ctx: ExecutionContext) => {
  const transaction = ctx.transaction as Transaction;
  const id = Number(payload.journalEntryId);
  const entry = await JournalEntry.findByPk(id, { transaction, lock: Transaction.LOCK.UPDATE });
  if (!entry) throw new Error('Journal entry not found');
  if (!sameAmount(entry.totalDebitAmount, payload.totalDebitAmount)) throw changedSinceRequest('Journal entry');
  const { GeneralLedgerService } = await import('../GeneralLedgerService');
  const service = new GeneralLedgerService();
  const result = mode === 'post'
    ? await service.postJournalEntry(id, ctx.actor.id, transaction)
    : await service.reverseJournalEntry(id, payload.reversalReason as string, ctx.actor.id, transaction);
  await JournalEntry.update(
    { metadata: { ...(entry.metadata ?? {}), governance: { ...governanceStamp(ctx), action: mode } } } as any,
    { where: { id }, transaction },
  );
  const plain = typeof (result as any)?.toJSON === 'function' ? (result as any).toJSON() : result;
  return {
    message: mode === 'post' ? 'Journal entry posted successfully' : 'Journal entry reversed successfully',
    journalEntryId: id,
    resultEntryId: plain?.id ?? null,
    status: plain?.status ?? null,
  };
};

export const registerBuiltInExecutors = (service: ApprovalService): void => {
  const wrap = (fn: (payload: Record<string, unknown>, ctx: ExecutionContext) => Promise<unknown>) =>
    (request: { payload: Record<string, unknown> }, ctx: ExecutionContext) => fn(request.payload, ctx);
  service.registerExecutor('capital_call_approval', wrap(executeCapitalActivity));
  service.registerExecutor('distribution_approval', wrap(executeCapitalActivity));
  service.registerExecutor('waterfall_approval', wrap(executeWaterfallApproval));
  service.registerExecutor('waterfall_distribution_paid', wrap(executeDistributionPaid));
  service.registerExecutor('journal_entry_post', wrap(executeJournalEntry('post')));
  service.registerExecutor('journal_entry_reverse', wrap(executeJournalEntry('reverse')));
  registerFxExecutors(service);
};
