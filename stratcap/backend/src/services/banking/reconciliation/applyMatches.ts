import { Decimal } from 'decimal.js';
import type { Transaction as SequelizeTransaction } from 'sequelize';
import CapitalAllocation from '../../../models/CapitalAllocation';
import CapitalActivity from '../../../models/CapitalActivity';
import Transaction from '../../../models/Transaction';
import PaymentInstruction from '../../../models/PaymentInstruction';
import BankStatementLine, { MatchTargetRef } from '../../../models/BankStatementLine';
import BankLineApplication from '../../../models/BankLineApplication';
import CapitalCallService from '../../CapitalCallService';
import AllocationService from '../../AllocationService';
import { GeneralLedgerService } from '../../GeneralLedgerService';
import { markInstructionReturned, markInstructionSettled } from '../paymentSettlement';
import { ReconciliationError } from './types';

/**
 * Applying a confirmed match goes through the existing bookkeeping: capital call receipts use
 * CapitalCallService.recordCapitalCallPayment (allocation, commitment, investor ledger row, GL
 * Dr Cash / Cr Capital Call Receivable); payments use C1's paymentSettlement contract. Every
 * application remembers what it wrote so unapply can reverse exactly that.
 */

const capitalCallService = new CapitalCallService();
const allocationService = new AllocationService();
const generalLedgerService = new GeneralLedgerService();

/** Bank return reason: camt.053 RtrInf/Rsn (kept in rawData) or an ACH code (R01..R99) in the text. */
export const returnReasonCode = (line: Pick<BankStatementLine, 'rawData' | 'remittanceInfo' | 'reference'>): string | null => {
  const raw = (line.rawData as Record<string, unknown> | null)?.returnReasonCode;
  if (typeof raw === 'string' && raw.trim()) return raw.trim().slice(0, 10);
  const m = `${line.remittanceInfo || ''} ${line.reference || ''}`.match(/\bR\d{2}\b/);
  return m ? m[0] : null;
};

const lineDate = (line: BankStatementLine) => new Date(`${line.bookingDate}T00:00:00Z`);

export async function applyTargetsToLine(
  line: BankStatementLine,
  targets: MatchTargetRef[],
  userId: number | null,
  transaction: SequelizeTransaction,
): Promise<BankLineApplication[]> {
  if (!targets.length) throw new ReconciliationError('At least one match target is required');
  const seen = new Set<string>();
  let total = new Decimal(0);
  for (const t of targets) {
    const key = `${t.targetType}:${t.targetId}`;
    if (seen.has(key)) throw new ReconciliationError(`Target ${key} is listed twice`);
    seen.add(key);
    const amt = new Decimal(t.amount);
    if (!amt.isFinite() || amt.lte(0) || amt.decimalPlaces() > 2) throw new ReconciliationError(`Invalid amount ${t.amount} for ${key}`);
    total = total.plus(amt);
  }
  if (!total.equals(line.amount)) {
    throw new ReconciliationError(`Applied amounts (${total.toFixed(2)}) must add up to the bank line amount (${line.amount})`);
  }

  const applications: BankLineApplication[] = [];
  for (const target of targets) {
    if (target.targetType === 'capital_allocation') {
      applications.push(await applyToAllocation(line, target, userId, transaction));
    } else if (target.targetType === 'payment_instruction') {
      applications.push(await applyToInstruction(line, target, userId, transaction));
    } else {
      throw new ReconciliationError(`Unknown target type ${(target as any).targetType}`);
    }
  }
  return applications;
}

async function applyToAllocation(line: BankStatementLine, target: MatchTargetRef, userId: number | null, transaction: SequelizeTransaction) {
  if (line.direction !== 'credit' || line.isReversal) {
    throw new ReconciliationError('Only inbound (credit) bank lines can pay a capital call allocation');
  }
  const allocation = await CapitalAllocation.findByPk(target.targetId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!allocation || allocation.fundId !== line.fundId) throw new ReconciliationError(`Capital allocation ${target.targetId} not found for this fund`, 404);
  const activity = await CapitalActivity.findByPk(allocation.capitalActivityId, { transaction });
  if (!activity || activity.eventType !== 'capital_call') throw new ReconciliationError(`Allocation ${allocation.id} is not part of a capital call`);
  if (!['approved', 'completed'].includes(activity.status)) {
    throw new ReconciliationError(`Capital call ${activity.eventNumber} is ${activity.status}; only issued calls can receive payments`, 409);
  }
  if ((activity.currency || 'USD').toUpperCase() !== line.currency) {
    throw new ReconciliationError(`Line is in ${line.currency} but capital call ${activity.eventNumber} is in ${activity.currency}`);
  }
  const previousPaid = new Decimal(allocation.paidAmount || 0);
  const outstanding = new Decimal(allocation.allocationAmount).minus(previousPaid);
  const amount = new Decimal(target.amount);
  if (amount.gt(outstanding)) {
    throw new ReconciliationError(
      `Applying ${amount.toFixed(2)} would over-apply allocation ${allocation.id}: only ${outstanding.toFixed(2)} is outstanding`,
      409,
    );
  }
  const cumulative = previousPaid.plus(amount);
  const previous = { paidDate: allocation.paidDate ?? null, status: allocation.status };
  const result = await capitalCallService.recordCapitalCallPayment(
    allocation.id,
    cumulative.toFixed(2),
    lineDate(line),
    `Bank statement line ${line.id}`,
    userId ?? undefined,
    transaction,
  );
  return BankLineApplication.create({
    statementLineId: line.id,
    fundId: line.fundId,
    targetType: 'capital_allocation',
    targetId: allocation.id,
    action: 'payment',
    amount: amount.toFixed(2),
    previousPaidAmount: previousPaid.toFixed(2),
    cumulativePaidAfter: cumulative.toFixed(2),
    previousPaidDate: previous.paidDate,
    previousStatus: previous.status,
    cashTransactionId: result.cashTransactionId,
    journalEntryId: result.journalEntryId,
    appliedBy: userId,
    appliedAt: new Date(),
  }, { transaction });
}

async function applyToInstruction(line: BankStatementLine, target: MatchTargetRef, userId: number | null, transaction: SequelizeTransaction) {
  const instruction = await PaymentInstruction.findByPk(target.targetId, { transaction });
  if (!instruction || instruction.fundId !== line.fundId) throw new ReconciliationError(`Payment instruction ${target.targetId} not found for this fund`, 404);
  if (instruction.currency !== line.currency) throw new ReconciliationError(`Line is in ${line.currency}, instruction in ${instruction.currency}`);
  if (!new Decimal(instruction.amount).equals(target.amount)) {
    throw new ReconciliationError(`Payment instruction ${instruction.id} is for ${instruction.amount}; a bank line settles it only in full`, 409);
  }
  const action = target.action || (line.direction === 'debit' ? 'settle' : 'return');
  if (action === 'settle' && line.direction !== 'debit') throw new ReconciliationError('Only outbound (debit) lines settle a payment');
  if (action === 'return' && line.direction !== 'credit') throw new ReconciliationError('Only inbound (credit) lines record a returned payment');
  const previousStatus = instruction.status;
  if (action === 'settle') {
    await markInstructionSettled(instruction.id, { settledAt: lineDate(line), bankReference: line.bankReference || undefined, statementLineId: line.id }, transaction);
  } else {
    await markInstructionReturned(instruction.id, { returnedAt: lineDate(line), reason: line.remittanceInfo || 'Returned per bank statement', reasonCode: returnReasonCode(line), statementLineId: line.id, userId }, transaction);
  }
  return BankLineApplication.create({
    statementLineId: line.id,
    fundId: line.fundId,
    targetType: 'payment_instruction',
    targetId: instruction.id,
    action,
    amount: new Decimal(target.amount).toFixed(2),
    previousStatus,
    appliedBy: userId,
    appliedAt: new Date(),
  }, { transaction });
}

/**
 * Reverse every active application of a line, or refuse (nothing changed) with the reason.
 * Allocations unwind last-in-first-out: if anything was paid on the allocation after this line,
 * that has to be unmatched first, or the cumulative payment history would no longer add up.
 */
export async function unapplyLine(
  line: BankStatementLine,
  reason: string,
  userId: number,
  transaction: SequelizeTransaction,
): Promise<BankLineApplication[]> {
  const apps = await BankLineApplication.findAll({ where: { statementLineId: line.id, status: 'active' }, transaction, order: [['id', 'DESC']] });
  const blockers: string[] = [];
  for (const app of apps) {
    if (app.targetType === 'payment_instruction') {
      blockers.push(
        `Payment instruction ${app.targetId} was marked ${app.action === 'settle' ? 'settled' : 'returned'} from this line; ` +
        'the payment contract has no reverse transition, so correct it from the payment batch instead',
      );
      continue;
    }
    const allocation = await CapitalAllocation.findByPk(app.targetId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!allocation) {
      blockers.push(`Allocation ${app.targetId} no longer exists`);
    } else if (!new Decimal(allocation.paidAmount || 0).equals(app.cumulativePaidAfter || 0)) {
      blockers.push(
        `Allocation ${app.targetId} now shows ${new Decimal(allocation.paidAmount || 0).toFixed(2)} paid, not the ` +
        `${app.cumulativePaidAfter} this line left it at; unmatch the later payments on it first`,
      );
    }
  }
  if (blockers.length) throw new ReconciliationError(`Cannot unmatch line ${line.id}: ${blockers.join('; ')}`, 409, blockers);

  for (const app of apps) {
    const restoredPaid = new Decimal(app.previousPaidAmount || 0);
    await allocationService.updateCapitalAllocationPayment(
      app.targetId,
      restoredPaid.toFixed(2),
      app.previousPaidDate || lineDate(line),
      undefined,
      transaction,
    );
    await CapitalAllocation.update(
      {
        status: (app.previousStatus || 'notified') as CapitalAllocation['status'],
        paidDate: app.previousPaidDate ?? (null as any),
        paidAmount: restoredPaid.isZero() ? (null as any) : restoredPaid.toFixed(2),
      },
      { where: { id: app.targetId }, transaction },
    );

    let reversalCashTransactionId: number | null = null;
    if (app.cashTransactionId) {
      const original = await Transaction.findByPk(app.cashTransactionId, { transaction, lock: transaction.LOCK.UPDATE });
      if (original && !original.isReversed) {
        // Same convention as TransactionController.reverseTransaction: contra row + original flagged.
        const contra = await Transaction.create({
          fundId: original.fundId,
          commitmentId: original.commitmentId,
          capitalActivityId: original.capitalActivityId,
          transactionDate: new Date(),
          effectiveDate: new Date(),
          transactionType: original.transactionType,
          transactionCode: `REV-${original.transactionCode}-L${line.id}`,
          description: `Reversal of: ${original.description}`.slice(0, 255),
          amount: original.amount,
          currency: original.currency,
          direction: original.direction === 'debit' ? 'credit' : 'debit',
          isReversed: false,
          reversalOfId: original.id,
          batchId: original.batchId,
          notes: `Bank line ${line.id} unmatched: ${reason}`,
          metadata: { reversalReason: reason, statementLineId: line.id, source: 'bank_reconciliation' },
        }, { transaction });
        await original.update({ isReversed: true }, { transaction });
        reversalCashTransactionId = contra.id;
      }
    }

    let reversalJournalEntryId: number | null = null;
    if (app.journalEntryId) {
      try {
        const reversal = await generalLedgerService.reverseJournalEntry(app.journalEntryId, `Bank line ${line.id} unmatched: ${reason}`, userId, transaction);
        reversalJournalEntryId = reversal.id;
      } catch (error) {
        throw new ReconciliationError(
          `Cannot unmatch line ${line.id}: journal entry ${app.journalEntryId} could not be reversed (${error instanceof Error ? error.message : String(error)})`,
          409,
        );
      }
    }
    await app.update({
      status: 'reversed',
      reversedBy: userId,
      reversedAt: new Date(),
      reversalReason: reason,
      reversalCashTransactionId,
      reversalJournalEntryId,
    }, { transaction });
  }
  return apps;
}
