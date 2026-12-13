import { Transaction } from 'sequelize';
import sequelize from '../../db/database';
import PaymentBatch from '../../models/PaymentBatch';
import PaymentInstruction from '../../models/PaymentInstruction';
import { AppError } from '../../middleware/errorHandler';
import {
  DistributionPaymentRecord,
  payDistributionAllocations,
  reverseDistributionPayment,
} from '../distributionPayments';

/**
 * Settlement contract used by bank reconciliation (track C2). Both functions are idempotent for
 * the state they set, refuse impossible transitions with an AppError (409), lock the instruction
 * row, and roll the parent batch status forward (partially_settled / settled / closed_with_returns).
 *
 * An instruction paying distribution allocations also pays them through the distribution payment
 * path (allocation, commitment, investor ledger, GL) in the same transaction, dated at the bank
 * settlement date; a return undoes exactly that.
 */

const SETTLEABLE = new Set(['included', 'sent']);

const finishedStatuses = new Set(['settled', 'returned', 'failed', 'cancelled']);

/** Next batch status from its instructions' statuses (cancelled instructions are ignored). */
export function batchStatusFor(current: string, instructionStatuses: string[]): string {
  const live = instructionStatuses.filter((s) => s !== 'cancelled');
  const anyDone = live.some((s) => s === 'settled' || s === 'returned' || s === 'failed');
  const allDone = live.length > 0 && live.every((s) => finishedStatuses.has(s));
  if (allDone) return live.every((s) => s === 'settled') ? 'settled' : 'closed_with_returns';
  if (anyDone) return 'partially_settled';
  return current;
}

/** Recompute the batch status from its instructions (only once the batch has left the bank). */
export async function refreshBatchSettlementStatus(batchId: number, transaction?: Transaction): Promise<string | null> {
  const batch = await PaymentBatch.findByPk(batchId, { transaction, lock: transaction ? Transaction.LOCK.UPDATE : undefined });
  if (!batch) return null;
  if (!['released', 'sent', 'partially_settled', 'settled', 'closed_with_returns'].includes(batch.status)) return batch.status;
  const rows = await PaymentInstruction.findAll({ where: { batchId }, attributes: ['status'], transaction });
  const next = batchStatusFor(batch.status, rows.map((r) => r.status));
  if (next !== batch.status) await batch.update({ status: next as PaymentBatch['status'] }, { transaction });
  return next;
}

async function lockInstruction(instructionId: number, transaction?: Transaction): Promise<PaymentInstruction> {
  if (!Number.isInteger(instructionId) || instructionId <= 0) throw new AppError('Valid instructionId is required', 400);
  const instruction = await PaymentInstruction.findByPk(instructionId, {
    transaction,
    lock: transaction ? Transaction.LOCK.UPDATE : undefined,
  });
  if (!instruction) throw new AppError('Payment instruction not found', 404);
  return instruction;
}

const distributionAllocationIds = (instruction: PaymentInstruction): number[] | null => {
  if (instruction.sourceType !== 'capital_activity' || !instruction.sourceId) return null;
  const ids = (instruction.sourceRefs as { distributionAllocationIds?: unknown } | null)?.distributionAllocationIds;
  return Array.isArray(ids) ? ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : null;
};

const withTransaction = <T>(transaction: Transaction | undefined, fn: (t: Transaction) => Promise<T>): Promise<T> =>
  transaction ? fn(transaction) : sequelize.transaction(fn);

export async function markInstructionSettled(
  instructionId: number,
  info: { settledAt: Date; bankReference?: string; statementLineId?: number },
  transaction?: Transaction,
): Promise<PaymentInstruction> {
  return withTransaction(transaction, async (t) => {
    const instruction = await lockInstruction(instructionId, t);
    if (instruction.status === 'settled') return instruction;
    if (!SETTLEABLE.has(instruction.status)) {
      throw new AppError(`Payment instruction is ${instruction.status}; only included or sent instructions can settle`, 409);
    }
    if (!(info?.settledAt instanceof Date) || Number.isNaN(info.settledAt.getTime())) {
      throw new AppError('settledAt must be a valid date', 400);
    }
    let distributionPayment: DistributionPaymentRecord | null = null;
    const allocationIds = distributionAllocationIds(instruction);
    if (allocationIds) {
      distributionPayment = await payDistributionAllocations(Number(instruction.sourceId), info.settledAt, { allocationIds, transaction: t });
    }
    await instruction.update(
      {
        status: 'settled',
        settledAt: info.settledAt,
        bankReference: info.bankReference ? String(info.bankReference).slice(0, 140) : instruction.bankReference ?? null,
        statementLineId: info.statementLineId ?? instruction.statementLineId ?? null,
        ...(distributionPayment ? { metadata: { ...(instruction.metadata || {}), distributionPayment } } : {}),
      },
      { transaction: t },
    );
    await refreshBatchSettlementStatus(instruction.batchId, t);
    return instruction;
  });
}

export async function markInstructionReturned(
  instructionId: number,
  info: { returnedAt: Date; reason?: string; reasonCode?: string | null; statementLineId?: number; userId?: number | null },
  transaction?: Transaction,
): Promise<PaymentInstruction> {
  return withTransaction(transaction, async (t) => {
    const instruction = await lockInstruction(instructionId, t);
    if (instruction.status === 'returned') return instruction;
    // A settled payment can still come back (ACH return after posting, wire recall).
    if (!SETTLEABLE.has(instruction.status) && instruction.status !== 'settled') {
      throw new AppError(`Payment instruction is ${instruction.status}; it cannot be returned`, 409);
    }
    if (!(info?.returnedAt instanceof Date) || Number.isNaN(info.returnedAt.getTime())) {
      throw new AppError('returnedAt must be a valid date', 400);
    }
    const metadata = { ...(instruction.metadata || {}) } as Record<string, unknown>;
    const paid = metadata.distributionPayment as DistributionPaymentRecord | undefined;
    if (paid && !paid.reversedAt) {
      const reason = `Payment ${instruction.endToEndId} returned by the bank${info.reasonCode ? ` (${info.reasonCode})` : ''}`;
      const undone = await reverseDistributionPayment(paid, reason, info.userId ?? null, t, info.returnedAt);
      metadata.distributionPayment = { ...paid, reversedAt: new Date().toISOString(), ...undone };
    }
    await instruction.update(
      {
        status: 'returned',
        returnedAt: info.returnedAt,
        returnReason: info.reason ? String(info.reason).slice(0, 500) : null,
        returnReasonCode: info.reasonCode ? String(info.reasonCode).slice(0, 10) : null,
        statementLineId: info.statementLineId ?? instruction.statementLineId ?? null,
        metadata,
        // The LP was not paid: the payable may go into a new batch (after the account is fixed).
        claimActive: false,
      },
      { transaction: t },
    );
    await refreshBatchSettlementStatus(instruction.batchId, t);
    return instruction;
  });
}
