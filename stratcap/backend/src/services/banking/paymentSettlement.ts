import { Transaction } from 'sequelize';
import PaymentBatch from '../../models/PaymentBatch';
import PaymentInstruction from '../../models/PaymentInstruction';
import { AppError } from '../../middleware/errorHandler';

/**
 * Settlement contract used by bank reconciliation (track C2). Both functions are idempotent for
 * the state they set, refuse impossible transitions with an AppError (409), lock the instruction
 * row, and roll the parent batch status forward (partially_settled / settled).
 */

const SETTLEABLE = new Set(['included', 'sent']);

const finishedStatuses = new Set(['settled', 'returned', 'failed', 'cancelled']);

/** Recompute the batch status from its instructions (only once the batch has left the bank). */
export async function refreshBatchSettlementStatus(batchId: number, transaction?: Transaction): Promise<string | null> {
  const batch = await PaymentBatch.findByPk(batchId, { transaction, lock: transaction ? Transaction.LOCK.UPDATE : undefined });
  if (!batch) return null;
  if (!['released', 'sent', 'partially_settled', 'settled'].includes(batch.status)) return batch.status;
  const rows = await PaymentInstruction.findAll({ where: { batchId }, attributes: ['status'], transaction });
  const live = rows.filter((r) => r.status !== 'cancelled');
  const anyDone = live.some((r) => r.status === 'settled' || r.status === 'returned' || r.status === 'failed');
  const allDone = live.length > 0 && live.every((r) => finishedStatuses.has(r.status));
  let next = batch.status;
  if (allDone) next = 'settled';
  else if (anyDone) next = 'partially_settled';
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

export async function markInstructionSettled(
  instructionId: number,
  info: { settledAt: Date; bankReference?: string; statementLineId?: number },
  transaction?: Transaction,
): Promise<PaymentInstruction> {
  const instruction = await lockInstruction(instructionId, transaction);
  if (instruction.status === 'settled') return instruction;
  if (!SETTLEABLE.has(instruction.status)) {
    throw new AppError(`Payment instruction is ${instruction.status}; only included or sent instructions can settle`, 409);
  }
  if (!(info?.settledAt instanceof Date) || Number.isNaN(info.settledAt.getTime())) {
    throw new AppError('settledAt must be a valid date', 400);
  }
  await instruction.update(
    {
      status: 'settled',
      settledAt: info.settledAt,
      bankReference: info.bankReference ? String(info.bankReference).slice(0, 140) : instruction.bankReference ?? null,
      statementLineId: info.statementLineId ?? instruction.statementLineId ?? null,
    },
    { transaction },
  );
  await refreshBatchSettlementStatus(instruction.batchId, transaction);
  return instruction;
}

export async function markInstructionReturned(
  instructionId: number,
  info: { returnedAt: Date; reason?: string; statementLineId?: number },
  transaction?: Transaction,
): Promise<PaymentInstruction> {
  const instruction = await lockInstruction(instructionId, transaction);
  if (instruction.status === 'returned') return instruction;
  // A settled payment can still come back (ACH return after posting, wire recall).
  if (!SETTLEABLE.has(instruction.status) && instruction.status !== 'settled') {
    throw new AppError(`Payment instruction is ${instruction.status}; it cannot be returned`, 409);
  }
  if (!(info?.returnedAt instanceof Date) || Number.isNaN(info.returnedAt.getTime())) {
    throw new AppError('returnedAt must be a valid date', 400);
  }
  await instruction.update(
    {
      status: 'returned',
      returnedAt: info.returnedAt,
      returnReason: info.reason ? String(info.reason).slice(0, 500) : null,
      statementLineId: info.statementLineId ?? instruction.statementLineId ?? null,
      // The LP was not paid: the payable may go into a new batch (after the account is fixed).
      claimActive: false,
    },
    { transaction },
  );
  await refreshBatchSettlementStatus(instruction.batchId, transaction);
  return instruction;
}
