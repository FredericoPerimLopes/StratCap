import { 
  Fund,
  Commitment
} from '../models';
import { AppError } from '../middleware/errorHandler';

const DEFAULT_SIMULATIONS = 1000;
const MAX_SIMULATIONS = 10000;
const DEFAULT_CONFIDENCE_INTERVALS = [5, 25, 75, 95];
const DEFAULT_PROJECTION_SEED = 42;

type Rng = () => number;

interface ScenarioAssumptions {
  deploymentSchedule?: {
    totalDeploymentMonths: number;
    deploymentCurve: 'linear' | 'front_loaded' | 'back_loaded' | 'bell_curve';
    finalDeploymentRate: number; // 0.0 to 1.0
  };
  exitAssumptions?: {
    averageHoldingPeriod: number; // years
    exitMultiples: {
      percentile25: number;
      percentile50: number;
      percentile75: number;
    };
    exitTiming: 'linear' | 'j_curve' | 'back_loaded';
  };
  marketConditions?: {
    baseIRR: number;
    volatility: number;
    marketCorrectionProbability: number;
    marketCorrectionImpact: number; // -0.5 = 50% decline
  };
  feeAssumptions?: {
    managementFeeRate: number;
    carriedInterestRate: number;
    preferredReturnRate: number;
    catchupPercentage: number;
  };
  customVariables?: Record<string, number>;
}

interface ScenarioResult {
  scenarioId: string;
  name: string;
  assumptions: ScenarioAssumptions;
  projectedMetrics: {
    irr: number;
    moic: number;
    tvpi: number;
    dpi: number;
    peakOutstanding: number;
    paybackPeriod: number;
  };
  cashFlowProjections: Array<{
    date: Date;
    capitalCalls: number;
    distributions: number;
    netCashFlow: number;
    nav: number;
  }>;
  riskMetrics: {
    probability95thPercentile: number;
    probability75thPercentile: number;
    probability25thPercentile: number;
    probability5thPercentile: number;
    expectedValue: number;
    standardDeviation: number;
  };
  sensitivityAnalysis: Array<{
    variable: string;
    baseValue: number;
    impact10Percent: number;
    impact25Percent: number;
    elasticity: number;
  }>;
}

interface MonteCarloParameters {
  simulations: number;
  confidenceIntervals: number[];
  randomSeed?: number;
  correlationMatrix?: number[][];
}

interface PortfolioScenario {
  portfolioName: string;
  funds: Array<{
    fundId: string;
    allocation: number;
    scenario: ScenarioResult;
  }>;
  portfolioMetrics: {
    weightedIRR: number;
    diversificationBenefit: number;
    correlationRisk: number;
    concentrationRisk: number;
  };
}

export class HypotheticalScenarioService {

  /**
   * Create and analyze a hypothetical scenario for a fund
   */
  async createScenario(
    fundId: string,
    scenarioName: string,
    assumptions: ScenarioAssumptions
  ): Promise<ScenarioResult> {
    const normalized = this.normalizeAssumptions(assumptions);
    const totalCommitments = await this.loadTotalCommitments(fundId);
    return this.buildScenario(fundId, scenarioName, normalized, totalCommitments);
  }

  /**
   * Build a full scenario (projection, risk, sensitivity) from already-loaded inputs.
   * Risk and sensitivity use lightweight projections only, so nothing here recurses.
   */
  private buildScenario(
    fundId: string,
    scenarioName: string,
    assumptions: ScenarioAssumptions,
    totalCommitments: number
  ): ScenarioResult {
    const scenarioId = this.generateScenarioId(fundId, scenarioName);

    const { cashFlowProjections, projectedMetrics } = this.projectScenario(
      totalCommitments,
      assumptions,
      this.createRng(DEFAULT_PROJECTION_SEED)
    );

    const riskMetrics = this.performRiskAnalysis(totalCommitments, assumptions, {
      simulations: DEFAULT_SIMULATIONS,
      confidenceIntervals: DEFAULT_CONFIDENCE_INTERVALS,
    });

    const sensitivityAnalysis = this.performSensitivityAnalysis(
      totalCommitments,
      assumptions,
      projectedMetrics
    );

    return {
      scenarioId,
      name: scenarioName,
      assumptions,
      projectedMetrics,
      cashFlowProjections,
      riskMetrics,
      sensitivityAnalysis
    };
  }

  /**
   * Compare multiple scenarios side by side
   */
  async compareScenarios(
    scenarios: ScenarioResult[]
  ): Promise<{
    comparison: Array<{
      metric: string;
      scenarios: Array<{ scenarioId: string; value: number; rank: number }>;
      variance: number;
    }>;
    riskReturnAnalysis: Array<{
      scenarioId: string;
      riskAdjustedReturn: number;
      sharpeRatio: number;
      downside_risk: number;
    }>;
  }> {
    const metrics = ['irr', 'moic', 'tvpi', 'dpi', 'peakOutstanding', 'paybackPeriod'];
    const comparison = metrics.map(metric => {
      const values = scenarios.map(s => ({
        scenarioId: s.scenarioId,
        value: s.projectedMetrics[metric as keyof typeof s.projectedMetrics] as number
      }));

      // Rank scenarios for this metric (higher is better except for peakOutstanding and paybackPeriod)
      const shouldReverse = ['peakOutstanding', 'paybackPeriod'].includes(metric);
      values.sort((a, b) => shouldReverse ? a.value - b.value : b.value - a.value);
      
      const rankedValues = values.map((v, index) => ({
        ...v,
        rank: index + 1
      }));

      const variance = this.calculateVariance(values.map(v => v.value));

      return {
        metric,
        scenarios: rankedValues,
        variance
      };
    });

    // Risk-return analysis
    const riskReturnAnalysis = scenarios.map(scenario => {
      const expectedReturn = scenario.projectedMetrics.irr;
      const volatility = scenario.riskMetrics.standardDeviation;
      const riskFreeRate = 0.02; // 2% risk-free rate
      
      const sharpeRatio = volatility > 0 ? (expectedReturn - riskFreeRate) / volatility : 0;
      const downsideRisk = this.calculateDownsideRisk(scenario);

      return {
        scenarioId: scenario.scenarioId,
        riskAdjustedReturn: expectedReturn / Math.max(volatility, 0.01),
        sharpeRatio,
        downside_risk: downsideRisk
      };
    });

    return {
      comparison,
      riskReturnAnalysis
    };
  }

  /**
   * Run Monte Carlo simulation for risk analysis
   */
  async runMonteCarloSimulation(
    fundId: string,
    baseAssumptions: ScenarioAssumptions,
    parameters: Partial<MonteCarloParameters> = {}
  ): Promise<{
    results: Array<{
      simulation: number;
      irr: number;
      moic: number;
      finalNav: number;
    }>;
    statistics: {
      mean: { irr: number; moic: number; finalNav: number };
      median: { irr: number; moic: number; finalNav: number };
      percentiles: Array<{
        percentile: number;
        irr: number;
        moic: number;
        finalNav: number;
      }>;
      probability: {
        positiveIRR: number;
        exceedsTargetIRR: number;
        totalLoss: number;
      };
    };
  }> {
    const normalizedParams = this.normalizeMonteCarloParameters(parameters);
    const assumptions = this.normalizeAssumptions(baseAssumptions);
    const totalCommitments = await this.loadTotalCommitments(fundId);
    return this.simulate(totalCommitments, assumptions, normalizedParams);
  }

  /**
   * In-memory Monte Carlo over lightweight projections. Never calls createScenario
   * or performRiskAnalysis, so it cannot recurse.
   */
  private simulate(
    totalCommitments: number,
    baseAssumptions: ScenarioAssumptions,
    parameters: MonteCarloParameters
  ): { results: Array<{ simulation: number; irr: number; moic: number; finalNav: number }>; statistics: any } {
    const rng = this.createRng(parameters.randomSeed ?? DEFAULT_PROJECTION_SEED);
    const results: Array<{ simulation: number; irr: number; moic: number; finalNav: number }> = [];

    for (let i = 0; i < parameters.simulations; i++) {
      const simulationAssumptions = this.generateRandomAssumptions(baseAssumptions, rng);
      const { cashFlowProjections, projectedMetrics } = this.projectScenario(
        totalCommitments,
        simulationAssumptions,
        rng
      );
      const finalNav = cashFlowProjections[cashFlowProjections.length - 1]?.nav || 0;

      results.push({
        simulation: i + 1,
        irr: projectedMetrics.irr,
        moic: projectedMetrics.moic,
        finalNav
      });
    }

    const statistics = this.calculateMonteCarloStatistics(results, parameters.confidenceIntervals);
    return { results, statistics };
  }

  /**
   * Create portfolio-level scenarios
   */
  async createPortfolioScenario(
    portfolioName: string,
    fundAllocations: Array<{ fundId: string; allocation: number; assumptions: ScenarioAssumptions }>,
    correlationAssumptions?: number[][]
  ): Promise<PortfolioScenario> {
    const funds: Array<{
      fundId: string;
      allocation: number;
      scenario: ScenarioResult;
    }> = [];

    // Create scenarios for each fund
    for (const allocation of fundAllocations) {
      const scenario = await this.createScenario(
        allocation.fundId,
        `Portfolio Component - ${allocation.fundId}`,
        allocation.assumptions
      );

      funds.push({
        fundId: allocation.fundId,
        allocation: allocation.allocation,
        scenario
      });
    }

    // Calculate portfolio metrics
    const portfolioMetrics = this.calculatePortfolioMetrics(funds, correlationAssumptions);

    return {
      portfolioName,
      funds,
      portfolioMetrics
    };
  }

  /**
   * Stress test scenarios under extreme conditions
   */
  async runStressTest(
    fundId: string,
    baseAssumptions: ScenarioAssumptions,
    stressScenarios: Array<{
      name: string;
      adjustments: Partial<ScenarioAssumptions>;
    }>
  ): Promise<Array<{
    stressTestName: string;
    scenario: ScenarioResult;
    impactAnalysis: {
      irrImpact: number;
      moicImpact: number;
      maxDrawdown: number;
      recoveryTime: number; // months
    };
  }>> {
    const results = [];
    const normalizedBase = this.normalizeAssumptions(baseAssumptions);
    const totalCommitments = await this.loadTotalCommitments(fundId);

    // Base scenario for comparison (computed once)
    const baseScenario = this.buildScenario(fundId, 'Base Case', normalizedBase, totalCommitments);

    for (const stressTest of stressScenarios) {
      // Merge base assumptions with stress test adjustments
      const stressAssumptions = this.normalizeAssumptions(
        this.mergeAssumptions(normalizedBase, stressTest.adjustments || {})
      );

      const scenario = this.buildScenario(
        fundId,
        `Stress Test: ${stressTest.name}`,
        stressAssumptions,
        totalCommitments
      );

      const impactAnalysis = {
        irrImpact: scenario.projectedMetrics.irr - baseScenario.projectedMetrics.irr,
        moicImpact: scenario.projectedMetrics.moic - baseScenario.projectedMetrics.moic,
        maxDrawdown: this.calculateMaxDrawdown(scenario.cashFlowProjections),
        recoveryTime: this.calculateRecoveryTime(scenario.cashFlowProjections)
      };

      results.push({
        stressTestName: stressTest.name,
        scenario,
        impactAnalysis
      });
    }

    return results;
  }

  /**
   * Project cash flows based on scenario assumptions
   */
  private projectScenario(
    totalCommitments: number,
    assumptions: ScenarioAssumptions,
    rng: Rng
  ): { cashFlowProjections: ScenarioResult['cashFlowProjections']; projectedMetrics: ScenarioResult['projectedMetrics'] } {
    const cashFlowProjections = this.projectCashFlows(totalCommitments, assumptions, rng);
    const projectedMetrics = this.calculateProjectedMetrics(cashFlowProjections);
    return { cashFlowProjections, projectedMetrics };
  }

  private projectCashFlows(
    totalCommitments: number,
    assumptions: ScenarioAssumptions,
    rng: Rng
  ): Array<{
    date: Date;
    capitalCalls: number;
    distributions: number;
    netCashFlow: number;
    nav: number;
  }> {
    const projectionMonths = 15 * 12; // 15 years
    const projections = [];
    const startDate = new Date();

    let cumulativeCalls = 0;
    let cumulativeDistributions = 0;
    let nav = 0;

    for (let month = 1; month <= projectionMonths; month++) {
      const projectionDate = new Date(startDate);
      projectionDate.setMonth(projectionDate.getMonth() + month);

      // Calculate capital calls based on deployment schedule
      const capitalCalls = this.calculateMonthlyCapitalCall(
        totalCommitments,
        month,
        assumptions.deploymentSchedule
      );

      // Calculate distributions based on exit assumptions
      const distributions = this.calculateMonthlyDistribution(
        totalCommitments,
        cumulativeCalls,
        month,
        assumptions.exitAssumptions,
        assumptions.marketConditions,
        rng
      );

      cumulativeCalls += capitalCalls;
      cumulativeDistributions += distributions;

      // Calculate NAV (simplified model)
      nav = this.calculateNAV(
        cumulativeCalls,
        cumulativeDistributions,
        month,
        assumptions.exitAssumptions,
        assumptions.marketConditions
      );

      const netCashFlow = distributions - capitalCalls;

      projections.push({
        date: projectionDate,
        capitalCalls,
        distributions,
        netCashFlow,
        nav
      });
    }

    return projections;
  }

  /**
   * Calculate projected metrics from cash flow projections
   */
  private calculateProjectedMetrics(cashFlowProjections: any[]): any {
    const totalCalls = cashFlowProjections.reduce((sum, p) => sum + p.capitalCalls, 0);
    const totalDistributions = cashFlowProjections.reduce((sum, p) => sum + p.distributions, 0);
    const finalNav = cashFlowProjections[cashFlowProjections.length - 1]?.nav || 0;

    // Calculate IRR using cash flows
    const irr = this.calculateIRRFromProjections(cashFlowProjections);
    
    const totalValue = totalDistributions + finalNav;
    const moic = totalCalls > 0 ? totalValue / totalCalls : 0;
    const tvpi = moic; // Same as MOIC for projected scenarios
    const dpi = totalCalls > 0 ? totalDistributions / totalCalls : 0;

    // Calculate peak outstanding
    let cumulativeNet = 0;
    let peakOutstanding = 0;
    cashFlowProjections.forEach(p => {
      cumulativeNet += p.netCashFlow;
      peakOutstanding = Math.min(peakOutstanding, cumulativeNet);
    });

    // Calculate payback period
    const paybackPeriod = this.calculatePaybackPeriodFromProjections(cashFlowProjections);

    return {
      irr,
      moic,
      tvpi,
      dpi,
      peakOutstanding: Math.abs(peakOutstanding),
      paybackPeriod
    };
  }

  /**
   * Perform risk analysis using Monte Carlo methods
   */
  private performRiskAnalysis(
    totalCommitments: number,
    assumptions: ScenarioAssumptions,
    parameters: MonteCarloParameters
  ): ScenarioResult['riskMetrics'] {
    const monteCarloResult = this.simulate(totalCommitments, assumptions, parameters);

    const irrValues = monteCarloResult.results.map(r => r.irr).sort((a, b) => a - b);
    
    return {
      probability95thPercentile: this.getPercentile(irrValues, 95),
      probability75thPercentile: this.getPercentile(irrValues, 75),
      probability25thPercentile: this.getPercentile(irrValues, 25),
      probability5thPercentile: this.getPercentile(irrValues, 5),
      expectedValue: this.calculateMean(irrValues),
      standardDeviation: this.calculateStandardDeviation(irrValues)
    };
  }

  /**
   * Perform sensitivity analysis
   */
  private performSensitivityAnalysis(
    totalCommitments: number,
    baseAssumptions: ScenarioAssumptions,
    baseMetrics: ScenarioResult['projectedMetrics']
  ): ScenarioResult['sensitivityAnalysis'] {
    const variables = [
      'deploymentSchedule.finalDeploymentRate',
      'exitAssumptions.averageHoldingPeriod',
      'exitAssumptions.exitMultiples.percentile50',
      'marketConditions.baseIRR',
      'feeAssumptions.managementFeeRate'
    ];

    const baseIrr = this.projectScenario(
      totalCommitments,
      baseAssumptions,
      this.createRng(DEFAULT_PROJECTION_SEED)
    ).projectedMetrics.irr;

    return variables.map(variable => {
      const impact10 = this.calculateVariableImpact(totalCommitments, baseAssumptions, variable, 0.1, baseIrr);
      const impact25 = this.calculateVariableImpact(totalCommitments, baseAssumptions, variable, 0.25, baseIrr);

      const elasticity = impact10 !== 0 && baseMetrics.irr !== 0 ? (impact10 / baseMetrics.irr) / 0.1 : 0;

      return {
        variable,
        baseValue: this.getNestedValue(baseAssumptions, variable),
        impact10Percent: impact10,
        impact25Percent: impact25,
        elasticity
      };
    });
  }

  // Helper methods for calculations

  private calculateMonthlyCapitalCall(
    totalCommitments: number,
    month: number,
    deploymentSchedule?: ScenarioAssumptions['deploymentSchedule']
  ): number {
    if (!deploymentSchedule) return 0;

    const { totalDeploymentMonths, deploymentCurve, finalDeploymentRate } = deploymentSchedule;
    
    if (month > totalDeploymentMonths) return 0;

    const totalToDeploy = totalCommitments * finalDeploymentRate;
    const deploymentRatio = month / totalDeploymentMonths;

    let curveMultiplier = 1;
    switch (deploymentCurve) {
      case 'front_loaded':
        curveMultiplier = 2 * (1 - deploymentRatio);
        break;
      case 'back_loaded':
        curveMultiplier = 2 * deploymentRatio;
        break;
      case 'bell_curve':
        curveMultiplier = 4 * deploymentRatio * (1 - deploymentRatio);
        break;
      default: // linear
        curveMultiplier = 1;
    }

    return (totalToDeploy / totalDeploymentMonths) * curveMultiplier;
  }

  private calculateMonthlyDistribution(
    _totalCommitments: number,
    _cumulativeCalls: number,
    month: number,
    exitAssumptions: ScenarioAssumptions['exitAssumptions'] | undefined,
    _marketConditions: ScenarioAssumptions['marketConditions'] | undefined,
    rng: Rng
  ): number {
    if (!exitAssumptions || month < 24) return 0; // No distributions in first 2 years

    const holdingPeriodMonths = exitAssumptions.averageHoldingPeriod * 12;
    const distributionStartMonth = holdingPeriodMonths * 0.6; // Start distributing at 60% of holding period

    if (month < distributionStartMonth) return 0;

    const _exitMultiple = exitAssumptions.exitMultiples.percentile50;
    // const _totalDistributions = cumulativeCalls * exitMultiple;
    
    // Apply market conditions
    let marketAdjustment = 1;
    if (_marketConditions) {
      marketAdjustment = 1 + (rng() - 0.5) * _marketConditions.volatility;
    }

    // const distributionPeriodMonths = holdingPeriodMonths * 0.8; // Distribute over 80% of holding period
    // const monthlyDistribution = totalDistributions / distributionPeriodMonths * marketAdjustment;

    return Math.max(0, _cumulativeCalls * _exitMultiple * marketAdjustment * 0.1); // 10% per month during distribution period
  }

  private calculateNAV(
    cumulativeCalls: number,
    cumulativeDistributions: number,
    month: number,
    exitAssumptions?: ScenarioAssumptions['exitAssumptions'],
    _marketConditions?: ScenarioAssumptions['marketConditions']
  ): number {
    if (!exitAssumptions) return 0;

    const unrealizedMultiple = exitAssumptions.exitMultiples.percentile50 * 0.8; // 80% of expected exit multiple
    const unrealizedValue = cumulativeCalls * unrealizedMultiple - cumulativeDistributions;

    // Apply time decay as investments mature
    const timeDecayFactor = Math.max(0.1, 1 - (month / (15 * 12))); // Decay over 15 years

    return Math.max(0, unrealizedValue * timeDecayFactor);
  }

  private calculateIRRFromProjections(projections: any[]): number {
    const cashFlows = projections.map((p, index) => ({
      period: index,
      amount: p.netCashFlow
    }));

    // Add final NAV as terminal cash flow
    if (projections.length > 0) {
      const lastProjection = projections[projections.length - 1];
      cashFlows[cashFlows.length - 1].amount += lastProjection.nav;
    }

    return this.calculateIRRFromCashFlows(cashFlows);
  }

  private calculateIRRFromCashFlows(cashFlows: Array<{ period: number; amount: number }>): number {
    // Simplified IRR calculation using trial and error
    let rate = 0.1;
    let iteration = 0;
    const maxIterations = 100;
    const tolerance = 1e-6;

    while (iteration < maxIterations) {
      const npv = cashFlows.reduce((sum, cf) => 
        sum + cf.amount / Math.pow(1 + rate, cf.period / 12), 0
      );

      if (Math.abs(npv) < tolerance) break;

      const derivative = cashFlows.reduce((sum, cf) => 
        sum - (cf.period / 12 * cf.amount) / Math.pow(1 + rate, cf.period / 12 + 1), 0
      );

      if (derivative === 0) break;

      rate = rate - npv / derivative;
      iteration++;
    }

    return isNaN(rate) || !isFinite(rate) ? 0 : rate;
  }

  private calculatePaybackPeriodFromProjections(projections: any[]): number {
    let cumulativeNet = 0;
    
    for (let i = 0; i < projections.length; i++) {
      cumulativeNet += projections[i].netCashFlow;
      if (cumulativeNet >= 0) {
        return i / 12; // Convert months to years
      }
    }
    
    return -1; // No payback achieved
  }

  // Statistical helper methods
  private calculateMean(values: number[]): number {
    if (values.length === 0) return 0;
    return values.reduce((sum, val) => sum + val, 0) / values.length;
  }

  private calculateVariance(values: number[]): number {
    const mean = this.calculateMean(values);
    const squaredDiffs = values.map(val => Math.pow(val - mean, 2));
    return this.calculateMean(squaredDiffs);
  }

  private calculateStandardDeviation(values: number[]): number {
    return Math.sqrt(this.calculateVariance(values));
  }

  private getPercentile(sortedValues: number[], percentile: number): number {
    if (sortedValues.length === 0) return 0;
    const index = Math.ceil((percentile / 100) * sortedValues.length) - 1;
    return sortedValues[Math.max(0, Math.min(index, sortedValues.length - 1))];
  }

  private generateScenarioId(fundId: string, scenarioName: string): string {
    const timestamp = Date.now();
    return `${fundId}_${scenarioName.replace(/\s+/g, '_')}_${timestamp}`;
  }

  private generateRandomAssumptions(baseAssumptions: ScenarioAssumptions, rng: Rng): ScenarioAssumptions {
    // Create variations within reasonable bounds
    const randomAssumptions = JSON.parse(JSON.stringify(baseAssumptions));
    
    // Add random variations (simplified)
    if (randomAssumptions.marketConditions) {
      randomAssumptions.marketConditions.baseIRR *= (0.8 + rng() * 0.4); // ±20% variation
    }
    
    return randomAssumptions;
  }

  private calculateMonteCarloStatistics(results: any[], confidenceIntervals: number[]): any {
    const irrValues = results.map(r => r.irr).sort((a, b) => a - b);
    const moicValues = results.map(r => r.moic).sort((a, b) => a - b);
    const navValues = results.map(r => r.finalNav).sort((a, b) => a - b);

    const mean = {
      irr: this.calculateMean(irrValues),
      moic: this.calculateMean(moicValues),
      finalNav: this.calculateMean(navValues)
    };

    const median = {
      irr: this.getPercentile(irrValues, 50),
      moic: this.getPercentile(moicValues, 50),
      finalNav: this.getPercentile(navValues, 50)
    };

    const percentiles = confidenceIntervals.map(p => ({
      percentile: p,
      irr: this.getPercentile(irrValues, p),
      moic: this.getPercentile(moicValues, p),
      finalNav: this.getPercentile(navValues, p)
    }));

    const probability = {
      positiveIRR: irrValues.filter(irr => irr > 0).length / irrValues.length,
      exceedsTargetIRR: irrValues.filter(irr => irr > 0.15).length / irrValues.length, // 15% target
      totalLoss: moicValues.filter(moic => moic < 0.1).length / moicValues.length
    };

    return {
      mean,
      median,
      percentiles,
      probability
    };
  }

  private calculatePortfolioMetrics(funds: any[], _correlationMatrix?: number[][]): any {
    const weightedIRR = funds.reduce((sum, fund) => 
      sum + fund.scenario.projectedMetrics.irr * fund.allocation, 0
    );

    // Simplified correlation and diversification calculations
    const diversificationBenefit = 0.05; // 5% benefit from diversification
    const correlationRisk = 0.02; // 2% correlation risk
    const concentrationRisk = this.calculateConcentrationRisk(funds);

    return {
      weightedIRR,
      diversificationBenefit,
      correlationRisk,
      concentrationRisk
    };
  }

  private calculateConcentrationRisk(funds: any[]): number {
    const allocations = funds.map(f => f.allocation);
    const herfindahlIndex = allocations.reduce((sum, allocation) => 
      sum + allocation * allocation, 0
    );
    
    return herfindahlIndex; // Higher values indicate more concentration
  }

  private calculateDownsideRisk(scenario: ScenarioResult): number {
    // Simplified downside risk calculation
    const targetReturn = 0.08; // 8% target
    const actualReturn = scenario.projectedMetrics.irr;
    return Math.max(0, targetReturn - actualReturn);
  }

  private calculateMaxDrawdown(cashFlowProjections: any[]): number {
    let peak = 0;
    let maxDrawdown = 0;
    let cumulative = 0;

    cashFlowProjections.forEach(projection => {
      cumulative += projection.netCashFlow;
      peak = Math.max(peak, cumulative);
      const drawdown = (peak - cumulative) / Math.max(peak, 1);
      maxDrawdown = Math.max(maxDrawdown, drawdown);
    });

    return maxDrawdown;
  }

  private calculateRecoveryTime(cashFlowProjections: any[]): number {
    // Simplified recovery time calculation
    let inDrawdown = false;
    let drawdownStart = 0;
    let cumulative = 0;

    for (let i = 0; i < cashFlowProjections.length; i++) {
      cumulative += cashFlowProjections[i].netCashFlow;
      
      if (!inDrawdown && cumulative < 0) {
        inDrawdown = true;
        drawdownStart = i;
      } else if (inDrawdown && cumulative >= 0) {
        return i - drawdownStart; // Recovery time in months
      }
    }

    return -1; // No recovery
  }

  private mergeAssumptions(
    base: ScenarioAssumptions, 
    adjustments: Partial<ScenarioAssumptions>
  ): ScenarioAssumptions {
    return {
      ...base,
      ...adjustments,
      deploymentSchedule: {
        totalDeploymentMonths: 60,
        deploymentCurve: 'linear' as const,
        finalDeploymentRate: 0.8,
        ...base.deploymentSchedule,
        ...adjustments.deploymentSchedule
      },
      exitAssumptions: {
        averageHoldingPeriod: 5,
        exitMultiples: { percentile25: 1.5, percentile50: 2.5, percentile75: 4.0 },
        exitTiming: 'linear' as const,
        ...base.exitAssumptions,
        ...adjustments.exitAssumptions
      },
      marketConditions: {
        baseIRR: 0.15,
        volatility: 0.2,
        marketCorrectionProbability: 0.3,
        marketCorrectionImpact: -0.25,
        ...base.marketConditions,
        ...adjustments.marketConditions
      },
      feeAssumptions: {
        managementFeeRate: 0.02,
        carriedInterestRate: 0.2,
        preferredReturnRate: 0.08,
        catchupPercentage: 1.0,
        ...base.feeAssumptions,
        ...adjustments.feeAssumptions
      }
    };
  }

  private calculateVariableImpact(
    totalCommitments: number,
    baseAssumptions: ScenarioAssumptions,
    variable: string,
    adjustment: number,
    baseIrr: number
  ): number {
    const adjustedAssumptions = JSON.parse(JSON.stringify(baseAssumptions));
    const currentValue = this.getNestedValue(adjustedAssumptions, variable);
    if (typeof currentValue !== 'number' || !isFinite(currentValue)) return 0;
    this.setNestedValue(adjustedAssumptions, variable, currentValue * (1 + adjustment));

    // Same seed as the base projection so the difference reflects the variable, not noise
    const { projectedMetrics } = this.projectScenario(
      totalCommitments,
      adjustedAssumptions,
      this.createRng(DEFAULT_PROJECTION_SEED)
    );

    return projectedMetrics.irr - baseIrr;
  }

  private getNestedValue(obj: any, path: string): any {
    return path.split('.').reduce((current, key) => current?.[key], obj);
  }

  private setNestedValue(obj: any, path: string, value: any): void {
    const keys = path.split('.');
    const lastKey = keys.pop()!;
    const target = keys.reduce((current, key) => {
      if (!current[key]) current[key] = {};
      return current[key];
    }, obj);
    target[lastKey] = value;
  }

  /**
   * Local seeded PRNG (mulberry32). Never touches the global Math.random.
   */
  private createRng(seed: number): Rng {
    let state = (Math.floor(Number(seed)) || 0) >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  private async loadTotalCommitments(fundId: string): Promise<number> {
    if (fundId === undefined || fundId === null || String(fundId).trim() === '') {
      throw new AppError('Fund ID is required', 400);
    }
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    const commitments = await Commitment.findAll({
      where: { fundId, status: 'active' }
    });

    return commitments.reduce((sum, c) => sum + (parseFloat(c.commitmentAmount as any) || 0), 0);
  }

  private normalizeMonteCarloParameters(parameters: Partial<MonteCarloParameters> | undefined): MonteCarloParameters {
    const params = parameters && typeof parameters === 'object' ? parameters : {};

    let simulations = DEFAULT_SIMULATIONS;
    if (params.simulations !== undefined && params.simulations !== null) {
      const n = Number(params.simulations);
      if (!Number.isInteger(n) || n < 1 || n > MAX_SIMULATIONS) {
        throw new AppError(`simulations must be an integer between 1 and ${MAX_SIMULATIONS}`, 400);
      }
      simulations = n;
    }

    let confidenceIntervals = DEFAULT_CONFIDENCE_INTERVALS;
    if (params.confidenceIntervals !== undefined && params.confidenceIntervals !== null) {
      if (
        !Array.isArray(params.confidenceIntervals) ||
        params.confidenceIntervals.some(p => typeof p !== 'number' || !isFinite(p) || p < 0 || p > 100)
      ) {
        throw new AppError('confidenceIntervals must be an array of numbers between 0 and 100', 400);
      }
      confidenceIntervals = params.confidenceIntervals;
    }

    let randomSeed: number | undefined;
    if (params.randomSeed !== undefined && params.randomSeed !== null) {
      const seed = Number(params.randomSeed);
      if (!isFinite(seed)) {
        throw new AppError('randomSeed must be a number', 400);
      }
      randomSeed = seed;
    }

    return { simulations, confidenceIntervals, randomSeed, correlationMatrix: params.correlationMatrix };
  }

  /**
   * Fill in missing assumption blocks with sensible defaults and reject unusable values.
   */
  private normalizeAssumptions(assumptions: ScenarioAssumptions | undefined): ScenarioAssumptions {
    if (assumptions !== undefined && (assumptions === null || typeof assumptions !== 'object' || Array.isArray(assumptions))) {
      throw new AppError('assumptions must be an object', 400);
    }
    const merged = this.mergeAssumptions(assumptions || {}, {});
    const schedule = merged.deploymentSchedule!;
    const exit = merged.exitAssumptions!;

    const months = Number(schedule.totalDeploymentMonths);
    if (!isFinite(months) || months <= 0) {
      throw new AppError('deploymentSchedule.totalDeploymentMonths must be a positive number', 400);
    }
    const rate = Number(schedule.finalDeploymentRate);
    if (!isFinite(rate) || rate < 0) {
      throw new AppError('deploymentSchedule.finalDeploymentRate must be a non-negative number', 400);
    }
    const holding = Number(exit.averageHoldingPeriod);
    if (!isFinite(holding) || holding <= 0) {
      throw new AppError('exitAssumptions.averageHoldingPeriod must be a positive number', 400);
    }
    const multiples = Object.assign(
      { percentile25: 1.5, percentile50: 2.5, percentile75: 4.0 },
      exit.exitMultiples || {}
    );
    if (!isFinite(Number(multiples.percentile50))) {
      throw new AppError('exitAssumptions.exitMultiples.percentile50 must be a number', 400);
    }

    return {
      ...merged,
      deploymentSchedule: { ...schedule, totalDeploymentMonths: months, finalDeploymentRate: rate },
      exitAssumptions: { ...exit, averageHoldingPeriod: holding, exitMultiples: multiples }
    };
  }
}

export default new HypotheticalScenarioService();