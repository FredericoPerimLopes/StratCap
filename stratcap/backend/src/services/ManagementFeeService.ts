import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import FeeCalculation from '../models/FeeCalculation';
import FeeBasis from '../models/FeeBasis';
import FeeOffset from '../models/FeeOffset';
import FeeWaiver from '../models/FeeWaiver';
import Fund from '../models/Fund';
import Commitment from '../models/Commitment';
import InvestorEntity from '../models/InvestorEntity';

interface ManagementFeeCalculationParams {
  fundId: number;
  periodStartDate: Date;
  periodEndDate: Date;
  basisType?: 'nav' | 'commitments' | 'invested_capital';
  customBasisAmount?: string;
  isAccrual?: boolean;
}

interface BasisSources {
  kind: 'commitments' | 'fee_basis' | 'custom';
  items: Array<{
    label: string;
    amount: string;
    date?: string;
    reference?: string;
  }>;
}

interface BasisResult {
  amount: Decimal;
  sources: BasisSources;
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
  /**
   * Calculate management fee for a given period
   */
  async calculateManagementFee(params: ManagementFeeCalculationParams): Promise<ManagementFeeResult> {
    const {
      fundId,
      periodStartDate,
      periodEndDate,
      basisType = 'nav',
      customBasisAmount,
      isAccrual = false
    } = params;

    // Get fund information
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new Error(`Fund with ID ${fundId} not found`);
    }

    // Determine the basis amount, with the sources it was built from
    const basis = customBasisAmount
      ? {
          amount: new Decimal(customBasisAmount),
          sources: {
            kind: 'custom' as const,
            items: [{ label: 'Custom basis amount', amount: new Decimal(customBasisAmount).toString() }],
          },
        }
      : await this.getBasisAmount(fundId, basisType, periodEndDate);
    const basisAmount = basis.amount;

    // Calculate gross management fee
    const feeRate = new Decimal(fund.managementFeeRate);
    const periodDays = this.calculatePeriodDays(periodStartDate, periodEndDate);
    const annualizedRate = this.calculateAnnualizedRate(feeRate, periodDays);
    const grossFeeAmount = basisAmount.times(annualizedRate);

    // Create fee calculation record. The trail is completed after offsets
    // and waivers are applied, then stored with the record.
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
      },
    });

    // Apply offsets and waivers
    const { netAmount, totalOffsets, totalWaivers, offsetItems, waiverItems } = await this.applyOffsetsAndWaivers(
      calculation.id,
      grossFeeAmount
    );

    // The working: every number this fee rests on, with its formula and sources.
    const trail = {
      headline: 'net fee = (basis × annualized rate) − approved offsets − approved waivers',
      inputs: {
        fund: { id: fundId, name: fund.name, managementFeeRate: fund.managementFeeRate },
        feeType: 'management',
        period: {
          startDate: periodStartDate.toISOString().split('T')[0],
          endDate: periodEndDate.toISOString().split('T')[0],
          dayCount: 'actual/365, inclusive of both period dates',
        },
      },
      steps: [
        {
          label: 'Basis',
          formula: basis.sources.kind === 'commitments'
            ? 'sum of commitments dated on or before the period end'
            : basis.sources.kind === 'custom'
            ? 'custom basis amount provided at calculation time'
            : `latest ${basisType} basis snapshot on or before the period end`,
          result: basisAmount.toString(),
          sources: basis.sources.items,
        },
        {
          label: 'Period days',
          formula: 'period end − period start + 1 (both dates inclusive)',
          result: periodDays,
        },
        {
          label: 'Annualized rate',
          formula: `${feeRate.toString()} × ${periodDays} / 365`,
          result: annualizedRate.toString(),
        },
        {
          label: 'Gross fee',
          formula: `${basisAmount.toString()} × ${annualizedRate.toString()}`,
          result: grossFeeAmount.toString(),
        },
        {
          label: 'Approved offsets',
          formula: 'sum of approved fee offsets against this calculation',
          result: totalOffsets.toString(),
          sources: offsetItems,
        },
        {
          label: 'Approved waivers',
          formula: 'sum of approved active fee waivers against this calculation',
          result: totalWaivers.toString(),
          sources: waiverItems,
        },
        {
          label: 'Net fee',
          formula: 'gross fee − offsets − waivers (not below zero)',
          result: netAmount.toString(),
        },
      ],
    };

    // Update net fee amount and store the trail
    await calculation.update({
      netFeeAmount: netAmount.toString(),
      metadata: {
        ...(calculation.metadata || {}),
        trail,
      },
    });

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
    const { fundId, periodStartDate, periodEndDate, basisType = 'nav' } = params;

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
      throw new Error('Original calculation not found');
    }

    const originalBasis = originalCalculation.basisAmountDecimal;
    const actualBasis = new Decimal(actualBasisAmount);
    const feeRate = originalCalculation.feeRateDecimal;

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
   * Get basis amount for fee calculation, with the sources it was built from
   */
  private async getBasisAmount(
    fundId: number,
    basisType: 'nav' | 'commitments' | 'invested_capital',
    asOfDate: Date
  ): Promise<BasisResult> {
    if (basisType === 'commitments') {
      // Total commitments as of date: those dated on or before the date,
      // regardless of when the row was entered into the system.
      const commitments = await Commitment.findAll({
        where: {
          fundId,
          commitmentDate: { [Op.lte]: asOfDate },
        },
        include: [{ model: InvestorEntity, as: 'investorEntity' }],
      });

      const basisAmount = commitments.reduce(
        (sum, commitment) => sum.plus(new Decimal(commitment.commitmentAmount)),
        new Decimal(0)
      );

      return {
        amount: basisAmount,
        sources: {
          kind: 'commitments',
          items: commitments.map((commitment) => ({
            label: `Commitment ${commitment.id} — ${(commitment as any).investorEntity?.legalName || (commitment as any).investorEntity?.name || 'unknown investor'}`,
            amount: commitment.commitmentAmount,
            date: commitment.commitmentDate.toISOString().split('T')[0],
          })),
        },
      };
    }

    // Get from fee basis table
    const feeBasis = await FeeBasis.getLatestBasis(fundId, basisType, asOfDate);

    if (!feeBasis) {
      throw new Error(`No ${basisType} basis data found for fund ${fundId} as of ${asOfDate}`);
    }

    return {
      amount: feeBasis.adjustedBasisAmountDecimal,
      sources: {
        kind: 'fee_basis',
        items: [
          {
            label: `${basisType} basis snapshot ${feeBasis.id}`,
            amount: feeBasis.adjustedBasisAmountDecimal.toString(),
            date: (feeBasis.asOfDate instanceof Date ? feeBasis.asOfDate : new Date(feeBasis.asOfDate)).toISOString().split('T')[0],
          },
        ],
      },
    };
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
   * Apply fee offsets and waivers
   */
  private async applyOffsetsAndWaivers(
    calculationId: number,
    grossAmount: Decimal
  ): Promise<{
    netAmount: Decimal;
    totalOffsets: Decimal;
    totalWaivers: Decimal;
    offsetItems: Array<{ label: string; amount: string }>;
    waiverItems: Array<{ label: string; amount: string }>;
  }> {
    const offsets = await FeeOffset.findAll({
      where: {
        feeCalculationId: calculationId,
        isApproved: true,
      },
    });

    const waivers = await FeeWaiver.findAll({
      where: {
        feeCalculationId: calculationId,
        isApproved: true,
        isActive: true,
      },
    });

    const totalOffsets = offsets.reduce(
      (sum, offset) => sum.plus(offset.offsetAmountDecimal),
      new Decimal(0)
    );

    const totalWaivers = waivers.reduce(
      (sum, waiver) => sum.plus(waiver.calculateWaiverAmount(grossAmount.toString())),
      new Decimal(0)
    );

    const netAmount = grossAmount.minus(totalOffsets).minus(totalWaivers);

    return {
      netAmount: netAmount.isPositive() ? netAmount : new Decimal(0),
      totalOffsets,
      totalWaivers,
      offsetItems: offsets.map((offset) => ({
        label: `Offset ${offset.id} — ${offset.description || 'fee offset'}`,
        amount: offset.offsetAmountDecimal.toString(),
      })),
      waiverItems: waivers.map((waiver) => ({
        label: `Waiver ${waiver.id} — ${waiver.waiverType || 'fee waiver'}`,
        amount: waiver.calculateWaiverAmount(grossAmount.toString()).toString(),
      })),
    };
  }

  /**
   * Calculate number of days in period, inclusive of both the start and end
   * dates: July 1 to September 30 is 92 days, a full year is 365.
   */
  private calculatePeriodDays(startDate: Date, endDate: Date): number {
    const timeDiff = endDate.getTime() - startDate.getTime();
    return Math.ceil(timeDiff / (1000 * 3600 * 24)) + 1;
  }

  /**
   * Calculate annualized rate for period
   */
  private calculateAnnualizedRate(annualRate: Decimal, periodDays: number): Decimal {
    return annualRate.times(periodDays).dividedBy(365);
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
  async postFeeCalculation(calculationId: number): Promise<FeeCalculation> {
    const calculation = await FeeCalculation.findByPk(calculationId);
    if (!calculation) {
      throw new Error('Fee calculation not found');
    }

    if (calculation.status !== 'calculated') {
      throw new Error('Fee calculation has already been posted');
    }

    await calculation.update({ status: 'posted' });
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
      throw new Error('Fee calculation not found');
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