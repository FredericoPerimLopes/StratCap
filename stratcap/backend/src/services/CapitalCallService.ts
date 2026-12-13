import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import type { Transaction as SequelizeTransaction } from 'sequelize';
import { AppError } from '../middleware/errorHandler';
import CapitalActivity from '../models/CapitalActivity';
import CapitalAllocation from '../models/CapitalAllocation';
import Commitment from '../models/Commitment';
import Fund from '../models/Fund';
import InvestorEntity from '../models/InvestorEntity';
import InvestorClass from '../models/InvestorClass';
import NotificationService from './NotificationService';
import AllocationService from './AllocationService';
import { GeneralLedgerService } from './GeneralLedgerService';
import { safeRecordCashTransaction } from './CashTransactionRecorder';
import logger from '../utils/logger';

export interface CapitalCallRequest {
  fundId: number;
  eventNumber: string;
  eventDate: Date;
  dueDate?: Date;
  description: string;
  totalAmount: string;
  baseAmount?: string;
  feeAmount?: string;
  expenseAmount?: string;
  purpose?: string;
  allocationMethod: 'pro_rata' | 'custom' | 'class_based';
  customAllocations?: Array<{
    commitmentId: number;
    amount: string;
  }>;
  includeClasses?: number[];
  excludeInvestors?: number[];
  createdBy: number;
}

/** What one recorded payment wrote, so a caller (bank reconciliation) can reverse exactly that. */
export interface CapitalCallPaymentResult {
  received: string;
  cashTransactionId: number | null;
  journalEntryId: number | null;
}

export interface CapitalCallAllocationResult {
  capitalActivity: CapitalActivity;
  allocations: CapitalAllocation[];
  totalAllocated: string;
  allocationErrors: Array<{
    commitmentId: number;
    error: string;
  }>;
}

class CapitalCallService {
  private notificationService: NotificationService;
  private generalLedgerService: GeneralLedgerService;

  constructor() {
    this.notificationService = new NotificationService();
    this.generalLedgerService = new GeneralLedgerService();
  }

  /**
   * Create a new capital call with automatic allocation to investors
   */
  async createCapitalCall(request: CapitalCallRequest): Promise<CapitalCallAllocationResult> {
    // Validate fund exists and is active
    const fund = await Fund.findByPk(request.fundId);
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    if (fund.status === 'closed') {
      throw new Error('Cannot create capital call for closed fund');
    }

    // Create the capital activity
    const capitalActivity = await CapitalActivity.create({
      fundId: request.fundId,
      eventType: 'capital_call',
      eventNumber: request.eventNumber,
      eventDate: request.eventDate,
      dueDate: request.dueDate,
      description: request.description,
      status: 'draft',
      totalAmount: request.totalAmount,
      baseAmount: request.baseAmount,
      feeAmount: request.feeAmount,
      expenseAmount: request.expenseAmount,
      currency: fund.currency,
      purpose: request.purpose,
      metadata: {
        allocationMethod: request.allocationMethod,
        createdBy: request.createdBy,
      },
    });

    // Generate allocations based on method
    const allocationResult = await this.generateAllocations(
      capitalActivity,
      request
    );

    return {
      capitalActivity,
      allocations: allocationResult.allocations,
      totalAllocated: allocationResult.totalAllocated,
      allocationErrors: allocationResult.errors,
    };
  }

  /**
   * Generate allocations for a capital call
   */
  private async generateAllocations(
    capitalActivity: CapitalActivity,
    request: CapitalCallRequest
  ): Promise<{
    allocations: CapitalAllocation[];
    totalAllocated: string;
    errors: Array<{ commitmentId: number; error: string }>;
  }> {
    const allocations: CapitalAllocation[] = [];
    const errors: Array<{ commitmentId: number; error: string }> = [];
    let totalAllocated = new Decimal(0);

    // Get eligible commitments
    const commitments = await this.getEligibleCommitments(
      request.fundId,
      request.includeClasses,
      request.excludeInvestors
    );

    if (commitments.length === 0) {
      throw new Error('No eligible commitments found for this capital call');
    }

    switch (request.allocationMethod) {
      case 'pro_rata': {
        const proRataResult = await this.generateProRataAllocations(
          capitalActivity,
          commitments,
          new Decimal(request.totalAmount)
        );
        allocations.push(...proRataResult.allocations);
        totalAllocated = proRataResult.totalAllocated;
        errors.push(...proRataResult.errors);
        break;
      }

      case 'custom': {
        if (!request.customAllocations) {
          throw new Error('Custom allocations required for custom allocation method');
        }
        const customResult = await this.generateCustomAllocations(
          capitalActivity,
          commitments,
          request.customAllocations
        );
        allocations.push(...customResult.allocations);
        totalAllocated = customResult.totalAllocated;
        errors.push(...customResult.errors);
        break;
      }

      case 'class_based': {
        const classBasedResult = await this.generateClassBasedAllocations(
          capitalActivity,
          commitments,
          new Decimal(request.totalAmount)
        );
        allocations.push(...classBasedResult.allocations);
        totalAllocated = classBasedResult.totalAllocated;
        errors.push(...classBasedResult.errors);
        break;
      }

      default:
        throw new Error('Invalid allocation method');
    }

    return {
      allocations,
      totalAllocated: totalAllocated.toString(),
      errors,
    };
  }

  /**
   * Get eligible commitments for capital call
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
   * Generate pro-rata allocations based on unfunded commitments
   */
  private async generateProRataAllocations(
    capitalActivity: CapitalActivity,
    commitments: Commitment[],
    totalAmount: Decimal
  ): Promise<{
    allocations: CapitalAllocation[];
    totalAllocated: Decimal;
    errors: Array<{ commitmentId: number; error: string }>;
  }> {
    const allocations: CapitalAllocation[] = [];
    const errors: Array<{ commitmentId: number; error: string }> = [];

    // Calculate total unfunded commitments
    const totalUnfunded = commitments.reduce(
      (sum, commitment) => sum.add(new Decimal(commitment.unfundedCommitment)),
      new Decimal(0)
    );

    if (totalUnfunded.isZero()) {
      throw new Error('No unfunded commitments available for allocation');
    }

    let totalAllocated = new Decimal(0);

    // 1. Compute cent-rounded (rounded down) pro-rata amounts, capped at each unfunded commitment
    const targetTotal = totalAmount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const planned = commitments
      .map(commitment => {
        const unfundedAmount = new Decimal(commitment.unfundedCommitment || 0);
        const allocationPercentage = unfundedAmount.isZero() ? new Decimal(0) : unfundedAmount.div(totalUnfunded);
        const rawAmount = targetTotal.mul(allocationPercentage);
        const amount = Decimal.min(rawAmount, unfundedAmount).toDecimalPlaces(2, Decimal.ROUND_DOWN);
        return { commitment, unfundedAmount, allocationPercentage, amount };
      })
      .filter(p => !p.unfundedAmount.isZero()); // Skip fully funded commitments

    // 2. Assign the penny residual to the largest eligible commitments (within their unfunded cap)
    let residual = targetTotal.minus(planned.reduce((sum, p) => sum.add(p.amount), new Decimal(0)));
    if (residual.gt(0)) {
      const byLargest = [...planned].sort((a, b) =>
        new Decimal(b.commitment.commitmentAmount || 0).cmp(new Decimal(a.commitment.commitmentAmount || 0)) ||
        b.unfundedAmount.cmp(a.unfundedAmount)
      );
      for (const p of byLargest) {
        if (residual.lte(0)) break;
        const headroom = p.unfundedAmount.minus(p.amount);
        if (headroom.lte(0)) continue;
        const add = Decimal.min(headroom, residual).toDecimalPlaces(2, Decimal.ROUND_DOWN);
        if (add.lte(0)) continue;
        p.amount = p.amount.add(add);
        residual = residual.minus(add);
      }
    }

    for (const { commitment, unfundedAmount, allocationPercentage, amount } of planned) {
      try {
        const finalAllocationAmount = amount;
        if (finalAllocationAmount.lte(0)) {
          continue;
        }

        const allocation = await CapitalAllocation.create({
          capitalActivityId: capitalActivity.id,
          commitmentId: commitment.id,
          fundId: commitment.fundId,
          investorEntityId: commitment.investorEntityId,
          investorClassId: commitment.investorClassId,
          allocationAmount: finalAllocationAmount.toString(),
          percentageOfCommitment: finalAllocationAmount.div(new Decimal(commitment.commitmentAmount)).toString(),
          percentageOfTotal: finalAllocationAmount.div(totalAmount).toString(),
          allocationDate: capitalActivity.eventDate,
          dueDate: capitalActivity.dueDate,
          status: 'pending',
          calculations: {
            unfundedCommitment: unfundedAmount.toString(),
            proRataPercentage: allocationPercentage.toString(),
            totalUnfunded: totalUnfunded.toString(),
            roundingMethod: 'cents_round_down_with_residual_to_largest_commitment',
          },
        });

        allocations.push(allocation);
        totalAllocated = totalAllocated.add(finalAllocationAmount);
      } catch (error) {
        errors.push({
          commitmentId: commitment.id,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    return { allocations, totalAllocated, errors };
  }

  /**
   * Generate custom allocations based on specified amounts
   */
  private async generateCustomAllocations(
    capitalActivity: CapitalActivity,
    commitments: Commitment[],
    customAllocations: Array<{ commitmentId: number; amount: string }>
  ): Promise<{
    allocations: CapitalAllocation[];
    totalAllocated: Decimal;
    errors: Array<{ commitmentId: number; error: string }>;
  }> {
    const allocations: CapitalAllocation[] = [];
    const errors: Array<{ commitmentId: number; error: string }> = [];
    let totalAllocated = new Decimal(0);

    const commitmentMap = new Map(commitments.map(c => [c.id, c]));
    const totalCustomAmount = customAllocations.reduce(
      (sum, custom) => sum.add(new Decimal(custom.amount)),
      new Decimal(0)
    );

    for (const customAllocation of customAllocations) {
      try {
        const commitment = commitmentMap.get(customAllocation.commitmentId);
        if (!commitment) {
          errors.push({
            commitmentId: customAllocation.commitmentId,
            error: 'Commitment not found or not eligible',
          });
          continue;
        }

        const allocationAmount = new Decimal(customAllocation.amount);
        const unfundedAmount = new Decimal(commitment.unfundedCommitment);

        if (allocationAmount.greaterThan(unfundedAmount)) {
          errors.push({
            commitmentId: customAllocation.commitmentId,
            error: 'Allocation amount exceeds unfunded commitment',
          });
          continue;
        }

        const allocation = await CapitalAllocation.create({
          capitalActivityId: capitalActivity.id,
          commitmentId: commitment.id,
          fundId: commitment.fundId,
          investorEntityId: commitment.investorEntityId,
          investorClassId: commitment.investorClassId,
          allocationAmount: allocationAmount.toString(),
          percentageOfCommitment: allocationAmount.div(new Decimal(commitment.commitmentAmount)).toString(),
          percentageOfTotal: allocationAmount.div(totalCustomAmount).toString(),
          allocationDate: capitalActivity.eventDate,
          dueDate: capitalActivity.dueDate,
          status: 'pending',
          calculations: {
            customAmount: allocationAmount.toString(),
            unfundedCommitment: unfundedAmount.toString(),
          },
        });

        allocations.push(allocation);
        totalAllocated = totalAllocated.add(allocationAmount);
      } catch (error) {
        errors.push({
          commitmentId: customAllocation.commitmentId,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    return { allocations, totalAllocated, errors };
  }

  /**
   * Generate class-based allocations with different allocation percentages per class
   */
  private async generateClassBasedAllocations(
    capitalActivity: CapitalActivity,
    commitments: Commitment[],
    totalAmount: Decimal
  ): Promise<{
    allocations: CapitalAllocation[];
    totalAllocated: Decimal;
    errors: Array<{ commitmentId: number; error: string }>;
  }> {
    const allocations: CapitalAllocation[] = [];
    const errors: Array<{ commitmentId: number; error: string }> = [];
    let totalAllocated = new Decimal(0);

    // Group commitments by class
    const commitmentsByClass = new Map<number, Commitment[]>();
    commitments.forEach(commitment => {
      const classId = commitment.investorClassId;
      if (!commitmentsByClass.has(classId)) {
        commitmentsByClass.set(classId, []);
      }
      commitmentsByClass.get(classId)!.push(commitment);
    });

    // For now, allocate equally across classes (can be enhanced with class-specific rules)
    const numberOfClasses = commitmentsByClass.size;
    const targetTotal = totalAmount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const baseAmountPerClass = targetTotal.div(numberOfClasses).toDecimalPlaces(2, Decimal.ROUND_DOWN);
    let classIndex = 0;

    for (const classCommitments of commitmentsByClass.values()) {
      classIndex++;
      // Last class absorbs the cent remainder so class amounts sum to the call total
      const amountPerClass = classIndex === numberOfClasses
        ? targetTotal.minus(baseAmountPerClass.mul(numberOfClasses - 1))
        : baseAmountPerClass;
      try {
        const proRataResult = await this.generateProRataAllocations(
          capitalActivity,
          classCommitments,
          amountPerClass
        );
        
        allocations.push(...proRataResult.allocations);
        totalAllocated = totalAllocated.add(proRataResult.totalAllocated);
        errors.push(...proRataResult.errors);
      } catch (error) {
        classCommitments.forEach(commitment => {
          errors.push({
            commitmentId: commitment.id,
            error: error instanceof Error ? error.message : 'Class allocation error',
          });
        });
      }
    }

    return { allocations, totalAllocated, errors };
  }

  /**
   * Approve a capital call and send notifications
   */
  async approveCapitalCall(capitalActivityId: number, approvedBy: number): Promise<void> {
    const capitalActivity = await CapitalActivity.findByPk(capitalActivityId, {
      include: [
        {
          model: CapitalAllocation,
          as: 'capitalAllocations',
        },
      ],
    });

    if (!capitalActivity) {
      throw new AppError('Capital activity not found', 404);
    }

    if (capitalActivity.status !== 'draft') {
      throw new AppError('Capital call must be in draft status to approve', 400);
    }

    // Update capital activity status
    await capitalActivity.update({
      status: 'approved',
      approvedBy,
      approvedAt: new Date(),
    });

    // Accrue the call in the GL: Dr Capital Call Receivable / Cr Partners Capital - Contributions.
    // Best effort: a GL failure is logged and never blocks the approval.
    if (new Decimal(capitalActivity.totalAmount || 0).gt(0)) {
      await this.generalLedgerService.safePostOperationalEvent({
        eventType: 'capital_call',
        fundId: capitalActivity.fundId,
        amount: capitalActivity.totalAmount,
        entryDate: capitalActivity.eventDate || new Date(),
        reference: capitalActivity.eventNumber,
        description: `Capital call ${capitalActivity.eventNumber} approved`,
        userId: approvedBy,
        sourceId: capitalActivity.id,
        breakdown: { phase: 'called' },
      });
    }

    // Update all allocations to notified status and send notifications
    const allocations = await CapitalAllocation.findAll({
      where: { capitalActivityId },
      include: [
        {
          model: InvestorEntity,
          as: 'investorEntity',
        },
      ],
    });

    // Approval stands on its own: a missing template or a failed send is logged, not fatal.
    const canNotify = await this.notificationService.hasActiveTemplate('capital_call');
    if (!canNotify) {
      logger.warn(`No active capital call notification template; approving capital call ${capitalActivityId} without sending notifications`);
    }

    for (const allocation of allocations) {
      await allocation.update({ status: 'notified' });

      if (!canNotify) continue;
      try {
        await this.notificationService.sendCapitalCallNotification(allocation, capitalActivity);
      } catch (error) {
        logger.warn(`Capital call ${capitalActivityId}: notification for allocation ${allocation.id} failed: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  /**
   * Record an LP payment against a capital call allocation and post the cash receipt to the GL
   * (Dr Cash / Cr Capital Call Receivable) for the newly received amount only.
   */
  async recordCapitalCallPayment(
    allocationId: number,
    paidAmount: string,
    paidDate: Date,
    notes?: string,
    userId?: number,
    transaction?: SequelizeTransaction
  ): Promise<CapitalCallPaymentResult> {
    const allocation = await CapitalAllocation.findByPk(allocationId, { transaction });
    if (!allocation) {
      throw new AppError('Capital allocation not found', 404);
    }
    const previouslyPaid = new Decimal(allocation.paidAmount || 0);

    await new AllocationService().updateCapitalAllocationPayment(allocationId, paidAmount, paidDate, notes, transaction);

    const result: CapitalCallPaymentResult = { received: '0.00', cashTransactionId: null, journalEntryId: null };
    const received = new Decimal(paidAmount || 0).minus(previouslyPaid);
    if (received.gt(0)) {
      result.received = received.toFixed(2);
      const capitalActivity = await CapitalActivity.findByPk(allocation.capitalActivityId, { transaction });
      if (capitalActivity) {
        // Investor ledger row for the cash actually received (this payment's increment).
        // The code carries the cumulative paid amount, so a retried call is not recorded twice.
        const cumulativePaid = new Decimal(paidAmount || 0).toFixed(2);
        const cashTransaction = await safeRecordCashTransaction({
          fundId: capitalActivity.fundId,
          commitmentId: allocation.commitmentId,
          capitalActivityId: capitalActivity.id,
          transactionType: 'capital_call',
          amount: received,
          transactionDate: paidDate,
          effectiveDate: paidDate,
          description: `Capital call ${capitalActivity.eventNumber} payment received`,
          transactionCode: `CC-${capitalActivity.id}-A${allocationId}-${cumulativePaid}`,
          batchId: capitalActivity.eventNumber,
          referenceNumber: capitalActivity.eventNumber,
          metadata: { allocationId, investorEntityId: allocation.investorEntityId, cumulativePaid, notes },
        }, transaction);
        result.cashTransactionId = cashTransaction?.id ?? null;

        const journalEntry = await this.generalLedgerService.safePostOperationalEvent({
          eventType: 'capital_call',
          fundId: capitalActivity.fundId,
          amount: received.toString(),
          entryDate: paidDate,
          reference: capitalActivity.eventNumber,
          description: `Capital call ${capitalActivity.eventNumber} payment received (allocation ${allocationId})`,
          userId,
          sourceId: allocationId,
          investorId: allocation.investorEntityId,
          breakdown: { phase: 'received' },
        }, transaction);
        result.journalEntryId = journalEntry?.id ?? null;
      }
    }
    return result;
  }

  /**
   * Get capital call summary with allocation details
   */
  async getCapitalCallSummary(capitalActivityId: number) {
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

    const allocations = await CapitalAllocation.findAll({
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

    const totalAllocated = allocations.reduce(
      (sum, allocation) => sum.add(new Decimal(allocation.allocationAmount)),
      new Decimal(0)
    );

    const statusSummary = allocations.reduce((summary, allocation) => {
      summary[allocation.status] = (summary[allocation.status] || 0) + 1;
      return summary;
    }, {} as Record<string, number>);

    return {
      capitalActivity,
      allocations,
      totalAllocated: totalAllocated.toString(),
      allocationCount: allocations.length,
      statusSummary,
    };
  }
}

export default CapitalCallService;