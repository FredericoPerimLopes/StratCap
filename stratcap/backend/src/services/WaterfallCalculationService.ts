import { Decimal } from 'decimal.js';
import WaterfallCalculation from '../models/WaterfallCalculation';
import WaterfallTier from '../models/WaterfallTier';
import DistributionEvent from '../models/DistributionEvent';
import TierAudit from '../models/TierAudit';
import Fund from '../models/Fund';
import FundFamily from '../models/FundFamily';
import Commitment from '../models/Commitment';
import InvestorClass from '../models/InvestorClass';
import InvestorEntity from '../models/InvestorEntity';
import TierAuditService from './TierAuditService';
import DistributionAllocationService from './DistributionAllocationService';
import { CashFlowInput, Step, TermsInput, Tier, runScenario } from './scenarioEngine';
import { fundCashFlows, fundTerms } from './fundWaterfall';
import { RateSource, splitToCents } from './feeTerms';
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

interface EffectiveWaterfallTerms {
  terms: TermsInput;
  carriedInterestRate: string;
  preferredReturnRate: string;
  catchUpRate: string;
  source: RateSource;
  differsFromBase: boolean;
}

interface InvestorRunResult {
  commitment: Commitment;
  share: Decimal;
  effective: EffectiveWaterfallTerms;
  steps: Step[];
  roc: Decimal;
  pref: Decimal;
  catchUpLp: Decimal;
  catchUpGp: Decimal;
  carryLp: Decimal;
  carryGp: Decimal;
}

interface FundData {
  fund: Fund;
  commitments: Commitment[];
  terms: TermsInput;
  /** The fund's history before this distribution, then this distribution last. */
  cashFlows: CashFlowInput[];
  /** The scenario engine's steps for this distribution only (whole-fund run when homogeneous). */
  steps: Step[];
  /** Populated when commitments have differing effective waterfall terms (investor class or side letter). */
  heterogeneousRuns?: InvestorRunResult[];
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

const hasValue = (value: unknown): value is string | number =>
  value !== undefined && value !== null && String(value).trim() !== '';

const SOURCE_RANK: Record<RateSource, number> = { fund: 0, investor_class: 1, side_letter: 2 };
const higherSource = (a: RateSource, b: RateSource): RateSource => (SOURCE_RANK[b] > SOURCE_RANK[a] ? b : a);

const sameTerms = (a: TermsInput, b: TermsInput): boolean => {
  if (a.style !== b.style || a.compounding !== b.compounding || a.hurdles.length !== b.hurdles.length) {
    return false;
  }
  return a.hurdles.every((h, idx) => {
    const o = b.hurdles[idx];
    return (
      new Decimal(h.rate).equals(o.rate) &&
      new Decimal(h.carry).equals(o.carry) &&
      new Decimal(h.catchUp).equals(o.catchUp)
    );
  });
};

/**
 * Resolves effective waterfall terms for a single commitment.
 * Precedence:
 *   1. Commitment.sideLetterTerms (carriedInterestRate, preferredReturnRate, catchUpRate)
 *   2. InvestorClass rates (only when different from the fund's own rate)
 *   3. Fund's active waterfall terms (`fundTerms(fund)`)
 */
function effectiveCommitmentTerms(
  fund: Fund,
  baseTerms: TermsInput,
  commitment: Commitment,
  investorClass?: InvestorClass | null,
): EffectiveWaterfallTerms {
  const sideLetter = (commitment.sideLetterTerms || {}) as Record<string, unknown>;
  const baseH0 = baseTerms.hurdles[0];
  const fundPref = new Decimal(fund.preferredReturnRate);
  const fundCarry = new Decimal(fund.carriedInterestRate);

  let rate = String(baseH0.rate);
  let carry = String(baseH0.carry);
  let catchUp = String(baseH0.catchUp);
  let catchUpExplicit = false;
  let source: RateSource = 'fund';

  if (hasValue(sideLetter.preferredReturnRate)) {
    rate = String(sideLetter.preferredReturnRate);
    source = 'side_letter';
  } else if (investorClass && hasValue(investorClass.preferredReturnRate) && !new Decimal(investorClass.preferredReturnRate).equals(fundPref)) {
    rate = String(investorClass.preferredReturnRate);
    source = higherSource(source, 'investor_class');
  }

  if (hasValue(sideLetter.carriedInterestRate)) {
    carry = String(sideLetter.carriedInterestRate);
    source = 'side_letter';
  } else if (investorClass && hasValue(investorClass.carriedInterestRate) && !new Decimal(investorClass.carriedInterestRate).equals(fundCarry)) {
    carry = String(investorClass.carriedInterestRate);
    source = higherSource(source, 'investor_class');
  }

  if (hasValue(sideLetter.catchUpRate)) {
    catchUp = String(sideLetter.catchUpRate);
    catchUpExplicit = true;
    source = 'side_letter';
  } else if (
    investorClass &&
    hasValue(investorClass.catchUpRate) &&
    !new Decimal(investorClass.catchUpRate).equals(baseH0.catchUp)
  ) {
    catchUp = String(investorClass.catchUpRate);
    catchUpExplicit = true;
    source = higherSource(source, 'investor_class');
  }

  // If carry was overridden above an inherited partial catch-up, fall back to full catch-up (100%)
  // so the scenario engine invariant (catchUp === 0 || catchUp > carry) still holds.
  if (!catchUpExplicit && new Decimal(catchUp).gt(0) && new Decimal(catchUp).lte(carry)) {
    catchUp = '1';
  }

  const rateDec = new Decimal(rate);
  const extraHurdles = baseTerms.hurdles.slice(1).filter((h) => new Decimal(h.rate).gt(rateDec));
  const terms: TermsInput = {
    style: baseTerms.style,
    compounding: baseTerms.compounding,
    hurdles: [{ rate, carry, catchUp }, ...extraHurdles],
  };

  return {
    terms,
    carriedInterestRate: carry,
    preferredReturnRate: rate,
    catchUpRate: catchUp,
    source,
    differsFromBase: !sameTerms(terms, baseTerms),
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

      let tierResults: WaterfallTier[];
      let distributions: DistributionEvent[];

      if (fundData.heterogeneousRuns) {
        // Commitments have differing effective carry/hurdle/catch-up terms: compute exact per-investor
        // tiers and distribution events that add up to distributionAmount to the cent.
        const built = await this.createHeterogeneousTiersAndDistributions(
          calculation,
          fundData,
          inputs.distributionAmount,
        );
        tierResults = built.tiers;
        distributions = built.distributions;
      } else {
        // 4. One tier row per tier (and hurdle when multi-hurdle) this distribution reached
        tierResults = await this.createTiers(calculation, fundData, inputs.distributionAmount);

        // 6. Allocate distributions to investors
        distributions = await this.allocateDistributionsToInvestors(
          calculation,
          tierResults,
          fundData.commitments,
        );
      }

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
   * Supports both single-hurdle and multi-hurdle adopted fund structures so each tier's
   * LP and GP percentages match its hurdle's carry / catch-up exactly.
   */
  private async createTiers(
    calculation: WaterfallCalculation,
    fundData: FundData,
    distributionAmount: Decimal,
  ): Promise<WaterfallTier[]> {
    const hurdles = fundData.terms.hurdles;
    const cents = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    interface BucketDef {
      tier: Tier;
      hurdleIndex: number; // 0 for return_of_capital, 1..N for hurdles
      level: number;
      name: string;
      type: 'distribution' | 'preferred_return' | 'catch_up' | 'carried_interest';
      formula: string;
      gpShare: Decimal;
      hurdle: { rate: string | number; carry: string | number; catchUp: string | number };
      steps: Step[];
    }

    const candidates: BucketDef[] = [];
    const h0 = hurdles[0];
    candidates.push(
      {
        tier: 'return_of_capital',
        hurdleIndex: 0,
        level: 1,
        name: TIER_ROWS[0].name,
        type: TIER_ROWS[0].type,
        formula: TIER_ROWS[0].formula,
        gpShare: new Decimal(0),
        hurdle: h0,
        steps: fundData.steps.filter((s) => s.tier === 'return_of_capital'),
      },
      {
        tier: 'preferred_return',
        hurdleIndex: 1,
        level: 2,
        name: TIER_ROWS[1].name,
        type: TIER_ROWS[1].type,
        formula: TIER_ROWS[1].formula,
        gpShare: new Decimal(0),
        hurdle: h0,
        steps: fundData.steps.filter((s) => s.tier === 'preferred_return'),
      },
    );

    hurdles.forEach((h, idx) => {
      const hurdleNumber = idx + 1;
      const suffix = hurdles.length > 1 && hurdleNumber > 1 ? ` (Hurdle ${hurdleNumber})` : '';
      const catchUpLevel = hurdleNumber === 1 ? 3 : 4 + (hurdleNumber - 1) * 2 - 1;
      const splitLevel = hurdleNumber === 1 ? 4 : 4 + (hurdleNumber - 1) * 2;
      candidates.push(
        {
          tier: 'catch_up',
          hurdleIndex: hurdleNumber,
          level: catchUpLevel,
          name: `${TIER_ROWS[2].name}${suffix}`,
          type: TIER_ROWS[2].type,
          formula: TIER_ROWS[2].formula,
          gpShare: new Decimal(h.catchUp),
          hurdle: h,
          steps: fundData.steps.filter((s) => s.tier === 'catch_up' && s.hurdle === hurdleNumber),
        },
        {
          tier: 'carry_split',
          hurdleIndex: hurdleNumber,
          level: splitLevel,
          name: `${TIER_ROWS[3].name}${suffix}`,
          type: TIER_ROWS[3].type,
          formula: TIER_ROWS[3].formula,
          gpShare: new Decimal(h.carry),
          hurdle: h,
          steps: fundData.steps.filter((s) => s.tier === 'carry_split' && s.hurdle === hurdleNumber),
        },
      );
    });

    const reached = candidates.filter((bucket) => bucket.steps.length > 0);
    const tiers: WaterfallTier[] = [];
    let available = cents(distributionAmount);

    for (const [index, bucket] of reached.entries()) {
      const last = index === reached.length - 1;
      const rawTotal = bucket.steps.reduce((sum, step) => sum.plus(step.amount), new Decimal(0));
      const amount = last ? available : Decimal.min(available, cents(rawTotal));
      const gpPercent = bucket.gpShare.times(100);
      const complete = bucket.tier === 'carry_split' || !last;

      tiers.push(await WaterfallTier.create({
        waterfallCalculationId: calculation.id,
        tierLevel: bucket.level,
        tierName: bucket.name,
        tierType: bucket.type,
        priority: bucket.level,
        lpAllocation: new Decimal(100).minus(gpPercent).toString(),
        gpAllocation: gpPercent.toString(),
        actualAmount: available.toString(),
        distributedAmount: amount.toString(),
        remainingAmount: available.minus(amount).toString(),
        isFullyAllocated: amount.gte(available),
        allocationMethod: 'waterfall',
        calculations: {
          type: bucket.tier,
          hurdle: bucket.hurdleIndex,
          formula: bucket.formula,
          status: complete ? 'complete' : 'partial',
          preferredReturnRate: String(bucket.hurdle.rate),
          carriedInterestRate: String(bucket.hurdle.carry),
          catchUpRate: String(bucket.hurdle.catchUp),
          lp: bucket.steps.reduce((sum, step) => sum.plus(step.lp), new Decimal(0)).toString(),
          gp: bucket.steps.reduce((sum, step) => sum.plus(step.gp), new Decimal(0)).toString(),
          basis: bucket.steps.map((step) => step.basis),
        },
        investorAllocations: {},
      }));
      available = available.minus(amount);
    }
    return tiers;
  }

  /**
   * Builds WaterfallTier and DistributionEvent rows when commitments have differing effective
   * waterfall terms (from InvestorClass or Commitment.sideLetterTerms).
   * Rounds all LP and GP line items together with `splitToCents` so investor rows + GP carry
   * equal `distributionAmount` to the exact cent.
   */
  private async createHeterogeneousTiersAndDistributions(
    calculation: WaterfallCalculation,
    fundData: FundData,
    distributionAmount: Decimal,
  ): Promise<{ tiers: WaterfallTier[]; distributions: DistributionEvent[] }> {
    const runs = fundData.heterogeneousRuns!;
    const totalCents = distributionAmount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    interface LineItem {
      tier: Tier;
      party: 'lp' | 'gp';
      eventType: DistributionEvent['eventType'];
      run?: InvestorRunResult;
      exact: Decimal;
    }

    const lines: LineItem[] = [];
    for (const run of runs) {
      if (run.roc.gt(0)) lines.push({ tier: 'return_of_capital', party: 'lp', eventType: 'return_of_capital', run, exact: run.roc });
      if (run.pref.gt(0)) lines.push({ tier: 'preferred_return', party: 'lp', eventType: 'preferred_return', run, exact: run.pref });
      if (run.catchUpLp.gt(0)) lines.push({ tier: 'catch_up', party: 'lp', eventType: 'capital_gains', run, exact: run.catchUpLp });
      if (run.carryLp.gt(0)) lines.push({ tier: 'carry_split', party: 'lp', eventType: 'capital_gains', run, exact: run.carryLp });
    }
    const totalCatchUpGp = runs.reduce((sum, r) => sum.plus(r.catchUpGp), new Decimal(0));
    const totalCarryGp = runs.reduce((sum, r) => sum.plus(r.carryGp), new Decimal(0));
    if (totalCatchUpGp.gt(0)) lines.push({ tier: 'catch_up', party: 'gp', eventType: 'catch_up', exact: totalCatchUpGp });
    if (totalCarryGp.gt(0)) lines.push({ tier: 'carry_split', party: 'gp', eventType: 'carried_interest', exact: totalCarryGp });

    const roundedAmounts = lines.length > 0 ? splitToCents(totalCents, lines.map((l) => l.exact)) : [];
    const priced = lines.map((line, idx) => ({ ...line, cents: roundedAmounts[idx] }));

    // Build tier rows from the exact rounded line items per tier so tier sums match events to the cent.
    const tiers: WaterfallTier[] = [];
    let available = totalCents;
    const tierOrder = TIER_ROWS.filter((row) =>
      priced.some((item) => item.tier === row.tier && item.cents.gt(0)),
    );

    for (const [index, row] of tierOrder.entries()) {
      const tierItems = priced.filter((item) => item.tier === row.tier && item.cents.gt(0));
      const lpCents = tierItems.filter((i) => i.party === 'lp').reduce((s, i) => s.plus(i.cents), new Decimal(0));
      const gpCents = tierItems.filter((i) => i.party === 'gp').reduce((s, i) => s.plus(i.cents), new Decimal(0));
      const amount = lpCents.plus(gpCents);
      const gpPercent = amount.gt(0) ? gpCents.dividedBy(amount).times(100).toDecimalPlaces(4, Decimal.ROUND_HALF_UP) : new Decimal(0);
      const lpPercent = new Decimal(100).minus(gpPercent);
      const last = index === tierOrder.length - 1;
      const complete = row.tier === 'carry_split' || !last;

      tiers.push(await WaterfallTier.create({
        waterfallCalculationId: calculation.id,
        tierLevel: row.level,
        tierName: row.name,
        tierType: row.type,
        priority: row.level,
        lpAllocation: lpPercent.toString(),
        gpAllocation: gpPercent.toString(),
        actualAmount: available.toString(),
        distributedAmount: amount.toString(),
        remainingAmount: available.minus(amount).toString(),
        isFullyAllocated: amount.gte(available),
        allocationMethod: 'waterfall',
        calculations: {
          type: row.tier,
          formula: `${row.formula} (per-investor class & side-letter terms)`,
          status: complete ? 'complete' : 'partial',
          heterogeneousTerms: true,
          lp: lpCents.toFixed(2),
          gp: gpCents.toFixed(2),
        },
        investorAllocations: {},
      }));
      available = available.minus(amount);
    }

    // Create LP DistributionEvent rows with effectiveTerms in metadata.
    const distributions: DistributionEvent[] = [];
    for (const item of priced) {
      if (item.party !== 'lp' || !item.run || !item.cents.gt(0)) continue;
      const { commitment, share, effective } = item.run;
      const withholding = await this.calculateInvestorWithholding(commitment.investorEntityId, item.cents, item.eventType);
      const net = item.cents.minus(withholding);
      const pctOfTotal = totalCents.gt(0) ? item.cents.dividedBy(totalCents).times(100) : new Decimal(0);
      const cumulative = await this.cumulativeInvestorAmount(commitment.investorEntityId, item.cents);

      distributions.push(await DistributionEvent.create({
        waterfallCalculationId: calculation.id,
        investorEntityId: commitment.investorEntityId,
        commitmentId: commitment.id,
        eventType: item.eventType,
        distributionAmount: item.cents.toFixed(2),
        percentageOfTotal: pctOfTotal.toFixed(6),
        cumulativeAmount: cumulative.toFixed(2),
        allocationBasis: 'contributed_capital',
        allocationPercentage: share.times(100).toFixed(6),
        taxClassification: this.taxClassFor(item.eventType),
        withholdingAmount: withholding.gt(0) ? withholding.toFixed(2) : undefined,
        netDistribution: net.toFixed(2),
        paymentStatus: 'pending',
        metadata: {
          effectiveTerms: {
            carriedInterestRate: effective.carriedInterestRate,
            preferredReturnRate: effective.preferredReturnRate,
            catchUpRate: effective.catchUpRate,
            source: effective.source,
          },
        },
      }));
    }

    // Create GP DistributionEvent rows (catch_up and carried_interest) with per-investor attribution.
    const gpItems = priced.filter((item) => item.party === 'gp' && item.cents.gt(0));
    if (gpItems.length > 0) {
      const { gpEntity, gpCommitment } = await this.ensureGPCommitment(fundData.fund, fundData.commitments);
      for (const item of gpItems) {
        const previous = await DistributionEvent.findAll({
          where: { investorEntityId: gpEntity.id, eventType: item.eventType },
        });
        const prevTotal = previous.reduce((s, d) => s.plus(d.distributionAmount), new Decimal(0));
        const breakdown = runs
          .map((r) => ({
            commitmentId: r.commitment.id,
            investorEntityId: r.commitment.investorEntityId,
            investorName: r.commitment.investorEntity?.name || `Investor ${r.commitment.investorEntityId}`,
            carriedInterestRate: r.effective.carriedInterestRate,
            preferredReturnRate: r.effective.preferredReturnRate,
            source: r.effective.source,
            amount: (item.eventType === 'catch_up' ? r.catchUpGp : r.carryGp).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
          }))
          .filter((entry) => Number(entry.amount) > 0);

        distributions.push(await DistributionEvent.create({
          waterfallCalculationId: calculation.id,
          investorEntityId: gpEntity.id,
          commitmentId: gpCommitment.id,
          eventType: item.eventType,
          distributionAmount: item.cents.toFixed(2),
          percentageOfTotal: '100.0000',
          cumulativeAmount: prevTotal.plus(item.cents).toFixed(2),
          allocationBasis: 'custom',
          allocationPercentage: '100.0000',
          taxClassification: item.eventType === 'carried_interest' ? 'ordinary_income' : 'capital_gains',
          netDistribution: item.cents.toFixed(2),
          paymentStatus: 'pending',
          metadata: {
            perInvestorBreakdown: breakdown,
          },
        }));
      }
    }

    return { tiers, distributions };
  }

  private async ensureGPCommitment(fund: Fund, commitments: Commitment[]): Promise<{ gpEntity: InvestorEntity; gpCommitment: Commitment }> {
    const withFamily = await Fund.findByPk(fund.id, {
      include: [{ model: FundFamily, as: 'fundFamily' }],
    });
    if (!withFamily || !withFamily.fundFamily) {
      throw new Error('Fund or FundFamily not found');
    }

    let gpEntity = await InvestorEntity.findOne({
      where: { name: withFamily.fundFamily.managementCompany, type: 'institution' },
    });
    if (!gpEntity) {
      gpEntity = await InvestorEntity.create({
        name: withFamily.fundFamily.managementCompany,
        legalName: withFamily.fundFamily.managementCompany,
        type: 'institution',
        entityType: 'general_partner',
        domicile: 'US',
        accreditedInvestor: true,
        qualifiedPurchaser: true,
        kycStatus: 'approved',
        amlStatus: 'approved',
        metadata: { isGP: true, fundFamilyId: withFamily.fundFamilyId },
      });
    }

    let gpCommitment = await Commitment.findOne({
      where: { fundId: fund.id, investorEntityId: gpEntity.id },
    });
    if (!gpCommitment) {
      const fallbackClass =
        commitments[0]?.investorClassId ??
        (await InvestorClass.findOne({ where: { fundId: fund.id }, order: [['id', 'ASC']] }))?.id ??
        1;
      gpCommitment = await Commitment.create({
        fundId: fund.id,
        investorEntityId: gpEntity.id,
        investorClassId: fallbackClass,
        commitmentAmount: '0',
        status: 'active',
        commitmentDate: new Date(),
        capitalCalled: '0',
        capitalReturned: '0',
        unfundedCommitment: '0',
        preferredReturn: '0',
        carriedInterest: '0',
        metadata: { isGPCommitment: true },
      });
    }

    return { gpEntity, gpCommitment };
  }

  private async calculateInvestorWithholding(investorEntityId: number, amount: Decimal, eventType: string): Promise<Decimal> {
    const investor = await InvestorEntity.findByPk(investorEntityId);
    if (!investor || investor.domicile === 'US') return new Decimal(0);
    if (eventType === 'carried_interest') return amount.mul(0.30).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (eventType === 'capital_gains') return amount.mul(0.15).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return new Decimal(0);
  }

  private async cumulativeInvestorAmount(investorEntityId: number, current: Decimal): Promise<Decimal> {
    const previous = await DistributionEvent.findAll({
      where: { investorEntityId, paymentStatus: ['processed', 'paid'] },
    });
    return previous.reduce((s, d) => s.plus(d.distributionAmount), new Decimal(0)).plus(current);
  }

  private taxClassFor(eventType: DistributionEvent['eventType']): 'return_of_capital' | 'capital_gains' | 'ordinary_income' | 'mixed' {
    switch (eventType) {
      case 'return_of_capital':
        return 'return_of_capital';
      case 'preferred_return':
      case 'carried_interest':
        return 'ordinary_income';
      case 'capital_gains':
        return 'capital_gains';
      default:
        return 'mixed';
    }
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
    const investorTerms = fundData.heterogeneousRuns
      ? fundData.heterogeneousRuns.map((run) => ({
          commitmentId: run.commitment.id,
          investorEntityId: run.commitment.investorEntityId,
          investorName: run.commitment.investorEntity?.name || `Investor ${run.commitment.investorEntityId}`,
          paidInShare: run.share.toFixed(6),
          carriedInterestRate: run.effective.carriedInterestRate,
          preferredReturnRate: run.effective.preferredReturnRate,
          catchUpRate: run.effective.catchUpRate,
          source: run.effective.source,
          lpTotal: run.roc.plus(run.pref).plus(run.catchUpLp).plus(run.carryLp).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
          gpCarryAttributed: run.catchUpGp.plus(run.carryGp).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
        }))
      : undefined;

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
        engine: {
          terms: fundData.terms,
          cashFlows: fundData.cashFlows,
          dateBasis: fundData.fund.preferredReturnDateBasis ?? 'payment_date',
        },
        ...(investorTerms ? { investorTerms } : {}),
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
      include: ['investorEntity', 'investorClass'],
      order: [['id', 'ASC']],
    });
    // LP money is shared by paid-in capital. With none, it would be paid to nobody.
    const paidCommitments = commitments.filter((commitment) => new Decimal(commitment.capitalCalled || '0').gt(0));
    if (paidCommitments.length === 0) {
      throw new AppError('No investor has paid in capital on this fund yet. Record the capital call payments first.', 400);
    }

    const terms = fundTerms(fund);
    const history = await fundCashFlows(fund.id, {
      through: inputs.distributionDate,
      exclude: inputs.capitalActivityId,
      dateBasis: fund.preferredReturnDateBasis,
    });
    const cashFlows: CashFlowInput[] = [
      ...history,
      { date: inputs.distributionDate.toISOString().slice(0, 10), type: 'distribution', amount: inputs.distributionAmount.toString() },
    ];
    const thisDistribution = cashFlows.length - 1;

    const total = (type: CashFlowInput['type']) => history
      .filter((flow) => flow.type === type)
      .reduce((sum, flow) => sum.plus(flow.amount), new Decimal(0));
    const totalContributions = total('contribution');
    const cumulativeDistributions = total('distribution');

    // Check if any paid-in commitment has class or side-letter waterfall terms differing from the fund.
    const evaluated = paidCommitments.map((commitment) => ({
      commitment,
      effective: effectiveCommitmentTerms(fund, terms, commitment, commitment.investorClass),
    }));
    const hasHeterogeneousTerms = evaluated.some((entry) => entry.effective.differsFromBase);

    if (hasHeterogeneousTerms) {
      const totalPaidIn = paidCommitments.reduce((sum, c) => sum.plus(c.capitalCalled || '0'), new Decimal(0));
      const heterogeneousRuns: InvestorRunResult[] = [];
      let remainingCapital = new Decimal(0);

      for (const { commitment, effective } of evaluated) {
        const share = new Decimal(commitment.capitalCalled).dividedBy(totalPaidIn);
        const scaledFlows: CashFlowInput[] = cashFlows.map((flow) => ({
          ...flow,
          amount: new Decimal(flow.amount).times(share).toString(),
        }));
        const run = runScenario(effective.terms, scaledFlows);
        const steps = run.periods.flatMap((p) => p.steps).filter((s) => s.cashFlow === thisDistribution);
        const of = (tier: Tier, side: 'lp' | 'gp') =>
          steps.filter((s) => s.tier === tier).reduce((sum, s) => sum.plus(s[side]), new Decimal(0));

        const roc = of('return_of_capital', 'lp');
        remainingCapital = remainingCapital.plus(run.ending.unreturnedCapital).plus(roc);
        heterogeneousRuns.push({
          commitment,
          share,
          effective,
          steps,
          roc,
          pref: of('preferred_return', 'lp'),
          catchUpLp: of('catch_up', 'lp'),
          catchUpGp: of('catch_up', 'gp'),
          carryLp: of('carry_split', 'lp'),
          carryGp: of('carry_split', 'gp'),
        });
      }

      return {
        fund,
        commitments,
        terms,
        cashFlows,
        steps: heterogeneousRuns.flatMap((r) => r.steps),
        heterogeneousRuns,
        totalContributions,
        cumulativeDistributions,
        cumulativeReturned: totalContributions.minus(remainingCapital),
        remainingCapital,
      };
    }

    // Homogeneous path: exact whole-fund run.
    const result = runScenario(terms, cashFlows);
    const steps = result.periods.flatMap((period) => period.steps).filter((step) => step.cashFlow === thisDistribution);
    // Capital still out before this distribution: what this run's return of capital started from.
    const returnedNow = steps.filter((step) => step.tier === 'return_of_capital').reduce((sum, step) => sum.plus(step.amount), new Decimal(0));
    const remainingCapital = result.ending.unreturnedCapital.plus(returnedNow);

    return {
      fund,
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
