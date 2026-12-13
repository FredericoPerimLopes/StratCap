import { Decimal } from 'decimal.js';
import { Transaction } from 'sequelize';
import FXRevaluationRun from '../../models/FXRevaluationRun';
import type { ApprovalService } from './approvalService';
import type { GateInput } from './builtInActions';
import type { ExecutionContext } from './types';

/**
 * Maker-checker for FX revaluation posting and reversal. Both post to the GL, so they answer to
 * the journal_entry_post policy (POLICY_ALIASES). The gate snapshots the net gain/loss the checker
 * approves; the executor re-runs the service in the approval savepoint and refuses if the figure
 * moved (new rates or new postings since the request).
 */

const abs = (v: unknown): string => new Decimal(String(v ?? '0')).abs().toFixed(2);

const changed = () => new Error('FX revaluation changed since approval was requested; submit it again');

export interface FxPostBody {
  fundId: number;
  periodEndDate: string;
  maxRateAgeDays?: unknown;
  autoReverse: boolean;
}

/** Null (endpoint runs and reports its own error) when the preview says it cannot post. */
export const fxRevaluationPostInput = async (body: FxPostBody): Promise<GateInput | null> => {
  const { default: service } = await import('../fx/FxRevaluationService');
  let preview: Awaited<ReturnType<typeof service.preview>>;
  try {
    preview = await service.preview(body.fundId, body.periodEndDate, { maxRateAgeDays: body.maxRateAgeDays as number | undefined });
  } catch {
    return null;
  }
  if (!preview.canPost) return null;
  return {
    actionType: 'fx_revaluation_post',
    entityType: 'fx_revaluation',
    entityId: `${preview.fundId}:${preview.periodEndDate}`,
    fundId: preview.fundId,
    amount: abs(preview.netGainLoss),
    summary: `Post FX revaluation for fund ${preview.fundName ?? preview.fundId} at ${preview.periodEndDate}: net ${preview.netGainLoss} ${preview.functionalCurrency}`,
    payload: {
      fundId: preview.fundId,
      periodEndDate: preview.periodEndDate,
      maxRateAgeDays: preview.maxRateAgeDays,
      autoReverse: body.autoReverse,
      netGainLoss: String(preview.netGainLoss),
    },
  };
};

const executeFxPost = async (payload: Record<string, unknown>, ctx: ExecutionContext) => {
  const transaction = ctx.transaction as Transaction;
  const { default: service } = await import('../fx/FxRevaluationService');
  const fundId = Number(payload.fundId);
  const periodEndDate = String(payload.periodEndDate);
  const preview = await service.preview(fundId, periodEndDate, { maxRateAgeDays: Number(payload.maxRateAgeDays) }, transaction);
  if (!new Decimal(String(preview.netGainLoss)).eq(new Decimal(String(payload.netGainLoss)))) throw changed();
  const run = await service.post(fundId, periodEndDate, {
    maxRateAgeDays: Number(payload.maxRateAgeDays),
    autoReverse: payload.autoReverse === true,
    userId: ctx.actor.id,
  }, transaction);
  return { message: 'FX revaluation posted', runId: (run as any).id, journalEntryId: (run as any).journalEntryId ?? null };
};

export const fxRevaluationReverseInput = async (
  runId: number,
  body: { reversalDate?: unknown; reason?: unknown },
): Promise<GateInput | null> => {
  const run = await FXRevaluationRun.findByPk(runId);
  if (!run || run.status !== 'posted' || run.reversalJournalEntryId || !run.journalEntryId) return null;
  return {
    actionType: 'fx_revaluation_reverse',
    entityType: 'fx_revaluation_run',
    entityId: run.id,
    fundId: run.fundId,
    amount: abs(run.netGainLoss),
    summary: `Reverse FX revaluation run ${run.id} (${run.periodEndDate}, net ${run.netGainLoss})`,
    payload: {
      runId: run.id,
      netGainLoss: String(run.netGainLoss),
      reversalDate: typeof body.reversalDate === 'string' ? body.reversalDate : null,
      reason: typeof body.reason === 'string' ? body.reason : null,
    },
  };
};

const executeFxReverse = async (payload: Record<string, unknown>, ctx: ExecutionContext) => {
  const transaction = ctx.transaction as Transaction;
  const { default: service } = await import('../fx/FxRevaluationService');
  const runId = Number(payload.runId);
  const run = await FXRevaluationRun.findByPk(runId, { transaction });
  if (!run) throw new Error('FX revaluation run not found');
  if (!new Decimal(String(run.netGainLoss)).eq(new Decimal(String(payload.netGainLoss)))) throw changed();
  const result = await service.reverse(runId, {
    reversalDate: payload.reversalDate ?? undefined,
    reason: (payload.reason as string | null) ?? undefined,
    userId: ctx.actor.id,
  }, transaction);
  return { message: 'FX revaluation reversed', runId, reversalJournalEntryId: (result as any).reversalJournalEntryId ?? null };
};

export const registerFxExecutors = (service: ApprovalService): void => {
  service.registerExecutor('fx_revaluation_post', (request, ctx) => executeFxPost(request.payload, ctx));
  service.registerExecutor('fx_revaluation_reverse', (request, ctx) => executeFxReverse(request.payload, ctx));
};
