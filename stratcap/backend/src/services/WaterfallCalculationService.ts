import { Decimal } from 'decimal.js';
import { Op, Transaction } from 'sequelize';
import sequelize from '../db/database';
import WaterfallCalculation from '../models/WaterfallCalculation';
import WaterfallTier from '../models/WaterfallTier';
import DistributionEvent from '../models/DistributionEvent';
import TierAudit from '../models/TierAudit';
import Fund from '../models/Fund';
import Commitment from '../models/Commitment';
import PreferredReturnService, { toDecimalRate } from './PreferredReturnService';
import TierAuditService from './TierAuditService';
import DistributionAllocationService from './DistributionAllocationService';

export { toDecimalRate };

type TierType = 'preferred_return' | 'catch_up' | 'carried_interest' | 'promote' | 'distribution';

const VALID_TIER_TYPES: TierType[] = ['preferred_return', 'catch_up', 'carried_interest', 'promote', 'distribution'];

interface TierConfig {
  level: number;
  name: string;
  type: TierType;
  /** Percentage of the tier that goes to LPs (0-100) */
  lpAllocation: Decimal;
  /** Percentage of the tier that goes to the GP (0-100) */
  gpAllocation: Decimal;
  threshold?: Decimal;
  target?: Decimal;
}

/** Running totals for one waterfall run, shared across tiers */
interface TierRunState {
  returnOfCapitalPaid: Decimal;
  preferredPaid: Decimal;
  catchUpGpPaid: Decimal;
}

interface WaterfallConfig {
  tiers: TierConfig[];
  preferredReturnRate: Decimal;
  carriedInterestRate: Decimal;
  catchUpPercentage: Decimal;
  distributionFrequency: 'annual' | 'quarterly' | 'as_needed';
}

interface CalculationInputs {
  fundId: number;
  distributionAmount: Decimal;
  distributionDate: Date;
  calculationType: 'distribution' | 'hypothetical' | 'irr_analysis';
  capitalActivityId?: number;
  userId: number;
  customTiers?: Array<any>;
  previousDistributions?: Decimal;
  totalContributions?: Decimal;
  /** Caller-owned transaction; when absent the run opens and commits its own. */
  transaction?: Transaction;
}

interface CalculationResult {
  calculation: WaterfallCalculation;
  tiers: WaterfallTier[];
  distributions: DistributionEvent[];
  auditTrail: TierAudit[];
  summary: {
    totalDistributed: Decimal;
    returnOfCapital: Decimal;
    capitalGains: Decimal;
    preferredReturnPaid: Decimal;
    carriedInterestAmount: Decimal;
    lpTotalDistribution: Decimal;
    gpTotalDistribution: Decimal;
    effectiveIRR?: Decimal;
    multiple?: Decimal;
  };
}

class WaterfallCalculationService {
  private preferredReturnService: PreferredReturnService;
  private tierAuditService: TierAuditService;
  private distributionAllocationService: DistributionAllocationService;

  constructor() {
    this.preferredReturnService = new PreferredReturnService();
    this.tierAuditService = new TierAuditService();
    this.distributionAllocationService = new DistributionAllocationService();
  }

  /**
   * Main method to calculate waterfall distribution
   */
  async calculateWaterfall(inputs: CalculationInputs): Promise<CalculationResult> {
    try {
      // 1. Load fund and waterfall configuration
      const fund = await Fund.findByPk(inputs.fundId);
      if (!fund) {
        throw new Error(`Fund with ID ${inputs.fundId} not found`);
      }

      // 2. Get waterfall configuration
      const waterfallConfig = await this.getWaterfallConfig(fund, inputs.customTiers);

      // 3. Get fund historical data
      const fundData = await this.getFundHistoricalData(inputs.fundId, inputs.distributionDate);

      // 4-9. Persist every row in one transaction so a failure leaves no partial calculation behind
      const persist = async (transaction: Transaction): Promise<CalculationResult> => {
        const calculation = await this.createCalculationRecord(inputs, fundData, transaction);

        const tierResults = await this.executeTierCalculations(
          calculation,
          waterfallConfig,
          inputs.distributionAmount,
          fundData,
          transaction
        );

        const distributions = await this.distributionAllocationService.allocateToInvestors(
          calculation,
          tierResults,
          fundData.commitments,
          transaction
        );

        const auditTrail = await this.tierAuditService.generateAuditTrail(calculation, tierResults, transaction);

        const summary = this.calculateSummaryMetrics(tierResults, distributions, fundData);

        await this.updateCalculationResults(calculation, summary, tierResults, transaction);

        return {
          calculation,
          tiers: tierResults,
          distributions,
          auditTrail,
          summary,
        };
      };

      return inputs.transaction
        ? await persist(inputs.transaction)
        : await sequelize.transaction(persist);
    } catch (error) {
      console.error('Waterfall calculation error:', error);
      throw new Error(`Waterfall calculation failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Execute calculations for each waterfall tier
   */
  private async executeTierCalculations(
    calculation: WaterfallCalculation,
    config: WaterfallConfig,
    distributionAmount: Decimal,
    fundData: any,
    transaction: Transaction
  ): Promise<WaterfallTier[]> {
    const tiers: WaterfallTier[] = [];
    let remainingAmount = distributionAmount;
    let cumulativeDistributed = new Decimal(0);
    const state: TierRunState = {
      returnOfCapitalPaid: new Decimal(0),
      preferredPaid: new Decimal(0),
      catchUpGpPaid: new Decimal(0),
    };

    // Sort tiers by priority/level
    const sortedTiers = [...config.tiers].sort((a, b) => a.level - b.level);

    for (const tierConfig of sortedTiers) {
      const tier = await this.calculateTier(
        calculation,
        tierConfig,
        remainingAmount,
        cumulativeDistributed,
        fundData,
        config,
        state,
        transaction
      );

      tiers.push(tier);
      remainingAmount = remainingAmount.minus(tier.distributedAmountDecimal);
      cumulativeDistributed = cumulativeDistributed.plus(tier.distributedAmountDecimal);

      // If no more amount to distribute, break
      if (remainingAmount.lte(0)) {
        break;
      }
    }

    return tiers;
  }

  /**
   * Calculate individual tier distribution
   */
  private async calculateTier(
    calculation: WaterfallCalculation,
    tierConfig: TierConfig,
    availableAmount: Decimal,
    cumulativeDistributed: Decimal,
    fundData: any,
    config: WaterfallConfig,
    state: TierRunState,
    transaction: Transaction
  ): Promise<WaterfallTier> {
    let distributedAmount = new Decimal(0);
    let calculations: Record<string, any> = {};
    const carryDecimal = toDecimalRate(config.carriedInterestRate);

    switch (tierConfig.type) {
      case 'distribution': {
        // Return of capital: LPs get contributed capital back, capped at what is still unreturned
        const unreturnedCapital = Decimal.max(
          0,
          new Decimal(fundData.totalContributions).minus(fundData.cumulativeCapitalReturned).minus(state.returnOfCapitalPaid)
        );
        const cap = tierConfig.threshold ? Decimal.min(tierConfig.threshold, unreturnedCapital) : unreturnedCapital;
        distributedAmount = Decimal.max(0, Decimal.min(availableAmount, cap));
        state.returnOfCapitalPaid = state.returnOfCapitalPaid.plus(distributedAmount);
        calculations = {
          type: 'return_of_capital',
          totalContributions: new Decimal(fundData.totalContributions).toString(),
          cumulativeCapitalReturned: new Decimal(fundData.cumulativeCapitalReturned).toString(),
          unreturnedCapital: unreturnedCapital.toString(),
          cap: cap.toString(),
          distributedAmount: distributedAmount.toString(),
          lpAmount: distributedAmount.mul(tierConfig.lpAllocation).div(100).toString(),
          gpAmount: distributedAmount.mul(tierConfig.gpAllocation).div(100).toString(),
          formula: 'min(available, max(0, totalContributions - cumulativeCapitalReturned))',
        };
        break;
      }

      case 'preferred_return': {
        const preferredResult = await this.preferredReturnService.calculatePreferredReturn(
          new Decimal(fundData.totalContributions),
          config.preferredReturnRate,
          fundData.daysSinceFirstContribution,
          new Decimal(fundData.previousPreferredPaid).plus(state.preferredPaid),
          availableAmount
        );
        distributedAmount = Decimal.max(0, preferredResult.amountToDistribute);
        state.preferredPaid = state.preferredPaid.plus(distributedAmount);
        calculations = preferredResult.calculations;
        break;
      }

      case 'catch_up': {
        const catchUpResult = this.calculateCatchUp(
          carryDecimal,
          new Decimal(fundData.previousPreferredPaid).plus(state.preferredPaid),
          new Decimal(fundData.previousCatchUpPaid || 0).plus(state.catchUpGpPaid),
          availableAmount,
          tierConfig
        );
        distributedAmount = catchUpResult.amountToDistribute;
        state.catchUpGpPaid = state.catchUpGpPaid.plus(distributedAmount.mul(tierConfig.gpAllocation).div(100));
        calculations = { ...catchUpResult.calculations, cumulativeDistributed: cumulativeDistributed.toString() };
        break;
      }

      case 'carried_interest': {
        // Remaining proceeds split (1 - carry) LP / carry GP (allocations set on the tier)
        const cap = tierConfig.threshold ?? tierConfig.target;
        distributedAmount = cap ? Decimal.max(0, Decimal.min(availableAmount, cap)) : availableAmount;
        calculations = {
          type: 'carried_interest_split',
          carriedInterestRate: carryDecimal.toString(),
          distributedAmount: distributedAmount.toString(),
          lpAmount: distributedAmount.mul(tierConfig.lpAllocation).div(100).toString(),
          gpAmount: distributedAmount.mul(tierConfig.gpAllocation).div(100).toString(),
          formula: 'LP = amount * lpAllocation, GP = amount * gpAllocation',
        };
        break;
      }

      case 'promote': {
        // Split proceeds up to the tier threshold/target (or all remaining proceeds if none)
        const cap = tierConfig.threshold ?? tierConfig.target;
        distributedAmount = cap ? Decimal.max(0, Decimal.min(availableAmount, cap)) : availableAmount;
        calculations = {
          type: 'promote',
          cap: cap ? cap.toString() : null,
          distributedAmount: distributedAmount.toString(),
          lpAmount: distributedAmount.mul(tierConfig.lpAllocation).div(100).toString(),
          gpAmount: distributedAmount.mul(tierConfig.gpAllocation).div(100).toString(),
        };
        break;
      }

      default:
        throw new Error(`Unknown tier type: ${(tierConfig as any).type}`);
    }

    // Create tier record (allocations persisted as percentages 0-100)
    const tier = await WaterfallTier.create({
      waterfallCalculationId: calculation.id,
      tierLevel: tierConfig.level,
      tierName: tierConfig.name,
      tierType: tierConfig.type,
      priority: tierConfig.level,
      lpAllocation: tierConfig.lpAllocation.toFixed(4),
      gpAllocation: tierConfig.gpAllocation.toFixed(4),
      thresholdAmount: tierConfig.threshold?.toString(),
      targetAmount: tierConfig.target?.toString(),
      actualAmount: availableAmount.toString(),
      distributedAmount: distributedAmount.toString(),
      remainingAmount: availableAmount.minus(distributedAmount).toString(),
      isFullyAllocated: distributedAmount.gte(availableAmount),
      allocationMethod: 'waterfall',
      calculations,
      investorAllocations: {},
    }, { transaction });

    return tier;
  }

  /**
   * Calculate GP catch-up.
   *
   * With catch-up share c (GP's share of the catch-up tier) and carry rate k, the GP is
   * caught up when its catch-up receipts equal k / (1 - k) of the preferred return paid
   * (for c = 100%). In general the gross tier size X satisfies c*X = k*(P + X), i.e.
   * X = k*P / (c - k), where P is the cumulative preferred return paid to LPs.
   */
  private calculateCatchUp(
    carryDecimal: Decimal,
    cumulativePreferredPaid: Decimal,
    previousCatchUpGpPaid: Decimal,
    availableAmount: Decimal,
    tierConfig: TierConfig
  ): { amountToDistribute: Decimal; calculations: Record<string, any> } {
    const catchUpShare = tierConfig.gpAllocation.div(100);

    if (carryDecimal.lte(0) || catchUpShare.lte(carryDecimal)) {
      return {
        amountToDistribute: new Decimal(0),
        calculations: {
          type: 'catch_up',
          reason: catchUpShare.lte(carryDecimal)
            ? 'Catch-up share must exceed the carried interest rate'
            : 'No carried interest configured',
          carriedInterestRate: carryDecimal.toString(),
          catchUpShare: catchUpShare.toString(),
        },
      };
    }

    // GP target based on preferred return (profit), NOT on cumulative distributions incl. return of capital
    const targetGPAmount = carryDecimal.div(catchUpShare.minus(carryDecimal))
      .times(cumulativePreferredPaid)
      .times(catchUpShare);
    const gpCatchUpNeeded = Decimal.max(0, targetGPAmount.minus(previousCatchUpGpPaid));
    const grossTierNeeded = gpCatchUpNeeded.div(catchUpShare);
    const amountToDistribute = Decimal.max(0, Decimal.min(availableAmount, grossTierNeeded));

    return {
      amountToDistribute,
      calculations: {
        type: 'catch_up',
        carriedInterestRate: carryDecimal.toString(),
        catchUpShare: catchUpShare.toString(),
        cumulativePreferredPaid: cumulativePreferredPaid.toString(),
        targetGPAmount: targetGPAmount.toString(),
        previousCatchUpGpPaid: previousCatchUpGpPaid.toString(),
        gpCatchUpNeeded: gpCatchUpNeeded.toString(),
        grossTierNeeded: grossTierNeeded.toString(),
        amountToDistribute: amountToDistribute.toString(),
        formula: 'GP target = carry / (1 - carry) * preferredReturnPaid (100% catch-up)',
      },
    };
  }

  /**
   * Create calculation record
   */
  private async createCalculationRecord(
    inputs: CalculationInputs,
    fundData: any,
    transaction: Transaction
  ): Promise<WaterfallCalculation> {
    const { transaction: _callerTransaction, ...recordedInputs } = inputs;
    return await WaterfallCalculation.create({
      fundId: inputs.fundId,
      capitalActivityId: inputs.capitalActivityId,
      calculationType: inputs.calculationType,
      calculationDate: inputs.distributionDate,
      totalDistribution: inputs.distributionAmount.toString(),
      totalDistributed: '0',
      returnOfCapital: '0',
      capitalGains: '0',
      preferredReturnAccrued: '0',
      preferredReturnPaid: '0',
      catchUpAmount: '0',
      carriedInterestAmount: '0',
      cumulativeDistributions: fundData.cumulativeDistributions.toString(),
      cumulativeReturned: fundData.cumulativeReturned.toString(),
      remainingCapital: fundData.remainingCapital.toString(),
      status: 'calculated',
      tierResults: {},
      allocationResults: {},
      auditTrail: {
        calculationStart: new Date().toISOString(),
        inputs: recordedInputs,
        fundData: fundData,
        calculations: [],
        decisions: [],
        allocations: [],
      },
      calculationInputs: {
        distributionAmount: inputs.distributionAmount.toString(),
        distributionDate: inputs.distributionDate.toISOString(),
        calculationType: inputs.calculationType,
        fundId: inputs.fundId,
      },
      createdBy: inputs.userId,
    }, { transaction });
  }

  /**
   * Get waterfall configuration for fund.
   * Precedence: request customTiers > fund.settings.waterfallStructure > default European waterfall.
   */
  private async getWaterfallConfig(fund: Fund, customTiers?: Array<any>): Promise<WaterfallConfig> {
    const settingsStructure = fund.settings?.waterfallStructure || {};

    const preferredReturnRate = toDecimalRate(
      settingsStructure.preferredReturnRate ?? fund.preferredReturnRate ?? 0
    );
    const carriedInterestRate = toDecimalRate(
      settingsStructure.carriedInterestRate ?? fund.carriedInterestRate ?? 0
    );
    // Default 100% catch-up to GP
    const catchUpPercentage = toDecimalRate(settingsStructure.catchUpPercentage ?? 1);

    const hundred = new Decimal(100);
    const carryPct = carriedInterestRate.mul(hundred);
    const catchUpPct = catchUpPercentage.mul(hundred);

    // Default European (whole-fund) waterfall
    let tiers: TierConfig[] = [
      {
        level: 1,
        name: 'Return of Capital',
        type: 'distribution',
        lpAllocation: new Decimal(100),
        gpAllocation: new Decimal(0),
      },
      {
        level: 2,
        name: 'Preferred Return',
        type: 'preferred_return',
        lpAllocation: new Decimal(100),
        gpAllocation: new Decimal(0),
      },
      {
        level: 3,
        name: 'GP Catch-Up',
        type: 'catch_up',
        lpAllocation: hundred.minus(catchUpPct),
        gpAllocation: catchUpPct,
      },
      {
        level: 4,
        name: 'Carried Interest Split',
        type: 'carried_interest',
        lpAllocation: hundred.minus(carryPct),
        gpAllocation: carryPct,
      },
    ];

    if (Array.isArray(settingsStructure.tiers) && settingsStructure.tiers.length > 0) {
      tiers = this.mapCustomTiers(settingsStructure.tiers);
    }

    if (Array.isArray(customTiers) && customTiers.length > 0) {
      tiers = this.mapCustomTiers(customTiers);
    }

    return {
      tiers,
      preferredReturnRate,
      carriedInterestRate,
      catchUpPercentage,
      distributionFrequency: settingsStructure.distributionFrequency || 'as_needed',
    };
  }

  /**
   * Map user-supplied tier definitions to TierConfig, normalizing allocations to percentages (0-100).
   */
  private mapCustomTiers(rawTiers: Array<any>): TierConfig[] {
    return rawTiers.map((tier: any, index: number) => {
      const type = (tier.type ?? tier.tierType) as TierType;
      if (!VALID_TIER_TYPES.includes(type)) {
        throw new Error(`Unknown tier type: ${type}`);
      }

      const levelRaw = tier.level ?? tier.priority ?? tier.tierLevel ?? tier.order ?? index + 1;
      const level = Number(levelRaw);

      const { lpAllocation, gpAllocation } = this.normalizeAllocations(tier.lpAllocation, tier.gpAllocation);

      const threshold = tier.threshold ?? tier.thresholdAmount;
      const target = tier.target ?? tier.targetAmount;

      return {
        level: Number.isFinite(level) ? level : index + 1,
        name: tier.name ?? tier.tierName ?? `Tier ${index + 1}`,
        type,
        lpAllocation,
        gpAllocation,
        threshold: threshold !== undefined && threshold !== null && threshold !== '' ? new Decimal(threshold) : undefined,
        target: target !== undefined && target !== null && target !== '' ? new Decimal(target) : undefined,
      };
    });
  }

  /**
   * Accept allocations as fractions (0.8 / 0.2) or percentages (80 / 20); always return percentages
   * that sum to 100.
   */
  private normalizeAllocations(lpRaw: any, gpRaw: any): { lpAllocation: Decimal; gpAllocation: Decimal } {
    const hasLp = lpRaw !== undefined && lpRaw !== null && lpRaw !== '';
    const hasGp = gpRaw !== undefined && gpRaw !== null && gpRaw !== '';
    let lp = hasLp ? new Decimal(lpRaw) : null;
    let gp = hasGp ? new Decimal(gpRaw) : null;

    if (!lp && !gp) {
      return { lpAllocation: new Decimal(100), gpAllocation: new Decimal(0) };
    }

    // Fraction convention if every supplied value is <= 1 and they don't add up past 1
    const supplied = [lp, gp].filter((v): v is Decimal => v !== null);
    const sum = supplied.reduce((acc, v) => acc.plus(v), new Decimal(0));
    const isFraction = supplied.every(v => v.lte(1)) && sum.lte(1);
    const scale = isFraction ? new Decimal(100) : new Decimal(1);

    lp = lp ? lp.mul(scale) : null;
    gp = gp ? gp.mul(scale) : null;

    if (lp && !gp) gp = Decimal.max(0, new Decimal(100).minus(lp));
    if (gp && !lp) lp = Decimal.max(0, new Decimal(100).minus(gp));

    const total = lp!.plus(gp!);
    if (total.lte(0)) {
      return { lpAllocation: new Decimal(100), gpAllocation: new Decimal(0) };
    }
    if (!total.equals(100)) {
      // Normalize so LP + GP = 100%
      lp = lp!.div(total).mul(100);
      gp = new Decimal(100).minus(lp);
    }

    return { lpAllocation: lp!.toDecimalPlaces(4), gpAllocation: new Decimal(100).minus(lp!.toDecimalPlaces(4)) };
  }

  /**
   * Get fund historical data for calculations
   */
  private async getFundHistoricalData(fundId: number, asOfDate: Date): Promise<any> {
    // Load commitments
    const commitments = await Commitment.findAll({
      where: { fundId },
      include: ['investorEntity'],
    });

    // Calculate total contributions
    const totalContributions = commitments.reduce((sum, commitment) => {
      return sum.plus(new Decimal(commitment.capitalCalled || '0'));
    }, new Decimal(0));

    // Get previous distributions
    const previousCalculations = await WaterfallCalculation.findAll({
      where: {
        fundId,
        calculationDate: { [Op.lt]: asOfDate },
        status: 'distributed',
      },
      order: [['calculationDate', 'DESC']],
    });

    const cumulativeDistributions = (previousCalculations || []).reduce((sum, calc) => {
      return sum.plus(new Decimal(calc.totalDistributed || '0'));
    }, new Decimal(0));

    // Calculate preferred return data
    const fund = await Fund.findByPk(fundId);
    const preferredReturnRate = toDecimalRate(fund!.preferredReturnRate);
    const carriedInterestRate = toDecimalRate(fund!.carriedInterestRate);

    // Capital-weighted days since each commitment's contribution date (simple interest is linear,
    // so totalContributions * rate * weightedDays/365 == sum of per-commitment accruals)
    let weightedDayCapital = new Decimal(0);
    let datedCapital = new Decimal(0);
    for (const c of commitments) {
      if (!c.commitmentDate) continue;
      const called = new Decimal(c.capitalCalled || '0');
      const commitmentDate = new Date(c.commitmentDate as any);
      const days = Math.max(0, Math.floor((asOfDate.getTime() - commitmentDate.getTime()) / (1000 * 60 * 60 * 24)));
      weightedDayCapital = weightedDayCapital.plus(called.mul(days));
      datedCapital = datedCapital.plus(called);
    }
    const daysSinceFirstContribution = datedCapital.gt(0)
      ? weightedDayCapital.div(datedCapital).toNumber()
      : 0;

    const [previousPreferredPaid, cumulativeCapitalReturned, previousCatchUpPaid] = await Promise.all([
      this.calculatePreviousPaidByEventType(fundId, asOfDate, 'preferred_return'),
      this.calculatePreviousPaidByEventType(fundId, asOfDate, 'return_of_capital'),
      this.calculatePreviousPaidByEventType(fundId, asOfDate, 'catch_up'),
    ]);

    return {
      commitments,
      totalContributions,
      cumulativeDistributions,
      cumulativeReturned: cumulativeDistributions,
      totalReturned: cumulativeDistributions,
      cumulativeCapitalReturned,
      remainingCapital: Decimal.max(0, totalContributions.minus(cumulativeCapitalReturned)),
      preferredReturnRate,
      carriedInterestRate,
      daysSinceFirstContribution,
      previousPreferredPaid,
      previousCatchUpPaid,
    };
  }

  /**
   * Calculate summary metrics
   */
  private calculateSummaryMetrics(
    tiers: WaterfallTier[],
    distributions: DistributionEvent[],
    _fundData: any
  ): any {
    const totalDistributed = tiers.reduce((sum, tier) => {
      return sum.plus(tier.distributedAmountDecimal);
    }, new Decimal(0));

    const lpTotalDistribution = distributions
      .filter(d => d.eventType !== 'carried_interest')
      .reduce((sum, dist) => sum.plus(dist.distributionAmountDecimal), new Decimal(0));

    const gpTotalDistribution = distributions
      .filter(d => d.eventType === 'carried_interest')
      .reduce((sum, dist) => sum.plus(dist.distributionAmountDecimal), new Decimal(0));

    const returnOfCapital = distributions
      .filter(d => d.eventType === 'return_of_capital')
      .reduce((sum, dist) => sum.plus(dist.distributionAmountDecimal), new Decimal(0));

    const capitalGains = distributions
      .filter(d => d.eventType === 'capital_gains')
      .reduce((sum, dist) => sum.plus(dist.distributionAmountDecimal), new Decimal(0));

    const preferredReturnPaid = distributions
      .filter(d => d.eventType === 'preferred_return')
      .reduce((sum, dist) => sum.plus(dist.distributionAmountDecimal), new Decimal(0));

    const carriedInterestAmount = distributions
      .filter(d => d.eventType === 'carried_interest')
      .reduce((sum, dist) => sum.plus(dist.distributionAmountDecimal), new Decimal(0));

    return {
      totalDistributed,
      returnOfCapital,
      capitalGains,
      preferredReturnPaid,
      carriedInterestAmount,
      lpTotalDistribution,
      gpTotalDistribution,
    };
  }

  /**
   * Update calculation with final results
   */
  private async updateCalculationResults(
    calculation: WaterfallCalculation,
    summary: any,
    tiers: WaterfallTier[],
    transaction: Transaction
  ): Promise<void> {
    await calculation.update({
      totalDistributed: summary.totalDistributed.toString(),
      returnOfCapital: summary.returnOfCapital.toString(),
      capitalGains: summary.capitalGains.toString(),
      preferredReturnPaid: summary.preferredReturnPaid.toString(),
      carriedInterestAmount: summary.carriedInterestAmount.toString(),
      tierResults: {
        tiers: tiers.map(t => ({
          level: t.tierLevel,
          name: t.tierName,
          type: t.tierType,
          distributed: t.distributedAmount,
          remaining: t.remainingAmount,
        })),
        summary: {
          lpTotal: summary.lpTotalDistribution.toString(),
          gpTotal: summary.gpTotalDistribution.toString(),
        },
      },
      allocationResults: summary,
    }, { transaction });
  }

  /**
   * Sum previous distribution events of a type for this fund (only fully distributed calculations)
   */
  private async calculatePreviousPaidByEventType(
    fundId: number,
    asOfDate: Date,
    eventType: 'preferred_return' | 'return_of_capital' | 'catch_up'
  ): Promise<Decimal> {
    const previousCalculations = await WaterfallCalculation.findAll({
      where: {
        fundId,
        calculationDate: { [Op.lt]: asOfDate },
        status: 'distributed',
      },
      include: [{
        model: DistributionEvent,
        as: 'distributionEvents',
        where: { eventType },
        required: false
      }]
    });

    let total = new Decimal(0);
    for (const calculation of previousCalculations || []) {
      const calcWithEvents = calculation as any; // Type assertion for associated data
      for (const event of calcWithEvents.distributionEvents || []) {
        total = total.plus(new Decimal(event.distributionAmount || '0'));
      }
    }

    return total;
  }

  /**
   * Create hypothetical waterfall scenario
   */
  async createHypotheticalScenario(
    fundId: number,
    scenarios: Array<{ distributionAmount: Decimal; date: Date }>,
    userId: number
  ): Promise<CalculationResult[]> {
    const results: CalculationResult[] = [];

    for (const scenario of scenarios) {
      const result = await this.calculateWaterfall({
        fundId,
        distributionAmount: scenario.distributionAmount,
        distributionDate: scenario.date,
        calculationType: 'hypothetical',
        userId,
      });

      results.push(result);
    }

    return results;
  }

  /**
   * Validate waterfall calculation
   */
  validateCalculation(result: CalculationResult): { isValid: boolean; errors: string[] } {
    const errors: string[] = [];

    // Check that total distributed equals sum of tier distributions
    const tierSum = result.tiers.reduce((sum, tier) => {
      return sum.plus(tier.distributedAmountDecimal);
    }, new Decimal(0));

    if (!tierSum.equals(result.summary.totalDistributed)) {
      errors.push('Tier distribution sum does not match total distributed amount');
    }

    // Check that LP + GP allocations equal 100%
    for (const tier of result.tiers) {
      const totalAllocation = tier.lpAllocationDecimal.plus(tier.gpAllocationDecimal);
      if (!totalAllocation.equals(100)) {
        errors.push(`Tier ${tier.tierName} allocations do not sum to 100%`);
      }
    }

    // Check that distribution events sum matches tier distributions
    const distributionSum = result.distributions.reduce((sum, dist) => {
      return sum.plus(dist.distributionAmountDecimal);
    }, new Decimal(0));

    if (!distributionSum.equals(result.summary.totalDistributed)) {
      errors.push('Distribution events sum does not match total distributed amount');
    }

    return {
      isValid: errors.length === 0,
      errors,
    };
  }
}

// Op is already imported at the top of the file

export default WaterfallCalculationService;