import { Decimal } from 'decimal.js';
import WaterfallCalculation from '../models/WaterfallCalculation';
import WaterfallTier from '../models/WaterfallTier';
import DistributionEvent from '../models/DistributionEvent';
import TierAudit from '../models/TierAudit';
import Fund from '../models/Fund';
import Commitment from '../models/Commitment';
import TierAuditService from './TierAuditService';
import DistributionAllocationService from './DistributionAllocationService';
import { CashFlowInput, Step, TermsInput, Tier, runScenario } from './scenarioEngine';
import { fundCashFlows, fundTerms } from './fundWaterfall';
import { AppError } from '../middleware/errorHandler';

/** How each tier of the scenario engine is stored as a WaterfallTier row. */
const TIER_ROWS: Array<{ tier: Tier; level: number; name: string; type: 'distribution' | 'preferred_return' | 'catch_up' | 'carried_interest'; formula: string }> = [
  {
    tier: 'return_of_capital', level: 1, name: 'Return of Capital', type: 'distribution',
    formula: '100% to LPs: min(available, unreturned capital)',
  },
  {
    tier: 'preferred_return', level: 2, name: 'Preferred Return', type: 'preferred_return',
    formula: '100% to LPs: min(available, unpaid preferred return); it accrues at rate x unreturned capital x days / 365',
  },
  {
    tier: 'catch_up', level: 3, name: 'Catch-Up', type: 'catch_up',
    formula: 'catch-up share to the GP until it holds carry of all profit paid: min(available, GP shortfall / (catch-up - carry))',
  },
  {
    tier: 'carry_split', level: 4, name: 'Carried Interest Split', type: 'carried_interest',
    formula: '(1 - carry) to LPs and carry to the GP of what is left',
  },
];

interface FundData {
  commitments: Commitment[];
  terms: TermsInput;
  /** The fund's history before this distribution, then this distribution last. */
  cashFlows: CashFlowInput[];
  /** The scenario engine's steps for this distribution only. */
  steps: Step[];
  totalContributions: Decimal;
  cumulativeDistributions: Decimal;
  cumulativeReturned: Decimal;
  remainingCapital: Decimal;
}

interface CalculationInputs {
  fundId: number;
  distributionAmount: Decimal;
  distributionDate: Date;
  calculationType: 'distribution' | 'hypothetical' | 'irr_analysis';
  capitalActivityId?: number;
  userId: number;
  previousDistributions?: Decimal;
  totalContributions?: Decimal;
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
  private tierAuditService: TierAuditService;
  private distributionAllocationService: DistributionAllocationService;

  constructor() {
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

      // 2. The fund's history and this distribution, run through the scenario engine
      const fundData = await this.getFundHistoricalData(fund, inputs);

      // 3. Create waterfall calculation record
      const calculation = await this.createCalculationRecord(inputs, fundData);

      // 4. One tier row per tier this distribution reached
      const tierResults = await this.createTiers(calculation, fundData, inputs.distributionAmount);

      // 6. Allocate distributions to investors
      const distributions = await this.allocateDistributionsToInvestors(
        calculation,
        tierResults,
        fundData.commitments
      );

      // 7. Generate audit trail
      const auditTrail = await this.generateAuditTrail(calculation, tierResults);

      // 8. Calculate summary metrics
      const summary = this.calculateSummaryMetrics(tierResults, distributions, fundData);

      // 9. Update calculation with final results
      await this.updateCalculationResults(calculation, summary, tierResults);

      return {
        calculation,
        tiers: tierResults,
        distributions,
        auditTrail,
        summary,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      console.error('Waterfall calculation error:', error);
      throw new Error(`Waterfall calculation failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Stores the engine's steps for this distribution as tier rows, in cascade order.
   * Each row's LP and GP percentages are the shares the engine paid in that tier,
   * which for the carry split is the fund's own carry.
   */
  private async createTiers(
    calculation: WaterfallCalculation,
    fundData: FundData,
    distributionAmount: Decimal,
  ): Promise<WaterfallTier[]> {
    const hurdle = fundData.terms.hurdles[0];
    const carry = new Decimal(hurdle.carry);
    const catchUp = new Decimal(hurdle.catchUp);
    const gpShare: Record<Tier, Decimal> = {
      return_of_capital: new Decimal(0),
      preferred_return: new Decimal(0),
      catch_up: catchUp,
      carry_split: carry,
    };
    const reached = TIER_ROWS.filter((row) => fundData.steps.some((step) => step.tier === row.tier));

    // Tier rows hold cents. Each tier is rounded to the cent and the last takes what is left,
    // so the rows add up to the distribution exactly and remaining = available - distributed holds.
    const cents = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const tiers: WaterfallTier[] = [];
    let available = cents(distributionAmount);
    for (const [index, row] of reached.entries()) {
      const steps = fundData.steps.filter((step) => step.tier === row.tier);
      const last = index === reached.length - 1;
      const amount = last ? available : Decimal.min(available, cents(steps.reduce((sum, step) => sum.plus(step.amount), new Decimal(0))));
      const gpPercent = gpShare[row.tier].times(100);
      // A tier is complete when the distribution went on to a later tier; the carry split has no end.
      const complete = row.tier === 'carry_split' || !last;

      tiers.push(await WaterfallTier.create({
        waterfallCalculationId: calculation.id,
        tierLevel: row.level,
        tierName: row.name,
        tierType: row.type,
        priority: row.level,
        lpAllocation: new Decimal(100).minus(gpPercent).toString(),
        gpAllocation: gpPercent.toString(),
        actualAmount: available.toString(),
        distributedAmount: amount.toString(),
        remainingAmount: available.minus(amount).toString(),
        isFullyAllocated: amount.gte(available),
        allocationMethod: 'waterfall',
        calculations: {
          type: row.tier,
          formula: row.formula,
          status: complete ? 'complete' : 'partial',
          preferredReturnRate: String(hurdle.rate),
          carriedInterestRate: String(hurdle.carry),
          catchUpRate: String(hurdle.catchUp),
          lp: steps.reduce((sum, step) => sum.plus(step.lp), new Decimal(0)).toString(),
          gp: steps.reduce((sum, step) => sum.plus(step.gp), new Decimal(0)).toString(),
          basis: steps.map((step) => step.basis),
        },
        investorAllocations: {},
      }));
      available = available.minus(amount);
    }
    return tiers;
  }

  /**
   * Allocate tier distributions to individual investors
   */
  private async allocateDistributionsToInvestors(
    calculation: WaterfallCalculation,
    tiers: WaterfallTier[],
    commitments: any[]
  ): Promise<DistributionEvent[]> {
    return await this.distributionAllocationService.allocateToInvestors(
      calculation,
      tiers,
      commitments
    );
  }

  /**
   * Generate comprehensive audit trail
   */
  private async generateAuditTrail(
    calculation: WaterfallCalculation,
    tiers: WaterfallTier[]
  ): Promise<TierAudit[]> {
    return await this.tierAuditService.generateAuditTrail(calculation, tiers);
  }

  /**
   * Create calculation record
   */
  private async createCalculationRecord(
    inputs: CalculationInputs,
    fundData: FundData
  ): Promise<WaterfallCalculation> {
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
        inputs: inputs,
        // Enough to rerun this calculation in the scenario engine and get the same tiers.
        engine: { terms: fundData.terms, cashFlows: fundData.cashFlows },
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
    });
  }

  /**
   * The fund's approved or completed capital calls and distributions up to the
   * distribution date, with this distribution last, run through the scenario engine.
   * Earlier distributions have already returned capital and paid preferred return,
   * so this one starts where they left off.
   */
  private async getFundHistoricalData(fund: Fund, inputs: CalculationInputs): Promise<FundData> {
    const commitments = await Commitment.findAll({
      where: { fundId: fund.id },
      include: ['investorEntity'],
    });
    // LP money is shared by paid-in capital. With none, it would be paid to nobody.
    if (!commitments.some((commitment) => new Decimal(commitment.capitalCalled || '0').gt(0))) {
      throw new AppError('No investor has paid in capital on this fund yet. Record the capital call payments first.', 400);
    }

    const terms = fundTerms(fund);
    const history = await fundCashFlows(fund.id, { through: inputs.distributionDate, exclude: inputs.capitalActivityId });
    const cashFlows: CashFlowInput[] = [
      ...history,
      { date: inputs.distributionDate.toISOString().slice(0, 10), type: 'distribution', amount: inputs.distributionAmount.toString() },
    ];
    const result = runScenario(terms, cashFlows);
    const thisDistribution = cashFlows.length - 1;
    const steps = result.periods.flatMap((period) => period.steps).filter((step) => step.cashFlow === thisDistribution);

    const total = (type: CashFlowInput['type']) => history
      .filter((flow) => flow.type === type)
      .reduce((sum, flow) => sum.plus(flow.amount), new Decimal(0));
    const totalContributions = total('contribution');
    const cumulativeDistributions = total('distribution');
    // Capital still out before this distribution: what this run's return of capital started from.
    const returnedNow = steps.filter((step) => step.tier === 'return_of_capital').reduce((sum, step) => sum.plus(step.amount), new Decimal(0));
    const remainingCapital = result.ending.unreturnedCapital.plus(returnedNow);

    return {
      commitments,
      terms,
      cashFlows,
      steps,
      totalContributions,
      cumulativeDistributions,
      cumulativeReturned: totalContributions.minus(remainingCapital),
      remainingCapital,
    };
  }

  /**
   * Calculate summary metrics
   */
  private calculateSummaryMetrics(
    tiers: WaterfallTier[],
    distributions: DistributionEvent[],
    _fundData: FundData
  ): any {
    const totalDistributed = tiers.reduce((sum, tier) => {
      return sum.plus(tier.distributedAmountDecimal);
    }, new Decimal(0));

    const gpTotalDistribution = distributions
      .filter(d => d.eventType === 'carried_interest' || d.eventType === 'catch_up')
      .reduce((sum, dist) => sum.plus(dist.distributionAmountDecimal), new Decimal(0));

    const lpTotalDistribution = distributions
      .filter(d => d.eventType !== 'carried_interest' && d.eventType !== 'catch_up')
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

    const catchUpAmount = distributions
      .filter(d => d.eventType === 'catch_up')
      .reduce((sum, dist) => sum.plus(dist.distributionAmountDecimal), new Decimal(0));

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
   * Update calculation with final results
   */
  private async updateCalculationResults(
    calculation: WaterfallCalculation,
    summary: any,
    tiers: WaterfallTier[]
  ): Promise<void> {
    await calculation.update({
      totalDistributed: summary.totalDistributed.toString(),
      returnOfCapital: summary.returnOfCapital.toString(),
      capitalGains: summary.capitalGains.toString(),
      preferredReturnPaid: summary.preferredReturnPaid.toString(),
      carriedInterestAmount: summary.carriedInterestAmount.toString(),
      catchUpAmount: summary.catchUpAmount.toString(),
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
    });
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


export default WaterfallCalculationService;