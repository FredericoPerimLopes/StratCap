// Automatic postings: one function per business event. Each runs in the caller's transaction
// and posts at most once per event (source type + source id + event), so a retry is harmless.
// A posting dated in a closed period is refused with a 409, which also undoes the caller's change.
import { Decimal } from 'decimal.js';
import { Op, Transaction } from 'sequelize';
import CapitalActivity from '../models/CapitalActivity';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import FeeCalculation from '../models/FeeCalculation';
import FundTransaction from '../models/Transaction';
import { JournalEntry } from '../models/JournalEntry';
import { Posted, PostingLine, accountNumber, amount, inTransaction, post, reversePostings, toDay } from './ledgerCore';

// ---- Capital calls and distributions ----

/** Dr capital call receivable / Cr partners' capital – contributions, a pair of lines per investor. */
export async function capitalCallApproved(activity: CapitalActivity, transaction?: Transaction): Promise<Posted> {
  return inTransaction(transaction, async (t) => {
    const allocations = await CapitalAllocation.findAll({
      where: { capitalActivityId: activity.id, status: { [Op.ne]: 'waived' } }, order: [['id', 'ASC']], transaction: t,
    });
    return post({
      fundId: activity.fundId,
      date: toDay(activity.eventDate),
      description: `Capital call ${activity.eventNumber} approved`,
      reference: activity.eventNumber,
      source: { type: 'capital_activity', id: activity.id, event: 'approved' },
      metadata: { capitalActivityId: activity.id },
      userId: activity.approvedBy,
      lines: allocations.flatMap((allocation): PostingLine[] => [
        { account: 'capital_call_receivable', debit: allocation.allocationAmount, investorId: allocation.investorEntityId },
        { account: 'contributions', credit: allocation.allocationAmount, investorId: allocation.investorEntityId },
      ]),
    }, t);
  });
}

/**
 * Money received on a call allocation: Dr cash / Cr capital call receivable, and a contribution
 * row in Transactions for the investor. `received` is this payment, not the total to date.
 */
export async function callPaymentReceived(
  allocation: CapitalAllocation,
  received: Decimal.Value,
  paidDate: Date | string,
  transaction?: Transaction
): Promise<Posted> {
  return inTransaction(transaction, async (t) => {
    const activity = await CapitalActivity.findByPk(allocation.capitalActivityId, { transaction: t });
    if (!activity) throw new Error(`Capital activity ${allocation.capitalActivityId} not found`);
    // A call approved before the ledger posted automatically gets its receivable now.
    await capitalCallApproved(activity, t);
    const posted = await post({
      fundId: allocation.fundId,
      date: toDay(paidDate),
      description: `Payment received on capital call ${activity.eventNumber}`,
      reference: activity.eventNumber,
      // The total paid to date names the payment: each instalment raises it.
      source: { type: 'capital_allocation', id: allocation.id, event: `payment:${amount(allocation.paidAmount).toFixed(2)}` },
      metadata: { capitalActivityId: activity.id, capitalAllocationId: allocation.id },
      lines: [
        { account: 'cash', debit: received, investorId: allocation.investorEntityId },
        { account: 'capital_call_receivable', credit: received, investorId: allocation.investorEntityId },
      ],
    }, t);
    if (posted.created) {
      await FundTransaction.create({
        fundId: allocation.fundId,
        commitmentId: allocation.commitmentId,
        capitalActivityId: activity.id,
        transactionDate: new Date(paidDate),
        effectiveDate: new Date(paidDate),
        transactionType: 'capital_call',
        transactionCode: 'CONTRIBUTION',
        description: `Capital contribution – ${activity.eventNumber}`,
        amount: amount(received).toFixed(2),
        currency: activity.currency,
        direction: 'debit',
        category: 'contribution',
        glAccountCode: accountNumber('cash'),
        referenceNumber: posted.entry!.entryNumber,
        metadata: { journalEntryId: posted.entry!.id, capitalAllocationId: allocation.id, investorEntityId: allocation.investorEntityId },
      }, { transaction: t });
    }
    return posted;
  });
}

/** Dr partners' capital – distributions / Cr distributions payable, a pair of lines per investor. */
export async function distributionApproved(activity: CapitalActivity, transaction?: Transaction): Promise<Posted> {
  return inTransaction(transaction, async (t) => {
    const allocations = await DistributionAllocation.findAll({
      where: { capitalActivityId: activity.id, status: { [Op.ne]: 'cancelled' } }, order: [['id', 'ASC']], transaction: t,
    });
    return post({
      fundId: activity.fundId,
      date: toDay(activity.eventDate),
      description: `Distribution ${activity.eventNumber} approved`,
      reference: activity.eventNumber,
      source: { type: 'capital_activity', id: activity.id, event: 'approved' },
      metadata: { capitalActivityId: activity.id },
      userId: activity.approvedBy,
      lines: allocations.flatMap((allocation): PostingLine[] => [
        { account: 'distributions', debit: allocation.totalDistribution, investorId: allocation.investorEntityId },
        { account: 'distributions_payable', credit: allocation.totalDistribution, investorId: allocation.investorEntityId },
      ]),
    }, t);
  });
}

/**
 * A distribution allocation paid out: Dr distributions payable for the whole allocation,
 * Cr cash for the net amount sent, and Cr withholding and deductions payable for the rest.
 * Also writes the investor's distribution row in Transactions, at the gross amount.
 */
export async function distributionPaid(allocation: DistributionAllocation, transaction?: Transaction): Promise<Posted> {
  return inTransaction(transaction, async (t) => {
    const activity = await CapitalActivity.findByPk(allocation.capitalActivityId, { transaction: t });
    if (!activity) throw new Error(`Capital activity ${allocation.capitalActivityId} not found`);
    await distributionApproved(activity, t);
    const gross = amount(allocation.totalDistribution);
    const net = Decimal.min(gross, Decimal.max(amount(allocation.netDistribution), 0));
    const paidOn = allocation.paymentDate ?? new Date();
    const posted = await post({
      fundId: allocation.fundId,
      date: toDay(paidOn),
      description: `Distribution ${activity.eventNumber} paid`,
      reference: activity.eventNumber,
      source: { type: 'distribution_allocation', id: allocation.id, event: 'paid' },
      metadata: { capitalActivityId: activity.id, distributionAllocationId: allocation.id },
      lines: [
        { account: 'distributions_payable', debit: gross, investorId: allocation.investorEntityId },
        { account: 'cash', credit: net, investorId: allocation.investorEntityId },
        { account: 'withholding_payable', credit: gross.minus(net), investorId: allocation.investorEntityId },
      ],
    }, t);
    if (posted.created) {
      await FundTransaction.create({
        fundId: allocation.fundId,
        commitmentId: allocation.commitmentId,
        capitalActivityId: activity.id,
        transactionDate: new Date(paidOn),
        effectiveDate: new Date(paidOn),
        transactionType: 'distribution',
        transactionCode: 'DISTRIBUTION',
        description: `Distribution – ${activity.eventNumber}`,
        amount: gross.toFixed(2),
        currency: activity.currency,
        direction: 'credit',
        category: 'distribution',
        glAccountCode: accountNumber('cash'),
        referenceNumber: posted.entry!.entryNumber,
        metadata: {
          journalEntryId: posted.entry!.id, distributionAllocationId: allocation.id, investorEntityId: allocation.investorEntityId,
          netPaid: net.toFixed(2), returnOfCapital: allocation.returnOfCapital, gain: allocation.gain, carriedInterest: allocation.carriedInterest,
        },
      }, { transaction: t });
    }
    return posted;
  });
}

/** A call or distribution cancelled after approval: its approval entry is mirrored, dated today. */
export async function capitalActivityCancelled(activity: CapitalActivity, transaction?: Transaction): Promise<JournalEntry[]> {
  return inTransaction(transaction, (t) =>
    reversePostings({ type: 'capital_activity', id: activity.id, events: ['approved'] }, `${activity.eventNumber} cancelled`, t));
}

// ---- Fees ----

const feePeriod = (fee: FeeCalculation) => `${toDay(fee.periodStartDate)} to ${toDay(fee.periodEndDate)}`;

/**
 * Dr management fee expense / Cr management fee payable for the net fee, dated the period end.
 * Only management fees post: carried interest reaches the ledger through distributions.
 */
export async function feePosted(fee: FeeCalculation, transaction?: Transaction): Promise<Posted> {
  if (fee.feeType !== 'management') return { entry: null, created: false };
  return inTransaction(transaction, (t) => post({
    fundId: fee.fundId,
    date: toDay(fee.periodEndDate),
    description: `Management fee for ${feePeriod(fee)}`,
    source: { type: 'fee_calculation', id: fee.id, event: 'posted' },
    metadata: { feeCalculationId: fee.id },
    lines: [
      { account: 'management_fee_expense', debit: fee.netFeeAmount },
      { account: 'management_fee_payable', credit: fee.netFeeAmount },
    ],
  }, t));
}

/** Dr management fee payable / Cr cash when the fee is paid to the manager. */
export async function feePaid(fee: FeeCalculation, paidDate?: Date | string, transaction?: Transaction): Promise<Posted> {
  if (fee.feeType !== 'management') return { entry: null, created: false };
  return inTransaction(transaction, async (t) => {
    await feePosted(fee, t);
    return post({
      fundId: fee.fundId,
      date: toDay(paidDate ?? new Date()),
      description: `Management fee for ${feePeriod(fee)} paid`,
      source: { type: 'fee_calculation', id: fee.id, event: 'paid' },
      metadata: { feeCalculationId: fee.id },
      lines: [
        { account: 'management_fee_payable', debit: fee.netFeeAmount },
        { account: 'cash', credit: fee.netFeeAmount },
      ],
    }, t);
  });
}

/** A fee reversed: whatever was posted for it (accrual, and payment if any) is mirrored. */
export async function feeReversed(fee: FeeCalculation, transaction?: Transaction): Promise<JournalEntry[]> {
  return inTransaction(transaction, (t) =>
    reversePostings({ type: 'fee_calculation', id: fee.id, events: ['posted', 'paid'] }, `Management fee for ${feePeriod(fee)} reversed`, t));
}

export { investmentRecorded, investmentRemoved, investmentEventRecorded, investmentBooks } from './ledgerPostingInvestments';
export { drawdownFunded, paydownProcessed, interestAccrued } from './ledgerPostingCredit';
