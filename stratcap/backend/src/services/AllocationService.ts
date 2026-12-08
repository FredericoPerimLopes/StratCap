import { Decimal } from 'decimal.js';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import Commitment from '../models/Commitment';
import InvestorEntity from '../models/InvestorEntity';
import InvestorClass from '../models/InvestorClass';
import sequelize from '../db/database';
import { AppError } from '../middleware/errorHandler';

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

  /**
   * Record money received on a capital call allocation.
   * `paidAmount` is the total paid on the allocation to date, not an instalment,
   * so only the increase counts toward the commitment's paid-in capital.
   */
  async updateCapitalAllocationPayment(
    allocationId: number,
    paidAmount: string,
    paidDate: Date,
    notes?: string
  ): Promise<void> {
    if (!/^\d+(\.\d{1,2})?$/.test(String(paidAmount))) {
      throw new AppError('Paid amount must be a number with at most two decimals', 400);
    }
    if (Number.isNaN(paidDate.getTime())) {
      throw new AppError('A valid paid date is required', 400);
    }
    const paid = new Decimal(paidAmount);

    await sequelize.transaction(async (transaction) => {
      const lock = transaction.LOCK.UPDATE;
      const allocation = await CapitalAllocation.findByPk(allocationId, { transaction, lock });
      if (!allocation) {
        throw new AppError('Capital allocation not found', 404);
      }

      const due = new Decimal(allocation.allocationAmount);
      const alreadyPaid = new Decimal(allocation.paidAmount || 0);
      if (paid.greaterThan(due)) {
        throw new AppError('Paid amount cannot exceed allocation amount', 400);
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
        const capitalCalled = new Decimal(commitment.capitalCalled).add(paid.sub(alreadyPaid));
        await commitment.update(
          {
            capitalCalled: capitalCalled.toString(),
            unfundedCommitment: new Decimal(commitment.commitmentAmount).sub(capitalCalled).toString(),
            lastUpdated: new Date(),
          },
          { transaction }
        );
      }
    });
  }

  /**
   * Update distribution allocation payment status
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
      if (allocation.status === 'paid') {
        throw new AppError('This distribution allocation is already paid', 400);
      }

      await allocation.update(
        { paymentDate, status: 'paid', notes: notes || allocation.notes },
        { transaction }
      );

      const commitment = await Commitment.findByPk(allocation.commitmentId, { transaction, lock });
      if (commitment) {
        await commitment.update(
          {
            capitalReturned: new Decimal(commitment.capitalReturned)
              .add(new Decimal(allocation.returnOfCapital))
              .toString(),
            lastUpdated: new Date(),
          },
          { transaction }
        );
      }
    });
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