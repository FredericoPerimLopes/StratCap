import { Decimal } from 'decimal.js';
import type { Transaction as SequelizeTransaction } from 'sequelize';
import sequelize from '../db/database';
import CapitalActivity from '../models/CapitalActivity';
import Commitment from '../models/Commitment';
import DistributionAllocation from '../models/DistributionAllocation';
import { JournalEntry } from '../models/JournalEntry';
import CashTransaction from '../models/Transaction';
import { AppError } from '../middleware/errorHandler';
import { safeRecordCashTransaction } from './CashTransactionRecorder';
import { GeneralLedgerService } from './GeneralLedgerService';

/**
 * The one way a distribution allocation becomes paid: allocation status and payment date,
 * commitment capital returned (and recallable unfunded restored), an investor ledger row, and a
 * GL posting (Dr Partners Capital - Distributions / Cr Cash). Used by the manual
 * process-distribution-payments endpoint and by bank settlement of a payment instruction.
 *
 * Everything written is returned as a DistributionPaymentRecord so a returned payment can undo
 * exactly that (reverseDistributionPayment).
 */

export interface DistributionPaymentRecord {
  capitalActivityId: number;
  paymentDate: string;
  allocationIds: number[];
  capitalReturned: Record<string, string>;
  unfundedRestored: Record<string, string>;
  cashTransactionIds: number[];
  journalEntryId: number | null;
  totalPaid: string;
  completedActivity: boolean;
  previousActivityStatus: string;
  reversedAt?: string | null;
}

export interface PayDistributionOptions {
  /** Pay only these allocations (bank settlement of one instruction); omitted = every approved one. */
  allocationIds?: number[];
  transaction?: SequelizeTransaction;
}

const gl = new GeneralLedgerService();

const runIn = <T>(transaction: SequelizeTransaction | undefined, fn: (t: SequelizeTransaction) => Promise<T>): Promise<T> =>
  transaction ? fn(transaction) : sequelize.transaction(fn);

export async function payDistributionAllocations(
  capitalActivityId: number,
  paymentDate: Date,
  options: PayDistributionOptions = {},
): Promise<DistributionPaymentRecord> {
  return runIn(options.transaction, async (t) => {
    const capitalActivity = await CapitalActivity.findByPk(capitalActivityId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!capitalActivity) throw new AppError('Capital activity not found', 404);
    if (capitalActivity.eventType !== 'distribution') throw new AppError('Capital activity is not a distribution', 400);

    const where: Record<string, unknown> = { capitalActivityId, status: 'approved' };
    if (options.allocationIds) where.id = options.allocationIds;
    // Already-paid allocations are skipped, so settling twice (or after a manual payment) is a no-op.
    const allocations = options.allocationIds && options.allocationIds.length === 0
      ? []
      : await DistributionAllocation.findAll({ where, transaction: t, lock: t.LOCK.UPDATE, order: [['id', 'ASC']] });

    const isRecallable = Boolean(capitalActivity.metadata?.isRecallable);
    const record: DistributionPaymentRecord = {
      capitalActivityId,
      paymentDate: paymentDate.toISOString(),
      allocationIds: [],
      capitalReturned: {},
      unfundedRestored: {},
      cashTransactionIds: [],
      journalEntryId: null,
      totalPaid: '0',
      completedActivity: false,
      previousActivityStatus: capitalActivity.status,
    };
    let totalPaid = new Decimal(0);
    let totalRecalled = new Decimal(0);

    for (const allocation of allocations) {
      await allocation.update({ status: 'paid', paymentDate }, { transaction: t });
      record.allocationIds.push(allocation.id);
      totalPaid = totalPaid.add(new Decimal(allocation.totalDistribution || 0));

      const cash = await safeRecordCashTransaction({
        fundId: capitalActivity.fundId,
        commitmentId: allocation.commitmentId,
        capitalActivityId: capitalActivity.id,
        transactionType: 'distribution',
        amount: allocation.totalDistribution || 0,
        transactionDate: paymentDate,
        effectiveDate: paymentDate,
        description: `Distribution ${capitalActivity.eventNumber} paid`,
        transactionCode: `DIST-${capitalActivity.id}-A${allocation.id}`,
        batchId: capitalActivity.eventNumber,
        referenceNumber: capitalActivity.eventNumber,
        metadata: {
          allocationId: allocation.id,
          investorEntityId: allocation.investorEntityId,
          returnOfCapital: allocation.returnOfCapital,
          gain: allocation.gain,
          netDistribution: allocation.netDistribution,
        },
      }, t);
      if (cash) record.cashTransactionIds.push(cash.id);

      const commitment = await Commitment.findByPk(allocation.commitmentId, { transaction: t, lock: t.LOCK.UPDATE });
      if (commitment) {
        const returned = new Decimal(allocation.returnOfCapital || 0);
        const updates: Record<string, any> = {
          capitalReturned: new Decimal(commitment.capitalReturned || 0).add(returned).toString(),
          lastUpdated: new Date(),
        };
        record.capitalReturned[String(allocation.id)] = returned.toString();

        // Recallable distributions restore unfunded commitment, never above the commitment amount.
        const recallableShare = new Decimal(allocation.waterfallCalculations?.recallableAmount || 0);
        if (isRecallable && recallableShare.gt(0)) {
          const commitmentAmount = new Decimal(commitment.commitmentAmount || 0);
          const currentUnfunded = new Decimal(commitment.unfundedCommitment || 0);
          const restoredUnfunded = Decimal.min(commitmentAmount, currentUnfunded.add(recallableShare));
          const restored = Decimal.max(restoredUnfunded.sub(currentUnfunded), 0);
          updates.unfundedCommitment = restoredUnfunded.toString();
          updates.metadata = {
            ...(commitment.metadata || {}),
            recallableCapitalRestored: new Decimal(commitment.metadata?.recallableCapitalRestored || 0).add(restored).toString(),
          };
          record.unfundedRestored[String(allocation.id)] = restored.toString();
          totalRecalled = totalRecalled.add(restored);
        }
        await commitment.update(updates, { transaction: t });
      }
    }
    record.totalPaid = totalPaid.toString();

    if (isRecallable && totalRecalled.gt(0)) {
      await capitalActivity.update({
        metadata: {
          ...(capitalActivity.metadata || {}),
          recallableCapitalRestored: new Decimal(capitalActivity.metadata?.recallableCapitalRestored || 0).add(totalRecalled).toString(),
        },
      }, { transaction: t });
    }

    if (totalPaid.gt(0)) {
      const entry = await gl.safePostOperationalEvent({
        eventType: 'distribution',
        fundId: capitalActivity.fundId,
        amount: totalPaid.toString(),
        entryDate: paymentDate,
        reference: capitalActivity.eventNumber,
        description: `Distribution ${capitalActivity.eventNumber} paid`,
        userId: capitalActivity.approvedBy,
        sourceId: capitalActivity.id,
        breakdown: { recallableCapitalRestored: totalRecalled.toString() },
      }, t);
      record.journalEntryId = entry?.id ?? null;
    }

    // The manual path completes the distribution outright (as it always has); a partial
    // settlement completes it once no allocation is left to pay.
    const outstanding = options.allocationIds
      ? await DistributionAllocation.count({ where: { capitalActivityId, status: ['pending', 'approved'] }, transaction: t })
      : 0;
    if (outstanding === 0 && capitalActivity.status !== 'completed' && (record.allocationIds.length > 0 || !options.allocationIds)) {
      await capitalActivity.update({ status: 'completed', completedAt: new Date() }, { transaction: t });
      record.completedActivity = true;
    }
    return record;
  });
}

/**
 * Undo a DistributionPaymentRecord after the bank returned the payment: allocations back to
 * approved, commitment figures restored, the ledger row reversed by a contra row (the
 * reconciliation-unmatch convention) and the GL entry reversed. The LP is no longer shown as paid.
 */
export async function reverseDistributionPayment(
  record: DistributionPaymentRecord,
  reason: string,
  userId: number | null,
  transaction: SequelizeTransaction,
  /** When the money came back (the bank return date); ledger and GL reversals are dated then. */
  reversalDate: Date = new Date(),
): Promise<{ reversalJournalEntryId: number | null; reversalCashTransactionIds: number[] }> {
  const t = transaction;
  for (const allocationId of record.allocationIds) {
    const allocation = await DistributionAllocation.findByPk(allocationId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!allocation || allocation.status !== 'paid') continue;
    await allocation.update({ status: 'approved', paymentDate: null as any }, { transaction: t });
    const commitment = await Commitment.findByPk(allocation.commitmentId, { transaction: t, lock: t.LOCK.UPDATE });
    if (commitment) {
      const updates: Record<string, any> = {
        capitalReturned: Decimal.max(new Decimal(commitment.capitalReturned || 0).sub(record.capitalReturned[String(allocationId)] || 0), 0).toString(),
        lastUpdated: new Date(),
      };
      const restored = new Decimal(record.unfundedRestored[String(allocationId)] || 0);
      if (restored.gt(0)) {
        updates.unfundedCommitment = new Decimal(commitment.unfundedCommitment || 0).sub(restored).toString();
        updates.metadata = {
          ...(commitment.metadata || {}),
          recallableCapitalRestored: new Decimal(commitment.metadata?.recallableCapitalRestored || 0).sub(restored).toString(),
        };
      }
      await commitment.update(updates, { transaction: t });
    }
  }

  const reversalCashTransactionIds: number[] = [];
  for (const id of record.cashTransactionIds) {
    const original = await CashTransaction.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!original || original.isReversed) continue;
    const contra = await CashTransaction.create({
      fundId: original.fundId,
      commitmentId: original.commitmentId,
      capitalActivityId: original.capitalActivityId,
      transactionDate: reversalDate,
      effectiveDate: reversalDate,
      transactionType: original.transactionType,
      transactionCode: `REV-${original.transactionCode}-${Date.now()}`.slice(0, 100),
      description: `Reversal of: ${original.description}`.slice(0, 255),
      amount: original.amount,
      currency: original.currency,
      direction: original.direction === 'debit' ? 'credit' : 'debit',
      isReversed: false,
      reversalOfId: original.id,
      batchId: original.batchId,
      notes: reason.slice(0, 500),
      metadata: { reversalReason: reason, source: 'payment_return' },
    }, { transaction: t });
    await original.update({ isReversed: true }, { transaction: t });
    reversalCashTransactionIds.push(contra.id);
  }

  let reversalJournalEntryId: number | null = null;
  if (record.journalEntryId) {
    // A statement import may run without a user; the reversal is then attributed to the poster.
    const original = userId ? null : await JournalEntry.findByPk(record.journalEntryId, { transaction: t });
    const by = userId || original?.postedBy || original?.createdBy;
    const reversal = await gl.reverseJournalEntry(record.journalEntryId, reason, by as number, t, { entryDate: reversalDate });
    reversalJournalEntryId = reversal.id;
  }

  if (record.completedActivity) {
    await CapitalActivity.update(
      { status: record.previousActivityStatus as CapitalActivity['status'], completedAt: null as any },
      { where: { id: record.capitalActivityId, status: 'completed' }, transaction: t },
    );
  }
  return { reversalJournalEntryId, reversalCashTransactionIds };
}
