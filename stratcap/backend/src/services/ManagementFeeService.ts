import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import FeeCalculation from '../models/FeeCalculation';
import FeeBasis from '../models/FeeBasis';
import FeeOffset from '../models/FeeOffset';
import FeeWaiver from '../models/FeeWaiver';
import Fund from '../models/Fund';
import Commitment from '../models/Commitment';
import Investment from '../models/Investment';
import { toDecimalRate } from './PreferredReturnService';
import FeeOffsetService from './FeeOffsetService';
import { GeneralLedgerService } from './GeneralLedgerService';
import { AppError } from '../middleware/errorHandler';

interface ManagementFeeCalculationParams {
  fundId: number;
  periodStartDate: Date;
  periodEndDate: Date;
  basisType?: 'nav' | 'commitments' | 'invested_capital';
  customBasisAmount?: string;
  isAccrual?: boolean;
  /**
   * Post-investment-period step-down. Default (undefined): applies automatically when the
   * period starts after fund.investmentPeriodEnd and basisType is omitted or 'invested_capital'.
   * true forces it after the investment period even with another explicit basisType; false disables it.
   */
  useStepDown?: boolean;
}

interface StepDownResolution {
  applied: boolean;
  basisType: 'nav' | 'commitments' | 'invested_capital';
  feeRate: Decimal;
  reason?: string;
}

interface ManagementFeeResult {
  calculation: FeeCalculation;
  basisAmount: Decimal;
  grossFeeAmount: Decimal;
  netFeeAmount: Decimal;
  appliedOffsets: Decimal;
  appliedWaivers: Decimal;
}

class ManagementFeeService {
  private feeOffsetService = new FeeOffsetService();
  private generalLedgerService = new GeneralLedgerService();

  /**
   * Decide basis and rate for a period, applying the post-investment-period step-down:
   * after fund.investmentPeriodEnd the fee is charged on invested capital, at
   * fund.settings.postInvestmentFeeRate when configured.
   */
  resolveStepDown(fund: Fund, params: ManagementFeeCalculationParams): StepDownResolution {
    const requestedBasis = params.basisType ?? 'nav';
    const baseRate = toDecimalRate(fund.managementFeeRate);
    const investmentPeriodEnd = fund.investmentPeriodEnd ? new Date(fund.investmentPeriodEnd) : null;
    const afterInvestmentPeriod = Boolean(
      investmentPeriodEnd && !isNaN(investmentPeriodEnd.getTime())
      && new Date(params.periodStartDate).getTime() > investmentPeriodEnd.getTime()
    );
    // After the investment period the step-down applies unless explicitly disabled, when the
    // caller left the basis to us, asked for invested capital (the step-down basis), or forced it.
    const shouldStepDown = afterInvestmentPeriod
      && params.useStepDown !== false
      && (
        params.basisType === undefined
        || params.basisType === 'invested_capital'
        || params.useStepDown === true
      );

    if (!shouldStepDown) {
      return { applied: false, basisType: requestedBasis, feeRate: baseRate };
    }

    const settings = fund.settings || {};
    const configuredRate = settings.postInvestmentFeeRate
      ?? settings.managementFee?.postInvestmentFeeRate
      ?? settings.feeStructure?.postInvestmentFeeRate;
    const feeRate = configuredRate !== undefined && configuredRate !== null && configuredRate !== ''
      ? toDecimalRate(configuredRate)
      : baseRate;

    return {
      applied: true,
      basisType: 'invested_capital',
      feeRate,
      reason: `Period starts after investment period end (${investmentPeriodEnd!.toISOString().split('T')[0]})`,
    };
  }

  /**
   * Calculate management fee for a given period
   */
  async calculateManagementFee(params: ManagementFeeCalculationParams): Promise<ManagementFeeResult> {
    const {
      fundId,
      periodStartDate,
      periodEndDate,
      customBasisAmount,
      isAccrual = false
    } = params;

    // Get fund information
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError(`Fund with ID ${fundId} not found`, 404);
    }

    // Post-investment-period step-down may switch basis to invested capital and the rate
    const stepDown = this.resolveStepDown(fund, params);
    const basisType = stepDown.basisType;

    // Determine the basis amount
    const basisAmount = customBasisAmount 
      ? new Decimal(customBasisAmount)
      : await this.getBasisAmount(fundId, basisType, periodEndDate);

    // Calculate gross management fee (rate normalized: 2 or 0.02 both mean 2%)
    const feeRate = stepDown.feeRate;
    const periodDays = this.calculatePeriodDays(periodStartDate, periodEndDate);
    const annualizedRate = this.calculateAnnualizedRate(feeRate, periodDays);
    const grossFeeAmount = basisAmount.times(annualizedRate);

    // Create fee calculation record
    const calculation = await FeeCalculation.create({
      fundId,
      periodStartDate,
      periodEndDate,
      calculationDate: new Date(),
      feeType: 'management',
      basis: basisType,
      basisAmount: basisAmount.toString(),
      feeRate: feeRate.toString(),
      grossFeeAmount: grossFeeAmount.toString(),
      netFeeAmount: grossFeeAmount.toString(), // Will be updated after offsets/waivers
      isAccrual,
      description: `Management fee for ${periodStartDate.toISOString().split('T')[0]} to ${periodEndDate.toISOString().split('T')[0]}`,
      calculationMethod: 'time_weighted',
      metadata: {
        periodDays,
        annualizedRate: annualizedRate.toString(),
        basisType,
        requestedBasisType: params.basisType ?? null,
        stepDownApplied: stepDown.applied,
        ...(stepDown.applied ? { stepDownReason: stepDown.reason, baseFeeRate: toDecimalRate(fund.managementFeeRate).toString() } : {}),
      },
    });

    // Apply offsets (at their offsetPercentage), waivers and any offset carried forward from the
    // previous period; this also records the new carryforward on the calculation.
    const offsetResult = await this.feeOffsetService.applyOffsetsToCalculation(calculation.id);
    const netAmount = offsetResult.remainingFeeAmount;
    const totalOffsets = offsetResult.totalOffsets;
    const totalWaivers = offsetResult.totalWaivers ?? new Decimal(0);
    await calculation.reload();

    return {
      calculation,
      basisAmount,
      grossFeeAmount,
      netFeeAmount: netAmount,
      appliedOffsets: totalOffsets,
      appliedWaivers: totalWaivers,
    };
  }

  /**
   * Calculate management fee with time-weighted basis
   */
  async calculateTimeWeightedManagementFee(params: ManagementFeeCalculationParams): Promise<ManagementFeeResult> {
    const { fundId, periodStartDate, periodEndDate } = params;
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError(`Fund with ID ${fundId} not found`, 404);
    }
    // Weight the same basis the fee will be charged on (the step-down may switch it).
    const basisType = this.resolveStepDown(fund, params).basisType;

    // Get basis amounts at different points in the period
    const basisPoints = await this.getBasisPointsForPeriod(fundId, basisType, periodStartDate, periodEndDate);
    
    if (basisPoints.length === 0) {
      throw new Error('No basis data available for the specified period');
    }

    let timeWeightedBasis = new Decimal(0);
    const totalPeriodDays = this.calculatePeriodDays(periodStartDate, periodEndDate);

    // Calculate time-weighted average basis
    for (let i = 0; i < basisPoints.length; i++) {
      const currentPoint = basisPoints[i];
      const nextPoint = basisPoints[i + 1];
      
      const endDate = nextPoint ? nextPoint.asOfDate : periodEndDate;
      const days = this.calculatePeriodDays(currentPoint.asOfDate, endDate);
      const weight = new Decimal(days).dividedBy(totalPeriodDays);
      
      timeWeightedBasis = timeWeightedBasis.plus(
        currentPoint.adjustedBasisAmountDecimal.times(weight)
      );
    }

    return this.calculateManagementFee({
      ...params,
      customBasisAmount: timeWeightedBasis.toString(),
    });
  }

  /**
   * Create management fee true-up calculation
   */
  async createTrueUp(
    originalCalculationId: number,
    actualBasisAmount: string,
    reason: string
  ): Promise<FeeCalculation> {
    const originalCalculation = await FeeCalculation.findByPk(originalCalculationId);
    if (!originalCalculation) {
      throw new AppError('Original calculation not found', 404);
    }

    const originalBasis = originalCalculation.basisAmountDecimal;
    const actualBasis = new Decimal(actualBasisAmount);
    const feeRate = toDecimalRate(originalCalculation.feeRateDecimal);

    const basisDifference = actualBasis.minus(originalBasis);
    const periodDays = this.calculatePeriodDays(
      originalCalculation.periodStartDate,
      originalCalculation.periodEndDate
    );
    const annualizedRate = this.calculateAnnualizedRate(feeRate, periodDays);
    const trueUpAmount = basisDifference.times(annualizedRate);

    return await FeeCalculation.create({
      fundId: originalCalculation.fundId,
      periodStartDate: originalCalculation.periodStartDate,
      periodEndDate: originalCalculation.periodEndDate,
      calculationDate: new Date(),
      feeType: 'management',
      basis: originalCalculation.basis,
      basisAmount: basisDifference.toString(),
      feeRate: feeRate.toString(),
      grossFeeAmount: trueUpAmount.toString(),
      netFeeAmount: trueUpAmount.toString(),
      isAccrual: originalCalculation.isAccrual,
      description: `Management fee true-up: ${reason}`,
      calculationMethod: 'true_up',
      metadata: {
        originalCalculationId,
        originalBasis: originalBasis.toString(),
        actualBasis: actualBasis.toString(),
        reason,
      },
    });
  }

  /**
   * Get basis amount for fee calculation
   */
  private async getBasisAmount(
    fundId: number,
    basisType: 'nav' | 'commitments' | 'invested_capital',
    asOfDate: Date
  ): Promise<Decimal> {
    let basisAmount: Decimal;

    if (basisType === 'commitments') {
      // Calculate total active commitments made on or before the period end date
      const commitments = await Commitment.findAll({
        where: {
          fundId,
          status: 'active',
          commitmentDate: { [Op.lte]: asOfDate },
        },
      });

      basisAmount = commitments.reduce(
        (sum, commitment) => sum.plus(new Decimal(commitment.commitmentAmount)),
        new Decimal(0)
      );
    } else {
      // Get from fee basis table
      const feeBasis = await FeeBasis.getLatestBasis(fundId, basisType, asOfDate);

      if (feeBasis) {
        basisAmount = feeBasis.adjustedBasisAmountDecimal;
      } else if (basisType === 'invested_capital') {
        basisAmount = await this.getInvestedCapital(fundId, asOfDate);
      } else {
        throw new AppError(`No ${basisType} basis data found for fund ${fundId} as of ${asOfDate}`, 400);
      }
    }

    return basisAmount;
  }

  /**
   * Invested capital when no FeeBasis row exists: cost of portfolio investments still held
   * (not fully exited or written off), falling back to net contributed capital.
   */
  private async getInvestedCapital(fundId: number, asOfDate: Date): Promise<Decimal> {
    const investments = await Investment.findAll({
      where: {
        fundId,
        investmentDate: { [Op.lte]: asOfDate },
        status: { [Op.in]: ['active', 'partially_exited'] },
      },
      attributes: ['initialCost'],
    });
    if (investments.length > 0) {
      return investments.reduce((sum, inv) => sum.plus(new Decimal(inv.initialCost || 0)), new Decimal(0));
    }

    const commitments = await Commitment.findAll({
      where: { fundId, status: 'active' },
      attributes: ['capitalCalled', 'capitalReturned'],
    });
    const netContributed = commitments.reduce(
      (sum, c) => sum.plus(new Decimal(c.capitalCalled || 0)).minus(new Decimal(c.capitalReturned || 0)),
      new Decimal(0)
    );
    return Decimal.max(0, netContributed);
  }

  /**
   * Get basis points for time-weighted calculation
   */
  private async getBasisPointsForPeriod(
    fundId: number,
    basisType: 'nav' | 'commitments' | 'invested_capital',
    startDate: Date,
    endDate: Date
  ): Promise<FeeBasis[]> {
    return await FeeBasis.findAll({
      where: {
        fundId,
        basisType,
        asOfDate: {
          [Op.between]: [startDate, endDate],
        },
      },
      order: [['as_of_date', 'ASC']],
    });
  }

  /**
   * Calculate number of days in period
   */
  private calculatePeriodDays(startDate: Date, endDate: Date): number {
    const timeDiff = endDate.getTime() - startDate.getTime();
    return Math.ceil(timeDiff / (1000 * 3600 * 24));
  }

  /**
   * Calculate annualized rate for period
   */
  private calculateAnnualizedRate(annualRate: Decimal, periodDays: number): Decimal {
    return toDecimalRate(annualRate).times(periodDays).dividedBy(365);
  }

  /**
   * Get management fee calculations for a fund
   */
  async getFeeCalculations(
    fundId: number,
    startDate?: Date,
    endDate?: Date
  ): Promise<FeeCalculation[]> {
    const whereClause: any = {
      fundId,
      feeType: 'management',
    };

    if (startDate || endDate) {
      whereClause.periodStartDate = {};
      if (startDate) whereClause.periodStartDate[Op.gte] = startDate;
      if (endDate) whereClause.periodStartDate[Op.lte] = endDate;
    }

    return await FeeCalculation.findAll({
      where: whereClause,
      include: [
        { model: FeeOffset, as: 'offsets' },
        { model: FeeWaiver, as: 'waivers' },
      ],
      order: [['period_start_date', 'DESC']],
    });
  }

  /**
   * Post management fee calculation
   */
  async postFeeCalculation(calculationId: number, userId?: number): Promise<FeeCalculation> {
    const calculation = await FeeCalculation.findByPk(calculationId);
    if (!calculation) {
      throw new AppError('Fee calculation not found', 404);
    }

    if (calculation.status !== 'calculated') {
      throw new AppError('Fee calculation has already been posted', 400);
    }

    await calculation.update({ status: 'posted' });

    // Accrue the fee in the GL: Dr Management Fee Expense / Cr Management Fee Payable. Best effort.
    const netFee = new Decimal(calculation.netFeeAmount || 0);
    if (netFee.gt(0)) {
      const entry = await this.generalLedgerService.safePostOperationalEvent({
        eventType: 'management_fee',
        fundId: calculation.fundId,
        amount: netFee.toString(),
        entryDate: calculation.periodEndDate || new Date(),
        reference: `FEE-${calculation.id}`,
        description: calculation.description || `Management fee calculation ${calculation.id}`,
        userId,
        sourceId: calculation.id,
        breakdown: {
          grossFeeAmount: calculation.grossFeeAmount,
          totalOffsets: calculation.metadata?.totalOffsets ?? '0',
          totalWaivers: calculation.metadata?.totalWaivers ?? '0',
        },
      });
      if (entry) {
        await calculation.update({
          metadata: { ...(calculation.metadata || {}), journalEntryId: entry.id },
        });
      }
    }

    return calculation;
  }

  /**
   * Reverse management fee calculation
   */
  async reverseFeeCalculation(
    calculationId: number,
    reason: string
  ): Promise<FeeCalculation> {
    const calculation = await FeeCalculation.findByPk(calculationId);
    if (!calculation) {
      throw new AppError('Fee calculation not found', 404);
    }

    await calculation.update({
      status: 'reversed',
      metadata: {
        ...calculation.metadata,
        reversalReason: reason,
        reversedAt: new Date().toISOString(),
      },
    });

    return calculation;
  }
}

export default ManagementFeeService;