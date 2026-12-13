import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import CapitalActivity from '../models/CapitalActivity';
import DistributionAllocation from '../models/DistributionAllocation';
import Commitment from '../models/Commitment';
import Fund from '../models/Fund';
import InvestorEntity from '../models/InvestorEntity';
import InvestorClass from '../models/InvestorClass';
import NotificationService from './NotificationService';
import { toDecimalRate } from './PreferredReturnService';
import { GeneralLedgerService } from './GeneralLedgerService';
import { safeRecordCashTransaction } from './CashTransactionRecorder';
import { AppError } from '../middleware/errorHandler';
import logger from '../utils/logger';

export interface DistributionRequest {
  fundId: number;
  eventNumber: string;
  eventDate: Date;
  description: string;
  totalDistributionAmount: string;
  distributionBreakdown: {
    returnOfCapital: string;
    gain: string;
    carriedInterest: string;
    managementFees: string;
    otherFees: string;
    expenses: string;
  };
  waterfallTier?: number;
  includeClasses?: number[];
  excludeInvestors?: number[];
  createdBy: number;
  /** Recallable distributions restore LP unfunded commitment when paid. */
  isRecallable?: boolean;
  /** Recallable portion; defaults to the return-of-capital amount when isRecallable is set. */
  recallableAmount?: string;
}

export interface WaterfallCalculation {
  investorId: number;
  commitmentId: number;
  tier: number;
  returnOfCapital: string;
  preferredReturn: string;
  capitalGains: string;
  catchUp: string;
  /** LP allocations never carry GP carried interest; always '0' for LPs */
  carriedInterest: string;
  /** returnOfCapital + preferredReturn + capitalGains */
  totalDistribution: string;
  calculation: Record<string, any>;
}

export interface DistributionResult {
  capitalActivity: CapitalActivity;
  allocations: DistributionAllocation[];
  totalDistributed: string;
  waterfallCalculations: WaterfallCalculation[];
  distributionErrors: Array<{
    commitmentId: number;
    error: string;
  }>;
}

class DistributionService {
  private notificationService: NotificationService;
  private generalLedgerService: GeneralLedgerService;

  constructor() {
    this.notificationService = new NotificationService();
    this.generalLedgerService = new GeneralLedgerService();
  }

  /**
   * Resolve the recallable amount for a distribution request (Decimal, >= 0, capped at the total).
   */
  private resolveRecallableAmount(request: DistributionRequest): Decimal {
    if (!request.isRecallable) return new Decimal(0);
    let recallable: Decimal;
    try {
      recallable = request.recallableAmount !== undefined && request.recallableAmount !== null && request.recallableAmount !== ''
        ? new Decimal(request.recallableAmount)
        : new Decimal(request.distributionBreakdown.returnOfCapital || 0);
    } catch {
      throw new AppError('recallableAmount must be a number', 400);
    }
    if (!recallable.isFinite() || recallable.lt(0)) {
      throw new AppError('recallableAmount must be zero or positive', 400);
    }
    const total = new Decimal(request.totalDistributionAmount || 0);
    if (recallable.gt(total)) {
      throw new AppError('recallableAmount cannot exceed the total distribution amount', 400);
    }
    return recallable;
  }

  /**
   * Create a new distribution with waterfall calculations
   */
  async createDistribution(request: DistributionRequest): Promise<DistributionResult> {
    // Validate fund exists and is active
    const fund = await Fund.findByPk(request.fundId);
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    // Get eligible commitments
    const commitments = await this.getEligibleCommitments(
      request.fundId,
      request.includeClasses,
      request.excludeInvestors
    );

    if (commitments.length === 0) {
      throw new AppError('No eligible commitments found for this distribution', 400);
    }

    // Return of capital is split pro rata on called capital; any excess would have no LP to land on.
    const returnOfCapital = new Decimal(request.distributionBreakdown.returnOfCapital || 0);
    const totalCalledCapital = commitments.reduce(
      (sum, commitment) => sum.add(new Decimal(commitment.capitalCalled || 0)),
      new Decimal(0)
    );
    if (returnOfCapital.gt(totalCalledCapital)) {
      throw new AppError('Return of capital exceeds total called capital for this fund', 400);
    }

    const recallableAmount = this.resolveRecallableAmount(request);

    // Create the capital activity
    const capitalActivity = await CapitalActivity.create({
      fundId: request.fundId,
      eventType: 'distribution',
      eventNumber: request.eventNumber,
      eventDate: request.eventDate,
      description: request.description,
      status: 'draft',
      totalAmount: request.totalDistributionAmount,
      currency: fund.currency,
      calculations: {
        distributionBreakdown: request.distributionBreakdown,
        waterfallTier: request.waterfallTier,
      },
      metadata: {
        createdBy: request.createdBy,
        isRecallable: Boolean(request.isRecallable) && recallableAmount.gt(0),
        recallableAmount: recallableAmount.toString(),
      },
    });

    // Calculate waterfall distributions
    const waterfallResult = await this.calculateWaterfallDistributions(
      commitments,
      request.distributionBreakdown,
      fund,
      new Date(request.eventDate)
    );

    // GP carried interest is recorded on the activity, not paid out pro-rata to LPs
    const gpCarriedInterest = new Decimal(request.distributionBreakdown.carriedInterest || 0);
    await capitalActivity.update({
      calculations: {
        ...(capitalActivity.calculations || {}),
        gpCarriedInterest: gpCarriedInterest.toString(),
        lpTotalDistribution: waterfallResult
          .reduce((sum, c) => sum.add(new Decimal(c.totalDistribution)), new Decimal(0))
          .toString(),
      },
    });

    // Create distribution allocations
    const allocations = await this.createDistributionAllocations(
      capitalActivity,
      waterfallResult,
      request.distributionBreakdown,
      recallableAmount
    );

    const totalDistributed = allocations.reduce(
      (sum, allocation) => sum.add(new Decimal(allocation.totalDistribution)),
      new Decimal(0)
    );

    return {
      capitalActivity,
      allocations,
      totalDistributed: totalDistributed.toString(),
      waterfallCalculations: waterfallResult,
      distributionErrors: [],
    };
  }

  /**
   * Get eligible commitments for distribution
   */
  private async getEligibleCommitments(
    fundId: number,
    includeClasses?: number[],
    excludeInvestors?: number[]
  ): Promise<Commitment[]> {
    const whereClause: any = {
      fundId,
      status: 'active',
    };

    if (includeClasses && includeClasses.length > 0) {
      whereClause.investorClassId = includeClasses;
    }

    if (excludeInvestors && excludeInvestors.length > 0) {
      whereClause.investorEntityId = {
        [Op.notIn]: excludeInvestors,
      };
    }

    return Commitment.findAll({
      where: whereClause,
      include: [
        {
          model: InvestorEntity,
          as: 'investorEntity',
        },
        {
          model: InvestorClass,
          as: 'investorClass',
        },
      ],
    });
  }

  /**
   * Calculate waterfall distributions based on fund terms
   */
  private async calculateWaterfallDistributions(
    commitments: Commitment[],
    distributionBreakdown: DistributionRequest['distributionBreakdown'],
    fund: Fund,
    asOfDate: Date = new Date()
  ): Promise<WaterfallCalculation[]> {
    const calculations: WaterfallCalculation[] = [];
    
    // Total LP amounts to distribute (GP carried interest is NOT part of the LP pool)
    const totalReturnOfCapital = new Decimal(distributionBreakdown.returnOfCapital || 0);
    const totalGain = new Decimal(distributionBreakdown.gain || 0);

    // Calculate total capital called and commitment amounts
    const totalCapitalCalled = commitments.reduce(
      (sum, commitment) => sum.add(new Decimal(commitment.capitalCalled || 0)),
      new Decimal(0)
    );

    const totalCommitments = commitments.reduce(
      (sum, commitment) => sum.add(new Decimal(commitment.commitmentAmount || 0)),
      new Decimal(0)
    );

    const preferredReturnRate = toDecimalRate(fund.preferredReturnRate);
    const carriedInterestRate = toDecimalRate(fund.carriedInterestRate || 0);
    const asOf = isNaN(asOfDate.getTime()) ? new Date() : asOfDate;

    // Calculate distributions for each commitment
    for (const commitment of commitments) {
      const capitalCalled = new Decimal(commitment.capitalCalled || 0);
      const commitmentAmount = new Decimal(commitment.commitmentAmount || 0);
      
      // Pro-rata share based on capital called
      const capitalCalledShare = totalCapitalCalled.isZero() 
        ? new Decimal(0) 
        : capitalCalled.div(totalCapitalCalled);

      // Pro-rata share based on commitment
      const commitmentShare = totalCommitments.isZero() 
        ? new Decimal(0) 
        : commitmentAmount.div(totalCommitments);

      // Calculate return of capital (based on capital called)
      const returnOfCapital = totalReturnOfCapital.mul(capitalCalledShare);

      // LP share of the gain pool
      const gainShare = totalGain.greaterThan(0) ? totalGain.mul(commitmentShare) : new Decimal(0);

      // Accrued preferred return (simple interest since commitment date), paid first out of the gain share
      const commitmentDate = commitment.commitmentDate ? new Date(commitment.commitmentDate as any) : null;
      const days = commitmentDate && !isNaN(commitmentDate.getTime())
        ? Math.max(0, Math.floor((asOf.getTime() - commitmentDate.getTime()) / (1000 * 60 * 60 * 24)))
        : 0;
      const accruedPreferred = capitalCalled.mul(preferredReturnRate).mul(days).div(365);
      const preferredReturn = Decimal.min(gainShare, accruedPreferred);
      const capitalGains = gainShare.sub(preferredReturn);

      const catchUp = new Decimal(0);

      // LP total = return of capital + preferred return + capital gains (no GP carry)
      const totalDistribution = returnOfCapital.add(preferredReturn).add(capitalGains);

      calculations.push({
        investorId: commitment.investorEntityId,
        commitmentId: commitment.id,
        tier: 1, // Simplified - single tier
        returnOfCapital: returnOfCapital.toString(),
        preferredReturn: preferredReturn.toString(),
        capitalGains: capitalGains.toString(),
        catchUp: catchUp.toString(),
        carriedInterest: '0',
        totalDistribution: totalDistribution.toString(),
        calculation: {
          capitalCalled: capitalCalled.toString(),
          capitalCalledShare: capitalCalledShare.toString(),
          commitmentShare: commitmentShare.toString(),
          daysSinceCommitment: days,
          accruedPreferredReturn: accruedPreferred.toString(),
          preferredReturnRate: preferredReturnRate.toString(),
          carriedInterestRate: carriedInterestRate.toString(),
        },
      });
    }

    return calculations;
  }

  /**
   * Create distribution allocation records
   */
  private async createDistributionAllocations(
    capitalActivity: CapitalActivity,
    waterfallCalculations: WaterfallCalculation[],
    distributionBreakdown: DistributionRequest['distributionBreakdown'],
    recallableAmount: Decimal = new Decimal(0)
  ): Promise<DistributionAllocation[]> {
    const allocations: DistributionAllocation[] = [];

    // Recallable capital is spread by each LP's share of return of capital
    // (or of the total LP distribution when there is no return of capital).
    const totalLpReturnOfCapital = waterfallCalculations.reduce(
      (sum, c) => sum.add(new Decimal(c.returnOfCapital)), new Decimal(0)
    );
    const totalLpDistribution = waterfallCalculations.reduce(
      (sum, c) => sum.add(new Decimal(c.totalDistribution)), new Decimal(0)
    );

    const totalDistributionAmount = new Decimal(capitalActivity.totalAmount);
    const totalFees = new Decimal(distributionBreakdown.managementFees)
      .add(new Decimal(distributionBreakdown.otherFees));
    const totalExpenses = new Decimal(distributionBreakdown.expenses);

    for (const calculation of waterfallCalculations) {
      const commitment = await Commitment.findByPk(calculation.commitmentId);
      if (!commitment) continue;

      const totalDistribution = new Decimal(calculation.totalDistribution);
      const returnOfCapital = new Decimal(calculation.returnOfCapital);
      // gain = preferred return + capital gains
      const gain = totalDistribution.sub(returnOfCapital);
      // LPs never receive GP carried interest
      const carriedInterest = new Decimal(0);

      // Pro-rata allocation of fees and expenses
      const distributionShare = totalDistributionAmount.isZero() 
        ? new Decimal(0) 
        : totalDistribution.div(totalDistributionAmount);
      
      const managementFees = totalFees.mul(distributionShare);
      const expenses = totalExpenses.mul(distributionShare);
      const netDistribution = totalDistribution.sub(managementFees).sub(expenses);

      let recallableShare = new Decimal(0);
      if (recallableAmount.gt(0)) {
        recallableShare = totalLpReturnOfCapital.gt(0)
          ? recallableAmount.mul(returnOfCapital).div(totalLpReturnOfCapital)
          : totalLpDistribution.gt(0)
            ? recallableAmount.mul(totalDistribution).div(totalLpDistribution)
            : new Decimal(0);
        recallableShare = Decimal.min(recallableShare, totalDistribution).toDecimalPlaces(2, Decimal.ROUND_DOWN);
      }

      const allocation = await DistributionAllocation.create({
        capitalActivityId: capitalActivity.id,
        commitmentId: calculation.commitmentId,
        fundId: commitment.fundId,
        investorEntityId: commitment.investorEntityId,
        investorClassId: commitment.investorClassId,
        totalDistribution: totalDistribution.toString(),
        returnOfCapital: returnOfCapital.toString(),
        gain: gain.toString(),
        carriedInterest: carriedInterest.toString(),
        managementFees: managementFees.toString(),
        otherFees: new Decimal(0).toString(), // Allocated in managementFees for simplicity
        expenses: expenses.toString(),
        netDistribution: netDistribution.toString(),
        percentageOfTotal: distributionShare.toString(),
        distributionDate: capitalActivity.eventDate,
        status: 'pending',
        waterfallTier: calculation.tier,
        waterfallCalculations: {
          ...calculation.calculation,
          preferredReturn: calculation.preferredReturn,
          capitalGains: calculation.capitalGains,
          recallableAmount: recallableShare.toString(),
        },
      });

      allocations.push(allocation);
    }

    return allocations;
  }

  /**
   * Approve a distribution and send notifications
   */
  async approveDistribution(capitalActivityId: number, approvedBy: number): Promise<void> {
    const capitalActivity = await CapitalActivity.findByPk(capitalActivityId);
    if (!capitalActivity) {
      throw new AppError('Capital activity not found', 404);
    }

    if (capitalActivity.status !== 'draft') {
      throw new AppError('Distribution must be in draft status to approve', 400);
    }

    // Update capital activity status
    await capitalActivity.update({
      status: 'approved',
      approvedBy,
      approvedAt: new Date(),
    });

    // Update all allocations to approved status and send notifications
    const allocations = await DistributionAllocation.findAll({
      where: { capitalActivityId },
      include: [
        {
          model: InvestorEntity,
          as: 'investorEntity',
        },
      ],
    });

    // Approval stands on its own: a missing template or a failed send is logged, not fatal.
    const canNotify = await this.notificationService.hasActiveTemplate('distribution');
    if (!canNotify) {
      logger.warn(`No active distribution notification template; approving distribution ${capitalActivityId} without sending notifications`);
    }

    for (const allocation of allocations) {
      await allocation.update({ status: 'approved' });

      if (!canNotify) continue;
      try {
        await this.notificationService.sendDistributionNotification(allocation, capitalActivity);
      } catch (error) {
        logger.warn(`Distribution ${capitalActivityId}: notification for allocation ${allocation.id} failed: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  /**
   * Process distribution payments
   */
  async processDistributionPayments(
    capitalActivityId: number,
    paymentDate: Date
  ): Promise<void> {
    const capitalActivity = await CapitalActivity.findByPk(capitalActivityId);
    if (!capitalActivity) {
      throw new AppError('Capital activity not found', 404);
    }

    const allocations = await DistributionAllocation.findAll({
      where: { 
        capitalActivityId,
        status: 'approved'
      },
    });

    const isRecallable = Boolean(capitalActivity.metadata?.isRecallable);
    let totalPaid = new Decimal(0);
    let totalRecalled = new Decimal(0);

    for (const allocation of allocations) {
      await allocation.update({
        status: 'paid',
        paymentDate,
      });
      totalPaid = totalPaid.add(new Decimal(allocation.totalDistribution || 0));

      // Investor ledger row for the distribution paid on this allocation.
      await safeRecordCashTransaction({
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
      });

      // Update commitment balances
      const commitment = await Commitment.findByPk(allocation.commitmentId);
      if (commitment) {
        const currentCapitalReturned = new Decimal(commitment.capitalReturned || 0);
        const newCapitalReturned = currentCapitalReturned.add(new Decimal(allocation.returnOfCapital || 0));
        const updates: Record<string, any> = {
          capitalReturned: newCapitalReturned.toString(),
          lastUpdated: new Date(),
        };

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
            recallableCapitalRestored: new Decimal(commitment.metadata?.recallableCapitalRestored || 0)
              .add(restored).toString(),
          };
          totalRecalled = totalRecalled.add(restored);
        }

        await commitment.update(updates);
      }
    }

    if (isRecallable) {
      await capitalActivity.update({
        metadata: {
          ...(capitalActivity.metadata || {}),
          recallableCapitalRestored: totalRecalled.toString(),
        },
      });
    }

    // Post the cash distribution: Dr Partners Capital - Distributions / Cr Cash. Best effort.
    if (totalPaid.gt(0)) {
      await this.generalLedgerService.safePostOperationalEvent({
        eventType: 'distribution',
        fundId: capitalActivity.fundId,
        amount: totalPaid.toString(),
        entryDate: paymentDate,
        reference: capitalActivity.eventNumber,
        description: `Distribution ${capitalActivity.eventNumber} paid`,
        userId: capitalActivity.approvedBy,
        sourceId: capitalActivity.id,
        breakdown: { recallableCapitalRestored: totalRecalled.toString() },
      });
    }

    // Update capital activity status
    await CapitalActivity.update(
      { 
        status: 'completed',
        completedAt: new Date(),
      },
      { where: { id: capitalActivityId } }
    );
  }

  /**
   * Get distribution summary with allocation details
   */
  async getDistributionSummary(capitalActivityId: number) {
    const capitalActivity = await CapitalActivity.findByPk(capitalActivityId, {
      include: [
        {
          model: Fund,
          as: 'fund',
        },
      ],
    });

    if (!capitalActivity) {
      throw new AppError('Capital activity not found', 404);
    }

    const allocations = await DistributionAllocation.findAll({
      where: { capitalActivityId },
      include: [
        {
          model: InvestorEntity,
          as: 'investorEntity',
        },
        {
          model: InvestorClass,
          as: 'investorClass',
        },
        {
          model: Commitment,
          as: 'commitment',
        },
      ],
    });

    const totalDistributed = allocations.reduce(
      (sum, allocation) => sum.add(new Decimal(allocation.totalDistribution)),
      new Decimal(0)
    );

    const totalReturnOfCapital = allocations.reduce(
      (sum, allocation) => sum.add(new Decimal(allocation.returnOfCapital)),
      new Decimal(0)
    );

    const totalGain = allocations.reduce(
      (sum, allocation) => sum.add(new Decimal(allocation.gain)),
      new Decimal(0)
    );

    const statusSummary = allocations.reduce((summary, allocation) => {
      summary[allocation.status] = (summary[allocation.status] || 0) + 1;
      return summary;
    }, {} as Record<string, number>);

    return {
      capitalActivity,
      allocations,
      totalDistributed: totalDistributed.toString(),
      totalReturnOfCapital: totalReturnOfCapital.toString(),
      totalGain: totalGain.toString(),
      allocationCount: allocations.length,
      statusSummary,
    };
  }
}

export default DistributionService;