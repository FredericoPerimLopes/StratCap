import { Decimal } from 'decimal.js';
import { Op, Transaction } from 'sequelize';
import sequelize from '../db/database';
import WaterfallCalculation from '../models/WaterfallCalculation';
import WaterfallTier from '../models/WaterfallTier';
import DistributionEvent from '../models/DistributionEvent';
import TierAudit from '../models/TierAudit';
import Fund from '../models/Fund';
import Commitment from '../models/Commitment';
import Investment from '../models/Investment';
import PreferredReturnService, { toDecimalRate, PreferredReturnCompounding } from './PreferredReturnService';
import CarriedInterestService, { ClawbackCalculation } from './CarriedInterestService';
import TierAuditService from './TierAuditService';
import DistributionAllocationService from './DistributionAllocationService';

export { toDecimalRate };

export type WaterfallType = 'european' | 'american';

type TierType = 'preferred_return' | 'catch_up' | 'carried_interest' | 'promote' | 'distribution';

const VALID_TIER_TYPES: TierType[] = ['preferred_return', 'catch_up', 'carried_interest', 'promote', 'distribution'];

const SUMMARY_MONEY_FIELDS = [
  'totalDistributed',
  'returnOfCapital',
  'capitalGains',
  'preferredReturnPaid',
  'carriedInterestAmount',
  'catchUpAmount',
  'lpTotalDistribution',
  'gpTotalDistribution',
] as const;

/** Round a money value to cents and render it without trailing Decimal noise. */
const roundMoney = (value: Decimal.Value): string => {
  try {
    return new Decimal(value).toDecimalPlaces(2).toFixed(2);
  } catch {
    return String(value);
  }
};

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
  waterfallType: WaterfallType;
  compounding: PreferredReturnCompounding;
}

export interface ClawbackExposure {
  clawbackRequired: string;
  entitledCarriedInterest: string;
  carriedInterestPaid: string;
  escrowBalance: string;
  escrowApplied: string;
  gpCashDue: string;
  totalContributions: string;
  totalDistributions: string;
  unrealizedValue: string;
  preferredReturn: string;
  calculations: Record<string, any>;
}

export interface FundClawbackOptions {
  asOfDate?: Date;
  /** Distribution / carry from a calculation not yet marked distributed (included as if paid). */
  pendingDistribution?: Decimal;
  pendingCarriedInterest?: Decimal;
  /** Overrides for values otherwise derived from the fund's records. */
  carriedInterestPaid?: Decimal.Value;
  totalDistributions?: Decimal.Value;
  totalContributions?: Decimal.Value;
  unrealizedValue?: Decimal.Value;
  includeUnrealized?: boolean;
  escrowBalance?: Decimal.Value;
  escrowPercentage?: Decimal.Value;
  gpTaxRate?: Decimal.Value;
  compounding?: PreferredReturnCompounding;
  transaction?: Transaction;
  /** Data the caller already loaded (skips the corresponding queries). */
  preloaded?: {
    fund?: Fund;
    commitments?: Commitment[];
    previousTotalDistributed?: Decimal;
    previousCarriedInterestPaid?: Decimal;
  };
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
  /** 'european' (whole fund, default) or 'american' (deal-by-deal). */
  waterfallType?: WaterfallType;
  /** Preferred return accrual: 'simple' (default) or annually 'compound'. */
  compounding?: PreferredReturnCompounding;
  /** American waterfall: the portfolio investment whose proceeds are being distributed. */
  investmentId?: number;
  /** American waterfall: deal cost basis (defaults to the investment's initial cost). */
  dealCostBasis?: Decimal;
  /** American waterfall without investmentId: date the deal capital was invested. */
  dealDate?: Date;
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
    waterfallType?: WaterfallType;
    compounding?: PreferredReturnCompounding;
    investmentId?: number | null;
    clawbackExposure?: ClawbackExposure | null;
  };
}

class WaterfallCalculationService {
  private preferredReturnService: PreferredReturnService;
  private tierAuditService: TierAuditService;
  private distributionAllocationService: DistributionAllocationService;
  private carriedInterestService: CarriedInterestService;

  constructor() {
    this.carriedInterestService = new CarriedInterestService();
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
      const waterfallConfig = await this.getWaterfallConfig(fund, inputs.customTiers, inputs);

      // 3. Get fund historical data (deal-level for an American / deal-by-deal waterfall)
      let fundData = await this.getFundHistoricalData(inputs.fundId, inputs.distributionDate);
      if (waterfallConfig.waterfallType === 'american') {
        fundData = await this.applyDealHistoricalData(fundData, inputs);
      }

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
        summary.waterfallType = waterfallConfig.waterfallType;
        summary.compounding = waterfallConfig.compounding;
        summary.investmentId = fundData.investmentId ?? null;

        // Whole-fund clawback exposure if this distribution were paid. Informational: a failure
        // here must not fail the waterfall itself.
        try {
          summary.clawbackExposure = await this.calculateFundClawback(inputs.fundId, {
            asOfDate: inputs.distributionDate,
            pendingDistribution: summary.totalDistributed,
            pendingCarriedInterest: summary.carriedInterestAmount,
            compounding: waterfallConfig.compounding,
            transaction,
            preloaded: {
              fund,
              commitments: fundData.fundCommitments ?? fundData.commitments,
              previousTotalDistributed: fundData.fundCumulativeDistributions ?? fundData.cumulativeDistributions,
              previousCarriedInterestPaid: fundData.previousCarriedInterestPaid,
            },
          });
        } catch (error) {
          console.warn('Clawback exposure calculation skipped:', error instanceof Error ? error.message : error);
          summary.clawbackExposure = null;
        }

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
          availableAmount,
          config.compounding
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
    const recordedInputs = { ...inputs };
    delete recordedInputs.transaction;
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
        waterfallType: fundData.waterfallType || inputs.waterfallType || 'european',
        compounding: inputs.compounding,
        investmentId: fundData.investmentId ?? inputs.investmentId ?? null,
        dealCostBasis: fundData.dealCostBasis ?? null,
      },
      createdBy: inputs.userId,
    }, { transaction });
  }

  /**
   * Get waterfall configuration for fund.
   * Precedence: request customTiers > fund.settings.waterfallStructure > default European waterfall.
   */
  private async getWaterfallConfig(
    fund: Fund,
    customTiers?: Array<any>,
    inputs?: Pick<CalculationInputs, 'waterfallType' | 'compounding'>
  ): Promise<WaterfallConfig> {
    const settingsStructure = fund.settings?.waterfallStructure || {};

    const waterfallType: WaterfallType =
      (inputs?.waterfallType ?? settingsStructure.waterfallType ?? fund.settings?.waterfallType) === 'american'
        ? 'american'
        : 'european';
    const compounding: PreferredReturnCompounding =
      (inputs?.compounding ?? settingsStructure.preferredReturnCompounding ?? settingsStructure.compounding) === 'compound'
        ? 'compound'
        : 'simple';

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
      waterfallType,
      compounding,
    };
  }

  /**
   * American (deal-by-deal) waterfall: replace the fund-level capital base and history with
   * the deal's own cost basis, holding period and prior deal-level distributions.
   */
  private async applyDealHistoricalData(fundData: any, inputs: CalculationInputs): Promise<any> {
    const asOf = inputs.distributionDate;
    let costBasis: Decimal | null = inputs.dealCostBasis ? new Decimal(inputs.dealCostBasis) : null;
    let dealDate: Date | null = inputs.dealDate ? new Date(inputs.dealDate) : null;
    let investmentId: number | null = null;

    if (inputs.investmentId !== undefined && inputs.investmentId !== null) {
      const investment = await Investment.findByPk(inputs.investmentId);
      if (!investment || Number(investment.fundId) !== Number(inputs.fundId)) {
        throw new Error(`Investment ${inputs.investmentId} not found in fund ${inputs.fundId}`);
      }
      investmentId = investment.id;
      if (!costBasis) costBasis = new Decimal(investment.initialCost || 0);
      if (!dealDate) dealDate = new Date(investment.investmentDate);
    }

    if (!costBasis || !costBasis.isFinite() || costBasis.lt(0)) {
      throw new Error('American (deal-by-deal) waterfall requires investmentId or a non-negative dealCostBasis');
    }

    const days = dealDate && !isNaN(dealDate.getTime())
      ? Math.max(0, Math.floor((asOf.getTime() - dealDate.getTime()) / (1000 * 60 * 60 * 24)))
      : 0;

    // Prior distributions of this deal (only fully distributed deal-level calculations)
    let previousPreferredPaid = new Decimal(0);
    let previousCapitalReturned = new Decimal(0);
    let previousCatchUpPaid = new Decimal(0);
    let previousDealDistributions = new Decimal(0);
    if (investmentId !== null) {
      const previous = await WaterfallCalculation.findAll({
        where: { fundId: inputs.fundId, calculationDate: { [Op.lt]: asOf }, status: 'distributed' },
        include: [{ model: DistributionEvent, as: 'distributionEvents', required: false }],
      });
      for (const calc of previous) {
        if (Number(calc.calculationInputs?.investmentId) !== investmentId) continue;
        previousDealDistributions = previousDealDistributions.plus(new Decimal(calc.totalDistributed || 0));
        for (const event of (calc as any).distributionEvents || []) {
          const amount = new Decimal(event.distributionAmount || 0);
          if (event.eventType === 'preferred_return') previousPreferredPaid = previousPreferredPaid.plus(amount);
          else if (event.eventType === 'return_of_capital') previousCapitalReturned = previousCapitalReturned.plus(amount);
          else if (event.eventType === 'catch_up') previousCatchUpPaid = previousCatchUpPaid.plus(amount);
        }
      }
    }

    return {
      ...fundData,
      waterfallType: 'american',
      investmentId,
      dealCostBasis: costBasis.toString(),
      totalContributions: costBasis,
      cumulativeCapitalReturned: previousCapitalReturned,
      remainingCapital: Decimal.max(0, costBasis.minus(previousCapitalReturned)),
      daysSinceFirstContribution: days,
      previousPreferredPaid,
      previousCatchUpPaid,
      dealCumulativeDistributions: previousDealDistributions,
    };
  }

  /**
   * Whole-fund GP clawback exposure (hypothetical liquidation at asOfDate).
   */
  async calculateFundClawback(fundId: number, options: FundClawbackOptions = {}): Promise<ClawbackExposure> {
    const { transaction, preloaded = {} } = options;
    const asOf = options.asOfDate && !isNaN(new Date(options.asOfDate).getTime()) ? new Date(options.asOfDate) : new Date();
    const fund = preloaded.fund ?? await Fund.findByPk(fundId, { transaction });
    if (!fund) {
      throw new Error(`Fund with ID ${fundId} not found`);
    }
    const structure = fund.settings?.waterfallStructure || {};
    const clawbackSettings = fund.settings?.clawback || {};

    // Sequential reads on purpose: queries within one transaction share a connection.
    const commitments = preloaded.commitments
      ?? await Commitment.findAll({ where: { fundId }, attributes: ['capitalCalled', 'commitmentDate'], transaction });

    let previousDistributed = preloaded.previousTotalDistributed;
    let previousCarry = preloaded.previousCarriedInterestPaid;
    if (previousDistributed === undefined || previousCarry === undefined) {
      const previous = await WaterfallCalculation.findAll({
        where: { fundId, status: 'distributed', calculationDate: { [Op.lte]: asOf } },
        attributes: ['totalDistributed', 'carriedInterestAmount'],
        transaction,
      });
      previousDistributed = previousDistributed
        ?? (previous || []).reduce((sum, c) => sum.plus(new Decimal(c.totalDistributed || 0)), new Decimal(0));
      previousCarry = previousCarry
        ?? (previous || []).reduce((sum, c) => sum.plus(new Decimal(c.carriedInterestAmount || 0)), new Decimal(0));
    }

    let nav: Decimal;
    let navSource: 'override' | 'investments' | 'unavailable';
    if (options.unrealizedValue !== undefined || options.includeUnrealized === false) {
      nav = new Decimal(options.unrealizedValue ?? 0);
      navSource = 'override';
    } else if (transaction && !(transaction instanceof Transaction)) {
      // Not a real Sequelize transaction (e.g. a stub): it has no connection to query on.
      nav = new Decimal(0);
      navSource = 'unavailable';
    } else {
      const investments = await Investment.findAll({
        where: { fundId, status: { [Op.in]: ['active', 'partially_exited'] } },
        attributes: ['currentValue'],
        transaction,
      });
      nav = (investments || []).reduce((sum, i) => sum.plus(new Decimal(i.currentValue || 0)), new Decimal(0));
      navSource = 'investments';
    }

    let contributions = new Decimal(0);
    let weightedDays = new Decimal(0);
    for (const c of commitments || []) {
      const called = new Decimal(c.capitalCalled || 0);
      contributions = contributions.plus(called);
      if (c.commitmentDate) {
        const days = Math.max(0, Math.floor((asOf.getTime() - new Date(c.commitmentDate as any).getTime()) / 86400000));
        weightedDays = weightedDays.plus(called.mul(days));
      }
    }
    const avgYears = contributions.gt(0) ? weightedDays.div(contributions).div(365) : new Decimal(0);

    const distributed = new Decimal(previousDistributed!).plus(options.pendingDistribution || 0);
    const carryPaid = new Decimal(previousCarry!).plus(options.pendingCarriedInterest || 0);

    const compounding = options.compounding
      ?? ((structure.preferredReturnCompounding ?? structure.compounding) === 'compound' ? 'compound' : 'simple');
    const totalContributions = options.totalContributions !== undefined ? new Decimal(options.totalContributions) : contributions;
    const preferredRate = toDecimalRate(structure.preferredReturnRate ?? fund.preferredReturnRate ?? 0);
    const preferredReturn = this.preferredReturnService.calculateAccruedPreferredReturn(
      totalContributions,
      preferredRate,
      avgYears.mul(365).toNumber(),
      compounding
    );

    const result: ClawbackCalculation = await this.carriedInterestService.calculateClawback({
      totalContributions,
      totalDistributions: options.totalDistributions ?? distributed,
      carriedInterestPaid: options.carriedInterestPaid ?? carryPaid,
      carriedInterestRate: structure.carriedInterestRate ?? fund.carriedInterestRate ?? 0,
      preferredReturnAmount: preferredReturn,
      unrealizedValue: nav,
      includeUnrealized: options.includeUnrealized ?? true,
      escrowBalance: options.escrowBalance ?? clawbackSettings.escrowBalance,
      escrowPercentage: options.escrowPercentage ?? clawbackSettings.escrowPercentage ?? structure.escrowPercentage ?? 0,
      gpTaxRate: options.gpTaxRate ?? clawbackSettings.gpTaxRate ?? 0,
    });

    const inputs = result.calculations.inputs;
    return {
      clawbackRequired: result.clawbackRequired.toFixed(2),
      entitledCarriedInterest: result.entitledCarriedInterest.toFixed(2),
      carriedInterestPaid: new Decimal(inputs.carriedInterestPaid).toFixed(2),
      escrowBalance: result.escrowBalance.toFixed(2),
      escrowApplied: result.escrowApplied.toFixed(2),
      gpCashDue: result.gpCashDue.toFixed(2),
      totalContributions: new Decimal(inputs.totalContributions).toFixed(2),
      totalDistributions: new Decimal(inputs.totalDistributions).toFixed(2),
      unrealizedValue: new Decimal(inputs.unrealizedValue).toFixed(2),
      preferredReturn: new Decimal(inputs.preferredReturn).toFixed(2),
      calculations: { ...result.calculations, asOfDate: asOf.toISOString(), compounding, navSource },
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
    const previousCarriedInterestPaid = (previousCalculations || []).reduce((sum, calc) => {
      return sum.plus(new Decimal(calc.carriedInterestAmount || '0'));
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
      previousCarriedInterestPaid,
      fundCommitments: commitments,
      fundCumulativeDistributions: cumulativeDistributions,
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
    const sumWhere = (predicate: (d: DistributionEvent) => boolean) => distributions
      .filter(predicate)
      .reduce((sum, dist) => sum.plus(dist.distributionAmountDecimal), new Decimal(0));

    // The GP's share of a distribution is its catch-up plus its carried-interest split; the
    // allocation service tags those GP events 'catch_up' and 'carried_interest'. Every other
    // event (including the LP side of the catch-up and carry tiers) goes to LPs.
    const isGpEvent = (d: DistributionEvent) => d.eventType === 'carried_interest' || d.eventType === 'catch_up';

    const totalDistributed = tiers.reduce((sum, tier) => sum.plus(tier.distributedAmountDecimal), new Decimal(0));
    const lpTotalDistribution = sumWhere(d => !isGpEvent(d));
    const gpTotalDistribution = sumWhere(isGpEvent);
    const returnOfCapital = sumWhere(d => d.eventType === 'return_of_capital');
    const capitalGains = sumWhere(d => d.eventType === 'capital_gains');
    const preferredReturnPaid = sumWhere(d => d.eventType === 'preferred_return');
    const carriedInterestAmount = sumWhere(d => d.eventType === 'carried_interest');
    const catchUpAmount = sumWhere(d => d.eventType === 'catch_up');

    // Full precision here (callers keep computing with these); formatSummaryMoney rounds for output.
    return {
      totalDistributed,
      returnOfCapital,
      capitalGains,
      preferredReturnPaid,
      carriedInterestAmount,
      catchUpAmount,
      lpTotalDistribution,
      gpTotalDistribution,
    };
  }

  /**
   * Summary money fields rounded to cents as strings, so API responses and stored JSON never
   * show Decimal noise such as 2000000.0000000000001.
   */
  static formatSummaryMoney(summary: any): Record<string, string> {
    const out: Record<string, string> = {};
    for (const key of SUMMARY_MONEY_FIELDS) {
      const value = summary?.[key];
      if (value === undefined || value === null) continue;
      out[key] = roundMoney(value);
    }
    return out;
  }

  /** A tier as plain JSON with its money columns rounded to cents. */
  static formatTierMoney(tier: any): any {
    const json = typeof tier?.toJSON === 'function' ? tier.toJSON() : { ...tier };
    for (const key of ['actualAmount', 'distributedAmount', 'remainingAmount', 'thresholdAmount', 'targetAmount']) {
      if (json[key] !== undefined && json[key] !== null && json[key] !== '') json[key] = roundMoney(json[key]);
    }
    return json;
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
    const money = WaterfallCalculationService.formatSummaryMoney(summary);
    await calculation.update({
      totalDistributed: money.totalDistributed,
      returnOfCapital: money.returnOfCapital,
      capitalGains: money.capitalGains,
      preferredReturnPaid: money.preferredReturnPaid,
      carriedInterestAmount: money.carriedInterestAmount,
      tierResults: {
        tiers: tiers.map(t => ({
          level: t.tierLevel,
          name: t.tierName,
          type: t.tierType,
          distributed: roundMoney(t.distributedAmount),
          remaining: roundMoney(t.remainingAmount),
        })),
        summary: {
          lpTotal: money.lpTotalDistribution,
          gpTotal: money.gpTotalDistribution,
          catchUpAmount: money.catchUpAmount,
          waterfallType: summary.waterfallType,
          compounding: summary.compounding,
          investmentId: summary.investmentId ?? null,
          clawbackExposure: summary.clawbackExposure ?? null,
        },
      },
      allocationResults: { ...summary, ...money },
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