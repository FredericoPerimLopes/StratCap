import { Decimal } from 'decimal.js';
import { Op, Transaction as DbTransaction } from 'sequelize';
import FeeCalculation from '../models/FeeCalculation';
import FeeBasis from '../models/FeeBasis';
import FeeOffset from '../models/FeeOffset';
import FeeWaiver from '../models/FeeWaiver';
import Fund from '../models/Fund';
import Commitment from '../models/Commitment';
import InvestorEntity from '../models/InvestorEntity';
import { AppError } from '../middleware/errorHandler';
import sequelize from '../db/database';
import { feePosted, feeReversed } from './ledgerPosting';
import portfolio from './PortfolioService';
import { feeSegments, hasStepDown } from './feeTerms';
import { managementFeeTrail, PricedSegment, TrailSource } from './managementFeeTrail';
import { computeSegmentInvestorFees, rebuildFeeCharges } from './feeInvestorShares';
import { assertFeeReversible } from './FeeBillingService';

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

    if (periodEndDate < periodStartDate) {
      throw new AppError('The period must end on or after its start', 400);
    }

    return sequelize.transaction(async (transaction) => {
      // Lock the fund row so two concurrent calculations for overlapping periods take turns.
      const fund = await Fund.findByPk(fundId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!fund) {
        throw new AppError(`Fund with ID ${fundId} not found`, 404);
      }

      // A period is charged once: a fee that overlaps it must be reversed before it is recalculated.
      const overlapping = await FeeCalculation.findOne({
        where: {
          fundId,
          feeType: 'management',
          status: { [Op.ne]: 'reversed' },
          periodStartDate: { [Op.lte]: periodEndDate },
          periodEndDate: { [Op.gte]: periodStartDate },
        },
        transaction,
      });
      if (overlapping) {
        const day = (date: Date) => new Date(date).toISOString().split('T')[0];
        throw new AppError(
          `Management fee ${overlapping.id} already covers ${day(overlapping.periodStartDate)} to ${day(overlapping.periodEndDate)}. Reverse it before calculating this period again.`,
          409,
        );
      }

      // Price each part of the period: one part, or two when the period straddles the end of the investment period.
      const day = (date: Date) => new Date(date).toISOString().split('T')[0];
      const parts = feeSegments(fund, periodStartDate, periodEndDate, basisType);
      const segments: PricedSegment[] = [];
      let anyOverrides = false;
      let standardGrossFeeAmount = new Decimal(0);
      const overrideSources: TrailSource[] = [];
      for (const [index, part] of parts.entries()) {
        const basis = customBasisAmount
          ? {
              amount: new Decimal(customBasisAmount),
              sources: {
                kind: 'custom' as const,
                items: [{ label: 'Custom basis amount', amount: new Decimal(customBasisAmount).toString() }],
              },
            }
          : await this.getBasisAmount(fundId, part.basisType, index === parts.length - 1 ? periodEndDate : new Date(`${part.endDate}T00:00:00.000Z`));
        const perInvestor = await computeSegmentInvestorFees(fund, part, basis.amount, transaction);
        if (perInvestor.hasOverrides) {
          anyOverrides = true;
          for (const item of perInvestor.items) {
            if (!item.effective.differsFromFund) continue;
            const investorName = item.commitment.investorEntity?.name || `Investor ${item.commitment.investorEntityId}`;
            const effPct = item.effective.effectiveRate.times(100).toDecimalPlaces(4).toString();
            const reasons = item.effective.adjustments.map((a) => a.label).join('; ');
            overrideSources.push({
              label: `${investorName} (${part.startDate} to ${part.endDate}, effective ${effPct}%${reasons ? `: ${reasons}` : ''})`,
              amount: item.actualFee.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
            });
          }
        }
        standardGrossFeeAmount = standardGrossFeeAmount.plus(perInvestor.standardTotal);
        segments.push({
          ...part,
          basisAmount: basis.amount,
          fee: perInvestor.actualTotal,
          sourceKind: basis.sources.kind,
          sources: basis.sources.items,
        });
      }
      const lead = segments[0];
      const steppedDown = segments.length > 1 || lead.phase === 'post_investment_period';
      const basisAmount = lead.basisAmount;
      const feeRate = new Decimal(lead.rate);
      const periodDays = this.calculatePeriodDays(periodStartDate, periodEndDate);
      const grossFeeAmount = segments.reduce((sum, segment) => sum.plus(segment.fee), new Decimal(0));

      // Create fee calculation record. The trail is completed after offsets
      // and waivers are applied, then stored with the record.
      const calculation = await FeeCalculation.create({
        fundId,
        periodStartDate,
        periodEndDate,
        calculationDate: new Date(),
        feeType: 'management',
        basis: lead.basisType,
        basisAmount: basisAmount.toString(),
        feeRate: feeRate.toString(),
        grossFeeAmount: grossFeeAmount.toString(),
        netFeeAmount: grossFeeAmount.toString(), // Will be updated after offsets/waivers
        isAccrual,
        description: `Management fee for ${day(periodStartDate)} to ${day(periodEndDate)}` +
          (segments.length > 1 ? ` (steps down after ${lead.endDate})` : ''),
        calculationMethod: 'time_weighted',
        metadata: {
          periodDays,
          annualizedRate: segments.length > 1 ? undefined : this.calculateAnnualizedRate(feeRate, periodDays).toString(),
          basisType: lead.basisType,
          steppedDown,
          ...(anyOverrides
            ? {
                hasOverrides: true,
                standardGrossFeeAmount: standardGrossFeeAmount.toString(),
              }
            : {}),
          segments: segments.map((segment) => ({
            phase: segment.phase,
            startDate: segment.startDate,
            endDate: segment.endDate,
            days: segment.days,
            basisType: segment.basisType,
            rate: new Decimal(segment.rate).toString(),
            basisAmount: segment.basisAmount.toString(),
            fee: segment.fee.toString(),
          })),
        },
      }, { transaction });

      // Apply offsets and waivers
      const { netAmount, totalOffsets, totalWaivers, offsetItems, waiverItems } = await this.applyOffsetsAndWaivers(
        calculation.id,
        grossFeeAmount,
        transaction,
      );

      const trail = managementFeeTrail({
        fund: {
          id: fundId,
          name: fund.name,
          managementFeeRate: fund.managementFeeRate,
          ...(hasStepDown(fund)
            ? { investmentPeriodEnd: day(fund.investmentPeriodEnd as Date), postPeriodFeeRate: fund.postPeriodFeeRate, postPeriodFeeBasis: fund.postPeriodFeeBasis }
            : {}),
        },
        periodStart: day(periodStartDate),
        periodEnd: day(periodEndDate),
        segments,
        gross: grossFeeAmount,
        offsets: { total: totalOffsets, items: offsetItems },
        waivers: { total: totalWaivers, items: waiverItems },
        net: netAmount,
      });
      if (anyOverrides) {
        // Insert class/side-letter adjustment detail right before offsets/waivers in the trail.
        const insertAt = Math.max(0, trail.steps.length - 3);
        trail.steps.splice(insertAt, 0, {
          label: 'Class & side-letter rate adjustments',
          formula: `per-commitment effective rates (side letter > investor class > fund; post-period uses side-letter post-period rate, else fund post-period rate, else in-period override; discount/waiver applied on top). Standard gross: ${standardGrossFeeAmount.toFixed(2)}`,
          result: grossFeeAmount.minus(standardGrossFeeAmount).toFixed(2),
          sources: overrideSources,
        });
      }

      // Update net fee amount and store the trail
      await calculation.update({
        netFeeAmount: netAmount.toString(),
        metadata: {
          ...(calculation.metadata || {}),
          trail,
        },
      }, { transaction });
      await rebuildFeeCharges(calculation, transaction);

      return {
        calculation,
        basisAmount,
        grossFeeAmount,
        netFeeAmount: netAmount,
        appliedOffsets: totalOffsets,
        appliedWaivers: totalWaivers,
      };
    });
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
      // Total commitments as of date: those dated on or before the date, regardless of when the
      // row was entered. Pending and terminated commitments are not charged; a suspended one
      // is still a legal commitment and is.
      const commitments = await Commitment.findAll({
        where: {
          fundId,
          commitmentDate: { [Op.lte]: asOfDate },
          status: { [Op.in]: ['active', 'suspended'] },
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

    // With no entered NAV snapshot, NAV falls back to the recorded portfolio value on the date.
    if (!feeBasis && basisType === 'nav') {
      const day = asOfDate.toISOString().split('T')[0];
      const held = await portfolio.portfolioAsOf(fundId, day);
      if (!held.investments.length) {
        throw new AppError(`No NAV snapshot and no recorded investments for fund ${fundId} as of ${day}`, 400);
      }
      return {
        amount: new Decimal(held.unrealized),
        sources: {
          kind: 'fee_basis',
          items: held.investments
            .filter((row) => new Decimal(row.unrealized).gt(0))
            .map((row) => ({ label: `Investment ${row.code} — ${row.name}, value held (portfolio only, no cash)`, amount: row.unrealized, date: day })),
        },
      };
    }

    // With no entered snapshot, invested capital is the cost of the investments still held on the date.
    if (!feeBasis && basisType === 'invested_capital') {
      const day = asOfDate.toISOString().split('T')[0];
      const held = await portfolio.portfolioAsOf(fundId, day);
      if (!held.investments.length) {
        throw new AppError(`No invested capital snapshot and no recorded investments for fund ${fundId} as of ${day}`, 400);
      }
      const stillHeld = held.investments.filter((row) => row.status === 'active' || row.status === 'partially_exited');
      return {
        amount: stillHeld.reduce((sum, row) => sum.plus(row.cost), new Decimal(0)),
        sources: {
          kind: 'fee_basis',
          items: stillHeld.map((row) => ({ label: `Investment ${row.code} — ${row.name}, cost still held`, amount: row.cost, date: day })),
        },
      };
    }

    if (!feeBasis) {
      throw new AppError(`No ${basisType} basis data found for fund ${fundId} as of ${asOfDate.toISOString().split('T')[0]}`, 400);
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
    grossAmount: Decimal,
    transaction?: DbTransaction,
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
      transaction,
    });

    const waivers = await FeeWaiver.findAll({
      where: {
        feeCalculationId: calculationId,
        isApproved: true,
        isActive: true,
      },
      transaction,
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
    // The investor shares, the posting and the status change together, or not at all.
    return sequelize.transaction(async (transaction) => {
      const calculation = await FeeCalculation.findByPk(calculationId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!calculation) {
        throw new AppError('Fee calculation not found', 404);
      }

      if (calculation.status !== 'calculated') {
        throw new AppError(`Fee calculation ${calculationId} is ${calculation.status}; only a calculated fee can be posted`, 409);
      }

      await rebuildFeeCharges(calculation, transaction);
      await feePosted(calculation, transaction);
      return calculation.update({ status: 'posted' }, { transaction });
    });
  }

  /**
   * Reverse management fee calculation
   */
  async reverseFeeCalculation(
    calculationId: number,
    reason: string
  ): Promise<FeeCalculation> {
    // The mirror entries and the status change together, or not at all.
    return sequelize.transaction(async (transaction) => {
      const calculation = await FeeCalculation.findByPk(calculationId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!calculation) {
        throw new AppError('Fee calculation not found', 404);
      }
      if (calculation.status === 'reversed') {
        throw new AppError(`Fee calculation ${calculationId} is already reversed`, 409);
      }
      assertFeeReversible(calculation);

      await feeReversed(calculation, transaction);
      return calculation.update({
        status: 'reversed',
        metadata: {
          ...calculation.metadata,
          reversalReason: reason,
          reversedAt: new Date().toISOString(),
        },
      }, { transaction });
    });
  }
}

export default ManagementFeeService;