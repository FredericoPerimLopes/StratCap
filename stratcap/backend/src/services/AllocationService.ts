import { Decimal } from 'decimal.js';
import { Transaction } from 'sequelize';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import Commitment from '../models/Commitment';
import CapitalActivity from '../models/CapitalActivity';
import LedgerTransaction from '../models/Transaction';
import WaterfallCalculation from '../models/WaterfallCalculation';
import InvestorEntity from '../models/InvestorEntity';
import InvestorClass from '../models/InvestorClass';
import sequelize from '../db/database';
import { AppError } from '../middleware/errorHandler';
import * as ledgerPosting from './ledgerPosting';
import { interestSettled, keepEqualization, refundPayout } from './equalizationHooks';
import feeBilling, { commitmentPortionOfPayment } from './FeeBillingService';

export interface AllocationSummary {
  totalAllocated: string;
  allocationCount: number;
  byStatus: Record<string, number>;
  byInvestorClass: Record<string, {
    count: number;
    amount: string;
  }>;
}

export interface InvestorAllocationHistory {
  investorEntityId: number;
  investorEntity: InvestorEntity;
  commitments: Array<{
    commitment: Commitment;
    capitalAllocations: CapitalAllocation[];
    distributionAllocations: DistributionAllocation[];
    totalCalled: string;
    totalDistributed: string;
    unfundedBalance: string;
  }>;
  totalCommitment: string;
  totalCalled: string;
  totalDistributed: string;
  totalUnfunded: string;
}

class AllocationService {
  /**
   * Get allocation summary for a capital activity
   */
  async getCapitalAllocationSummary(capitalActivityId: number): Promise<AllocationSummary> {
    const allocations = await CapitalAllocation.findAll({
      where: { capitalActivityId },
      include: [
        {
          model: InvestorClass,
          as: 'investorClass',
        },
      ],
    });

    const totalAllocated = allocations.reduce(
      (sum, allocation) => sum.add(new Decimal(allocation.allocationAmount)),
      new Decimal(0)
    );

    const byStatus = allocations.reduce((summary, allocation) => {
      summary[allocation.status] = (summary[allocation.status] || 0) + 1;
      return summary;
    }, {} as Record<string, number>);

    const byInvestorClass = allocations.reduce((summary, allocation) => {
      const className = `Class ${allocation.investorClassId}` || 'Unknown';
      if (!summary[className]) {
        summary[className] = { count: 0, amount: '0' };
      }
      summary[className].count += 1;
      summary[className].amount = new Decimal(summary[className].amount)
        .add(new Decimal(allocation.allocationAmount))
        .toString();
      return summary;
    }, {} as Record<string, { count: number; amount: string }>);

    return {
      totalAllocated: totalAllocated.toString(),
      allocationCount: allocations.length,
      byStatus,
      byInvestorClass,
    };
  }

  /**
   * Get distribution allocation summary for a capital activity
   */
  async getDistributionAllocationSummary(capitalActivityId: number): Promise<AllocationSummary> {
    const allocations = await DistributionAllocation.findAll({
      where: { capitalActivityId },
      include: [
        {
          model: InvestorClass,
          as: 'investorClass',
        },
      ],
    });

    const totalAllocated = allocations.reduce(
      (sum, allocation) => sum.add(new Decimal(allocation.totalDistribution)),
      new Decimal(0)
    );

    const byStatus = allocations.reduce((summary, allocation) => {
      summary[allocation.status] = (summary[allocation.status] || 0) + 1;
      return summary;
    }, {} as Record<string, number>);

    const byInvestorClass = allocations.reduce((summary, allocation) => {
      const className = `Class ${allocation.investorClassId}` || 'Unknown';
      if (!summary[className]) {
        summary[className] = { count: 0, amount: '0' };
      }
      summary[className].count += 1;
      summary[className].amount = new Decimal(summary[className].amount)
        .add(new Decimal(allocation.totalDistribution))
        .toString();
      return summary;
    }, {} as Record<string, { count: number; amount: string }>);

    return {
      totalAllocated: totalAllocated.toString(),
      allocationCount: allocations.length,
      byStatus,
      byInvestorClass,
    };
  }

  /**
   * Get comprehensive allocation history for an investor
   */
  async getInvestorAllocationHistory(
    investorEntityId: number,
    fundId?: number
  ): Promise<InvestorAllocationHistory> {
    const whereClause: any = { investorEntityId };
    if (fundId) {
      whereClause.fundId = fundId;
    }

    const commitments = await Commitment.findAll({
      where: whereClause,
      include: [
        {
          model: InvestorEntity,
          as: 'investorEntity',
        },
      ],
    });

    if (commitments.length === 0) {
      throw new Error('No commitments found for this investor');
    }

    const investorEntity = commitments[0].investorEntity;
    const commitmentDetails = [];

    let totalCommitment = new Decimal(0);
    let totalCalled = new Decimal(0);
    let totalDistributed = new Decimal(0);

    for (const commitment of commitments) {
      // Get capital allocations
      const capitalAllocations = await CapitalAllocation.findAll({
        where: { commitmentId: commitment.id },
      });

      // Get distribution allocations
      const distributionAllocations = await DistributionAllocation.findAll({
        where: { commitmentId: commitment.id },
      });

      const commitmentAmount = new Decimal(commitment.commitmentAmount);
      const calledAmount = capitalAllocations.reduce(
        (sum, allocation) => sum.add(new Decimal(allocation.allocationAmount)),
        new Decimal(0)
      );
      const distributedAmount = distributionAllocations.reduce(
        (sum, allocation) => sum.add(new Decimal(allocation.totalDistribution)),
        new Decimal(0)
      );
      const unfundedBalance = commitmentAmount.sub(calledAmount);

      commitmentDetails.push({
        commitment,
        capitalAllocations,
        distributionAllocations,
        totalCalled: calledAmount.toString(),
        totalDistributed: distributedAmount.toString(),
        unfundedBalance: unfundedBalance.toString(),
      });

      totalCommitment = totalCommitment.add(commitmentAmount);
      totalCalled = totalCalled.add(calledAmount);
      totalDistributed = totalDistributed.add(distributedAmount);
    }

    const totalUnfunded = totalCommitment.sub(totalCalled);

    return {
      investorEntityId,
      investorEntity,
      commitments: commitmentDetails,
      totalCommitment: totalCommitment.toString(),
      totalCalled: totalCalled.toString(),
      totalDistributed: totalDistributed.toString(),
      totalUnfunded: totalUnfunded.toString(),
    };
  }

  /** Close an approved activity once every investor allocation is settled. Moves no money. */
  async completeCapitalActivity(id: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const { activity, allocations } = await this.lockActivity(id, transaction);
      if (activity.status !== 'approved') {
        throw new AppError('Only an approved activity can be completed', 400);
      }
      const unpaid = allocations.filter((a) => a.status !== 'paid' && a.status !== 'waived').length;
      if (unpaid) {
        throw new AppError(
          `${unpaid} of ${allocations.length} investor allocations are not paid yet. Record the payments before completing.`,
          400
        );
      }
      await activity.update({ status: 'completed', completedAt: new Date() }, { transaction });
    });
  }

  /** Cancel an activity that no money has been recorded against. */
  async cancelCapitalActivity(id: number, reason?: string): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const { activity, allocations } = await this.lockActivity(id, transaction);
      if (activity.status === 'completed' || activity.status === 'cancelled') {
        throw new AppError(`Cannot cancel a ${activity.status} activity`, 400);
      }
      keepEqualization(activity, 'cancelled');
      if (allocations.some((a) => a.status === 'paid' || a.status === 'partial')) {
        throw new AppError('Money has been recorded against this activity, so it cannot be cancelled', 400);
      }
      await feeBilling.releaseFeesFromCall(id, transaction);
      await activity.update({ status: 'cancelled', notes: reason || 'Activity cancelled' }, { transaction });
      await ledgerPosting.capitalActivityCancelled(activity, transaction);
      const options = { where: { capitalActivityId: id }, transaction };
      if (activity.eventType === 'capital_call') {
        await CapitalAllocation.update({ status: 'waived' }, options);
      } else if (activity.eventType === 'distribution') {
        await DistributionAllocation.update({ status: 'cancelled' }, options);
      }
    });
  }

  /** Remove an activity that never took effect: not approved, and no money recorded. */
  async deleteCapitalActivity(id: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const { activity, allocations } = await this.lockActivity(id, transaction);
      if (activity.status === 'approved' || activity.status === 'completed') {
        throw new AppError(`This activity is ${activity.status}. Only a draft, pending or cancelled one can be deleted.`, 400);
      }
      keepEqualization(activity, 'deleted');
      if (allocations.some((a) => a.status === 'paid' || a.status === 'partial')) {
        throw new AppError('Money has been recorded against this activity, so it cannot be deleted', 400);
      }
      const options = { where: { capitalActivityId: id }, transaction };
      if ((await LedgerTransaction.count(options)) || (await WaterfallCalculation.count(options))) {
        throw new AppError('Transactions or waterfall calculations are linked to this activity, so it cannot be deleted', 400);
      }
      await feeBilling.releaseFeesFromCall(id, transaction);
      await CapitalAllocation.destroy(options);
      await DistributionAllocation.destroy(options);
      await activity.destroy({ transaction });
    });
  }

  private async lockActivity(id: number, transaction: Transaction) {
    const lock = transaction.LOCK.UPDATE;
    const activity = await CapitalActivity.findByPk(id, { transaction, lock });
    if (!activity) {
      throw new AppError('Capital activity not found', 404);
    }
    const options = { where: { capitalActivityId: id }, transaction, lock };
    const allocations: Array<{ status: string }> =
      activity.eventType === 'distribution'
        ? await DistributionAllocation.findAll(options)
        : await CapitalAllocation.findAll(options);
    return { activity, allocations };
  }

  /**
   * Record money received on a capital call allocation.
   * Send either `amountReceived` (this payment, added to what is already recorded under the row lock)
   * or `paidAmount` (the total paid on the allocation to date). Only the increase counts toward the
   * commitment's paid-in capital, and the total may never exceed what is due.
   */
  async updateCapitalAllocationPayment(
    allocationId: number,
    payment: { paidAmount?: string | number; amountReceived?: string | number },
    paidDate: Date,
    notes?: string
  ): Promise<void> {
    const isBlank = (value: unknown) => value === undefined || value === null || value === '';
    const byInstalment = !isBlank(payment.amountReceived);
    if (byInstalment && !isBlank(payment.paidAmount)) {
      throw new AppError('Send amountReceived (this payment) or paidAmount (the total paid to date), not both', 400);
    }
    const given = String(byInstalment ? payment.amountReceived : payment.paidAmount);
    if (!/^\d+(\.\d{1,2})?$/.test(given)) {
      throw new AppError(
        `${byInstalment ? 'Amount received' : 'Paid amount'} must be a number with at most two decimals`,
        400
      );
    }
    if (byInstalment && new Decimal(given).isZero()) {
      throw new AppError('Amount received must be more than zero', 400);
    }
    if (Number.isNaN(paidDate.getTime())) {
      throw new AppError('A valid paid date is required', 400);
    }

    await sequelize.transaction(async (transaction) => {
      const lock = transaction.LOCK.UPDATE;
      const allocation = await CapitalAllocation.findByPk(allocationId, { transaction, lock });
      if (!allocation) {
        throw new AppError('Capital allocation not found', 404);
      }
      if (allocation.status === 'waived') {
        throw new AppError('This capital allocation is waived, so no payment is due', 400);
      }
      await this.requireApproved(allocation.capitalActivityId, 'capital call', 'payments', transaction);

      const due = new Decimal(allocation.allocationAmount);
      const alreadyPaid = new Decimal(allocation.paidAmount || 0);
      const paid = byInstalment ? alreadyPaid.add(given) : new Decimal(given);
      if (paid.greaterThan(due)) {
        throw new AppError(
          `That would bring the total paid to ${paid.toFixed(2)}, more than the ${due.toFixed(2)} due on this allocation. ` +
            `${due.sub(alreadyPaid).toFixed(2)} is outstanding. Overpayments are not accepted.`,
          400
        );
      }
      if (paid.lessThanOrEqualTo(alreadyPaid)) {
        throw new AppError(
          `${alreadyPaid.toFixed(2)} is already recorded as paid on this allocation. ` +
            'paidAmount is the total paid to date, so it must be larger than that.',
          400
        );
      }

      await allocation.update(
        {
          paidAmount: paid.toFixed(2),
          paidDate,
          status: paid.lessThan(due) ? 'partial' : 'paid',
          notes: notes || allocation.notes,
        },
        { transaction }
      );

      const commitment = await Commitment.findByPk(allocation.commitmentId, { transaction, lock });
      if (commitment) {
        const counted = commitmentPortionOfPayment(allocation, paid).sub(commitmentPortionOfPayment(allocation, alreadyPaid));
        const capitalCalled = new Decimal(commitment.capitalCalled).add(counted).sub(interestSettled(allocation, alreadyPaid, paid));
        await commitment.update(
          {
            capitalCalled: capitalCalled.toString(),
            unfundedCommitment: new Decimal(commitment.commitmentAmount).sub(capitalCalled).toString(),
            lastUpdated: new Date(),
          },
          { transaction }
        );
      }
      await ledgerPosting.callPaymentReceived(allocation, paid.sub(alreadyPaid), paidDate, transaction);
      await feeBilling.settleFeesOnAllocation(allocation, paidDate, transaction);
    });
  }

  /**
   * Record the payout of a distribution allocation. A payout is always the whole allocation.
   */
  async updateDistributionAllocationPayment(
    allocationId: number,
    paymentDate: Date,
    notes?: string
  ): Promise<void> {
    if (Number.isNaN(paymentDate.getTime())) {
      throw new AppError('A valid payment date is required', 400);
    }

    await sequelize.transaction(async (transaction) => {
      const lock = transaction.LOCK.UPDATE;
      const allocation = await DistributionAllocation.findByPk(allocationId, { transaction, lock });
      if (!allocation) {
        throw new AppError('Distribution allocation not found', 404);
      }
      if (allocation.status === 'paid' || allocation.status === 'cancelled') {
        throw new AppError(`This distribution allocation is already ${allocation.status}`, 400);
      }
      await this.requireApproved(allocation.capitalActivityId, 'distribution', 'payouts', transaction);

      await allocation.update(
        { paymentDate, status: 'paid', notes: notes || allocation.notes },
        { transaction }
      );

      const commitment = await Commitment.findByPk(allocation.commitmentId, { transaction, lock });
      if (commitment) {
        await commitment.update(
          refundPayout(allocation, commitment) ?? {
            capitalReturned: new Decimal(commitment.capitalReturned)
              .add(new Decimal(allocation.returnOfCapital))
              .toString(),
            lastUpdated: new Date(),
          },
          { transaction }
        );
      }
      await ledgerPosting.distributionPaid(allocation, transaction);
    });
  }

  /**
   * Money moves only on an approved activity. Read without a lock: approve, complete and cancel
   * lock the activity before its allocations, so locking it here, after the allocation, could deadlock.
   * Cancel and complete still see this payment, because they wait for the allocation row.
   */
  private async requireApproved(
    capitalActivityId: number,
    kind: 'capital call' | 'distribution',
    what: 'payments' | 'payouts',
    transaction: Transaction
  ): Promise<void> {
    const activity = await CapitalActivity.findByPk(capitalActivityId, { transaction });
    if (!activity) {
      throw new AppError('Capital activity not found', 404);
    }
    if (activity.status === 'draft' || activity.status === 'pending') {
      throw new AppError(`This ${kind} is not approved yet. Approve it before recording ${what}.`, 400);
    }
    if (activity.status !== 'approved') {
      throw new AppError(`This ${kind} is ${activity.status}, so no ${what} can be recorded`, 400);
    }
  }

  /**
   * Calculate fund-level allocation metrics
   */
  async getFundAllocationMetrics(fundId: number) {
    // Get all commitments for the fund
    const commitments = await Commitment.findAll({
      where: { fundId, status: 'active' },
    });

    const totalCommitments = commitments.reduce(
      (sum, commitment) => sum.add(new Decimal(commitment.commitmentAmount)),
      new Decimal(0)
    );

    const totalCalled = commitments.reduce(
      (sum, commitment) => sum.add(new Decimal(commitment.capitalCalled)),
      new Decimal(0)
    );

    const totalReturned = commitments.reduce(
      (sum, commitment) => sum.add(new Decimal(commitment.capitalReturned)),
      new Decimal(0)
    );

    const totalUnfunded = commitments.reduce(
      (sum, commitment) => sum.add(new Decimal(commitment.unfundedCommitment)),
      new Decimal(0)
    );

    // Calculate percentages
    const calledPercentage = totalCommitments.isZero() 
      ? new Decimal(0) 
      : totalCalled.div(totalCommitments).mul(100);
    
    const returnedPercentage = totalCalled.isZero() 
      ? new Decimal(0) 
      : totalReturned.div(totalCalled).mul(100);

    // Get pending allocations
    const pendingCapitalAllocations = await CapitalAllocation.count({
      where: { 
        fundId,
        status: ['pending', 'notified', 'partial'],
      },
    });

    const pendingDistributionAllocations = await DistributionAllocation.count({
      where: { 
        fundId,
        status: ['pending', 'approved'],
      },
    });

    return {
      totalCommitments: totalCommitments.toString(),
      totalCalled: totalCalled.toString(),
      totalReturned: totalReturned.toString(),
      totalUnfunded: totalUnfunded.toString(),
      calledPercentage: calledPercentage.toString(),
      returnedPercentage: returnedPercentage.toString(),
      commitmentCount: commitments.length,
      pendingCapitalAllocations,
      pendingDistributionAllocations,
    };
  }

  /**
   * Validate allocation amounts against commitments
   */
  async validateAllocations(
    allocations: Array<{ commitmentId: number; amount: string }>
  ): Promise<Array<{ commitmentId: number; isValid: boolean; error?: string }>> {
    const results = [];

    for (const allocation of allocations) {
      const commitment = await Commitment.findByPk(allocation.commitmentId);
      
      if (!commitment) {
        results.push({
          commitmentId: allocation.commitmentId,
          isValid: false,
          error: 'Commitment not found',
        });
        continue;
      }

      if (commitment.status !== 'active') {
        results.push({
          commitmentId: allocation.commitmentId,
          isValid: false,
          error: 'Commitment is not active',
        });
        continue;
      }

      const allocationAmount = new Decimal(allocation.amount);
      const unfundedAmount = new Decimal(commitment.unfundedCommitment);

      if (allocationAmount.greaterThan(unfundedAmount)) {
        results.push({
          commitmentId: allocation.commitmentId,
          isValid: false,
          error: 'Allocation exceeds unfunded commitment',
        });
        continue;
      }

      if (allocationAmount.lessThanOrEqualTo(0)) {
        results.push({
          commitmentId: allocation.commitmentId,
          isValid: false,
          error: 'Allocation amount must be positive',
        });
        continue;
      }

      results.push({
        commitmentId: allocation.commitmentId,
        isValid: true,
      });
    }

    return results;
  }
}

export default AllocationService;