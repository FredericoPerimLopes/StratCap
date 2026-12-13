import { Op } from 'sequelize';
import { 
  Fund,
  Commitment,
  Transaction,
  Investment,
  InvestorEntity,
  InvestmentValuation
} from '../models';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import { Decimal } from 'decimal.js';
import FeeCalculation from '../models/FeeCalculation';
import { AppError } from '../middleware/errorHandler';

interface IRRData {
  date: Date;
  cashFlow: number;
}

export interface DatedCashFlow {
  date: Date | string;
  amount: Decimal.Value;
}

/** High-precision Decimal constructor so IRR math does not mutate the global Decimal config. */
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });
type Dec = InstanceType<typeof D>;
const MS_PER_YEAR = 1000 * 60 * 60 * 24 * 365.25;

/**
 * XIRR on actual days / 365.25 using Decimal.js.
 *
 * Bracketed Newton-Raphson: finds a rate interval where NPV changes sign, then takes
 * Newton steps and falls back to bisection whenever a step leaves the bracket or stalls.
 * Returns null when there is no sign change (no IRR exists) or it cannot converge.
 */
export function xirr(cashFlows: DatedCashFlow[], options: { tolerance?: number; maxIterations?: number } = {}): Decimal | null {
  const flows = cashFlows
    .map(cf => ({ time: new Date(cf.date).getTime(), amount: new D(cf.amount as any) }))
    .filter(cf => !isNaN(cf.time) && cf.amount.isFinite() && !cf.amount.isZero())
    .sort((a, b) => a.time - b.time);
  if (flows.length < 2) return null;
  if (!flows.some(f => f.amount.gt(0)) || !flows.some(f => f.amount.lt(0))) return null;

  const t0 = flows[0].time;
  const terms = flows.map(f => ({ amount: f.amount, years: new D(f.time - t0).div(MS_PER_YEAR) }));
  const tolerance = new D(options.tolerance ?? 1e-10);
  const maxIterations = options.maxIterations ?? 200;

  const npv = (rate: Dec): Dec => {
    const base = rate.plus(1);
    return terms.reduce((sum, t) => sum.plus(t.amount.div(base.pow(t.years))), new D(0));
  };
  const dnpv = (rate: Dec): Dec => {
    const base = rate.plus(1);
    return terms.reduce(
      (sum, t) => sum.minus(t.years.times(t.amount).div(base.pow(t.years.plus(1)))),
      new D(0)
    );
  };

  // Find a bracket [lo, hi] with a sign change. Scan upward from just above -100%.
  const candidates = [-0.9999, -0.99, -0.95, -0.9, -0.75, -0.5, -0.25, 0, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100, 1000, 10000];
  let lo: Dec | null = null;
  let hi: Dec | null = null;
  let fLo: Dec | null = null;
  let prevRate = new D(candidates[0]);
  let prevNpv = npv(prevRate);
  if (prevNpv.isZero()) return new Decimal(prevRate.toString());
  for (let i = 1; i < candidates.length; i++) {
    const rate = new D(candidates[i]);
    const value = npv(rate);
    if (value.isZero()) return new Decimal(rate.toString());
    if (value.isFinite() && prevNpv.isFinite() && value.isNeg() !== prevNpv.isNeg()) {
      lo = prevRate;
      hi = rate;
      fLo = prevNpv;
      // Prefer the bracket nearest 0% (a conventional IRR) when several exist.
      if (rate.gte(0)) break;
    }
    prevRate = rate;
    prevNpv = value;
  }
  if (!lo || !hi || !fLo) return null;

  let rate = lo.plus(hi).div(2);
  for (let i = 0; i < maxIterations; i++) {
    const f = npv(rate);
    if (f.abs().lt(tolerance)) break;

    // Shrink the bracket around the root.
    if (f.isNeg() === fLo.isNeg()) {
      lo = rate;
      fLo = f;
    } else {
      hi = rate;
    }

    const derivative = dnpv(rate);
    let next = derivative.isZero() ? null : rate.minus(f.div(derivative));
    if (!next || !next.isFinite() || next.lte(lo) || next.gte(hi)) {
      next = lo.plus(hi).div(2); // bisection fallback
    }
    if (next.minus(rate).abs().lt(tolerance)) {
      rate = next;
      break;
    }
    rate = next;
  }

  return rate.isFinite() ? new Decimal(rate.toSignificantDigits(20).toString()) : null;
}

/** Numeric convenience wrapper: XIRR as a JS number (0 when it does not exist). */
export function calculateXIRR(cashFlows: DatedCashFlow[]): number {
  const rate = xirr(cashFlows);
  return rate ? rate.toNumber() : 0;
}

interface PerformanceMetrics {
  /** Net IRR (LP perspective, net of management fees). Kept as `irr` for existing callers. */
  irr: number;
  /** Gross IRR: portfolio investment cash flows before fund-level fees. */
  grossIrr?: number;
  /** Net IRR: LP cash flows with NAV net of posted, unpaid management fees. */
  netIrr?: number;
  /** Posted / paid management fees considered in the net figures. */
  managementFees?: number;
  moic: number; // Multiple of Invested Capital
  tvpi: number; // Total Value to Paid-In
  dpi: number;  // Distributed to Paid-In
  rvpi: number; // Residual Value to Paid-In
  pme: number;  // Public Market Equivalent
  calledPercentage: number;
  distributedPercentage: number;
  nav: number;  // Net Asset Value
}

interface BenchmarkComparison {
  fundMetrics: PerformanceMetrics;
  benchmarkMetrics: PerformanceMetrics;
  outperformance: number;
  quartileRanking: number;
}

export class PerformanceAnalyticsService {

  /**
   * Calculate comprehensive performance metrics for a fund
   */
  async calculateFundPerformance(
    fundId: string,
    asOfDate?: Date,
    includeUnrealized?: boolean
  ): Promise<PerformanceMetrics> {
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    const commitments = await Commitment.findAll({
      where: { fundId, status: 'active' }
    });

    const transactionWhere: any = { fundId };
    if (asOfDate) {
      transactionWhere.transactionDate = { [Op.lte]: asOfDate };
    }

    const ledger = await Transaction.findAll({
      where: transactionWhere,
      order: [['transactionDate', 'asc']]
    });
    // Ledger rows first; paid allocations fill in when no call/distribution rows exist.
    const transactions = await this.withAllocationFallback(fundId, ledger, asOfDate);

    const totalCommitments = commitments.reduce((sum, c) => 
      sum + parseFloat(c.commitmentAmount), 0
    );

    // Calculate basic metrics (NAV = actual investment valuations, unless explicitly excluded)
    const { totalCalled, totalDistributed, nav } = await this.calculateBasicMetrics(
      transactions, 
      includeUnrealized !== false,
      fundId,
      asOfDate
    );

    // Gross vs net IRR, marked to the current portfolio NAV
    const irrs = await this.calculateGrossAndNetIrr(fundId, transactions, nav, asOfDate);
    const cashFlows = this.prepareCashFlowsForIRR(transactions, asOfDate, nav);

    const metrics: PerformanceMetrics = {
      irr: irrs.netIrr,
      grossIrr: irrs.grossIrr,
      netIrr: irrs.netIrr,
      managementFees: irrs.managementFees,
      moic: totalCalled > 0 ? (totalDistributed + nav) / totalCalled : 0,
      tvpi: totalCalled > 0 ? (totalDistributed + nav) / totalCalled : 0,
      dpi: totalCalled > 0 ? totalDistributed / totalCalled : 0,
      rvpi: totalCalled > 0 ? nav / totalCalled : 0,
      pme: await this.calculatePME(cashFlows, asOfDate),
      calledPercentage: totalCommitments > 0 ? (totalCalled / totalCommitments) * 100 : 0,
      distributedPercentage: totalCommitments > 0 ? (totalDistributed / totalCommitments) * 100 : 0,
      nav
    };

    return metrics;
  }

  /**
   * Calculate performance metrics for a specific investor's portfolio
   */
  async calculateInvestorPerformance(
    investorId: string,
    fundId?: string,
    asOfDate?: Date
  ): Promise<PerformanceMetrics> {
    const investor = await InvestorEntity.findByPk(investorId);
    if (!investor) {
      throw new AppError('Investor not found', 404);
    }
    if (fundId && !(await Fund.findByPk(fundId))) {
      throw new AppError('Fund not found', 404);
    }

    const whereClause: any = { investorEntityId: investorId, status: 'active' };
    if (fundId) {
      whereClause.fundId = fundId;
    }

    const commitments = await Commitment.findAll({
      where: whereClause
    });

    if (commitments.length === 0) {
      throw new AppError('No active commitments found for investor', 404);
    }

    const commitmentIds = commitments.map(c => c.id);
    const transactionWhere: any = { commitmentId: { [Op.in]: commitmentIds } };
    if (asOfDate) {
      transactionWhere.transactionDate = { [Op.lte]: asOfDate };
    }

    const transactions = await Transaction.findAll({
      where: transactionWhere,
      order: [['transactionDate', 'asc']]
    });

    const totalCommitments = commitments.reduce((sum, c) => 
      sum + parseFloat(c.commitmentAmount), 0
    );

    const { totalCalled, totalDistributed } = await this.calculateBasicMetrics(
      transactions,
      false,
      null,
      asOfDate
    );
    // Investor NAV = share of each fund's actual NAV, pro-rata to the investor's called capital
    const nav = await this.calculateInvestorNav(commitments, asOfDate);
    const cashFlows = this.prepareCashFlowsForIRR(transactions, asOfDate, nav);

    const netIrr = calculateXIRR(cashFlows.map(cf => ({ date: cf.date, amount: cf.cashFlow })));
    return {
      irr: netIrr,
      netIrr,
      moic: totalCalled > 0 ? (totalDistributed + nav) / totalCalled : 0,
      tvpi: totalCalled > 0 ? (totalDistributed + nav) / totalCalled : 0,
      dpi: totalCalled > 0 ? totalDistributed / totalCalled : 0,
      rvpi: totalCalled > 0 ? nav / totalCalled : 0,
      pme: await this.calculatePME(cashFlows, asOfDate),
      calledPercentage: totalCommitments > 0 ? (totalCalled / totalCommitments) * 100 : 0,
      distributedPercentage: totalCommitments > 0 ? (totalDistributed / totalCommitments) * 100 : 0,
      nav
    };
  }

  /**
   * Calculate time-weighted returns for performance attribution
   */
  async calculateTimeWeightedReturns(
    fundId: string,
    startDate: Date,
    endDate: Date,
    frequency: 'daily' | 'monthly' | 'quarterly' = 'monthly'
  ): Promise<Array<{ date: Date; return: number; cumulativeReturn: number }>> {
    const transactions = await Transaction.findAll({
      where: {
        fundId,
        transactionDate: { [Op.between]: [startDate, endDate] }
      },
      order: [['transactionDate', 'asc']]
    });

    // Group transactions by period
    const periods = this.groupTransactionsByPeriod(transactions, frequency);
    const returns: Array<{ date: Date; return: number; cumulativeReturn: number }> = [];
    let cumulativeReturn = 1;

    for (const [date, periodTransactions] of periods) {
      const periodReturn = this.calculatePeriodReturn(periodTransactions);
      cumulativeReturn *= (1 + periodReturn);
      
      returns.push({
        date,
        return: periodReturn,
        cumulativeReturn: cumulativeReturn - 1
      });
    }

    return returns;
  }

  /**
   * Compare fund performance against benchmarks
   */
  async compareToBenchmark(
    fundId: string,
    benchmarkType: 'sp500' | 'nasdaq' | 'custom',
    _benchmarkData?: number[],
    asOfDate?: Date
  ): Promise<BenchmarkComparison> {
    const fundMetrics = await this.calculateFundPerformance(fundId, asOfDate);
    
    // For now, return mock benchmark data
    // In production, this would integrate with market data providers
    const benchmarkMetrics: PerformanceMetrics = {
      irr: 0.08, // 8% benchmark IRR
      moic: 1.5,
      tvpi: 1.5,
      dpi: 1.2,
      rvpi: 0.3,
      pme: 1.0,
      calledPercentage: 100,
      distributedPercentage: 80,
      nav: 0
    };

    const outperformance = fundMetrics.irr - benchmarkMetrics.irr;
    const quartileRanking = this.calculateQuartileRanking(fundMetrics.irr, benchmarkType);

    return {
      fundMetrics,
      benchmarkMetrics,
      outperformance,
      quartileRanking
    };
  }

  /**
   * Calculate rolling performance metrics
   */
  async calculateRollingPerformance(
    fundId: string,
    windowMonths: number = 12,
    asOfDate?: Date
  ): Promise<Array<{ date: Date; metrics: PerformanceMetrics }>> {
    const endDate = asOfDate || new Date();
    const results: Array<{ date: Date; metrics: PerformanceMetrics }> = [];

    // Calculate performance for each rolling window
    for (let i = 0; i <= 36; i += 3) { // Quarterly rolling windows for 3 years
      const windowEndDate = new Date(endDate);
      windowEndDate.setMonth(windowEndDate.getMonth() - i);
      
      const windowStartDate = new Date(windowEndDate);
      windowStartDate.setMonth(windowStartDate.getMonth() - windowMonths);

      try {
        const metrics = await this.calculateFundPerformance(fundId, windowEndDate);
        results.push({
          date: windowEndDate,
          metrics
        });
      } catch (error) {
        // Skip periods with insufficient data
        continue;
      }
    }

    return results.reverse();
  }

  /**
   * Prepare cash flows for IRR calculation
   */
  private prepareCashFlowsForIRR(
    transactions: any[],
    asOfDate?: Date,
    terminalNav: number = 0
  ): IRRData[] {
    const cashFlows: IRRData[] = [];
    
    transactions.forEach(transaction => {
      const amount = parseFloat(transaction.amount);
      let cashFlow = 0;

      switch (transaction.transactionType) {
        case 'capital_call':
          cashFlow = -amount; // Outflow
          break;
        case 'distribution':
          cashFlow = amount; // Inflow
          break;
      }

      if (cashFlow !== 0) {
        cashFlows.push({
          date: transaction.transactionDate,
          cashFlow
        });
      }
    });

    // Add current NAV as the terminal (unrealized) cash flow
    if (cashFlows.length > 0 && terminalNav > 0) {
      cashFlows.push({
        date: asOfDate || new Date(),
        cashFlow: terminalNav
      });
    }

    return cashFlows.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  }

  /**
   * Calculate basic financial metrics
   */
  private async calculateBasicMetrics(
    transactions: any[],
    includeUnrealized: boolean,
    fundId?: string | null,
    asOfDate?: Date
  ): Promise<{ totalCalled: number; totalDistributed: number; nav: number }> {
    // Sum with Decimal to avoid float drift across many transactions.
    let called = new Decimal(0);
    let distributed = new Decimal(0);
    transactions.forEach(transaction => {
      const amount = new Decimal(transaction.amount || 0);
      if (transaction.transactionType === 'capital_call') called = called.plus(amount);
      else if (transaction.transactionType === 'distribution') distributed = distributed.plus(amount);
    });
    const metrics = { totalCalled: called.toNumber(), totalDistributed: distributed.toNumber() };

    // NAV = sum of actual investment valuations (0 when there are no investments)
    let nav = 0;
    if (includeUnrealized && fundId) {
      const navByFund = await this.getFundNavs([fundId], asOfDate);
      nav = navByFund.get(String(fundId)) || 0;
    }

    return {
      ...metrics,
      nav
    };
  }

  /**
   * Fund NAV per fund: the sum of each investment's value.
   *
   * Without asOfDate (or asOfDate today/in the future) this is Investment.currentValue for
   * active / partially exited investments. For a past asOfDate only investments made on or
   * before it count, valued at their latest InvestmentValuation with valuationDate <= asOfDate
   * (cost before the first mark, zero once exited), so later marks never leak backwards.
   */
  private async getFundNavs(fundIds: Array<string | number>, asOfDate?: Date): Promise<Map<string, number>> {
    const navs = new Map<string, number>();
    if (fundIds.length === 0) return navs;
    const values = await this.getInvestmentValuesAsOf(fundIds, asOfDate);
    const sums = new Map<string, Decimal>();
    values.forEach(({ fundId, value }) => {
      const key = String(fundId);
      sums.set(key, (sums.get(key) || new Decimal(0)).plus(value));
    });
    sums.forEach((value, key) => navs.set(key, value.toNumber()));
    return navs;
  }

  /** True when asOfDate is a historical date (before today), so current marks must not be used. */
  private isHistorical(asOfDate?: Date): asOfDate is Date {
    if (!asOfDate || isNaN(new Date(asOfDate).getTime())) return false;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    return new Date(asOfDate).getTime() < startOfToday.getTime();
  }

  /**
   * Unrealized value of each investment at asOfDate, keyed by investment id.
   */
  private async getInvestmentValuesAsOf(
    fundIds: Array<string | number>,
    asOfDate?: Date
  ): Promise<Map<number, { fundId: number; value: Decimal }>> {
    const result = new Map<number, { fundId: number; value: Decimal }>();

    if (!this.isHistorical(asOfDate)) {
      const where: any = {
        fundId: { [Op.in]: fundIds as any[] },
        status: { [Op.in]: ['active', 'partially_exited'] },
      };
      if (asOfDate) where.investmentDate = { [Op.lte]: asOfDate };
      const investments = await Investment.findAll({ where, attributes: ['id', 'fundId', 'currentValue'] });
      investments.forEach(inv => {
        result.set(inv.id, { fundId: inv.fundId, value: new Decimal(inv.currentValue || 0) });
      });
      return result;
    }

    const investments = await Investment.findAll({
      where: {
        fundId: { [Op.in]: fundIds as any[] },
        investmentDate: { [Op.lte]: asOfDate },
        status: { [Op.ne]: 'written_off' },
      },
      attributes: ['id', 'fundId', 'investmentDate', 'exitDate', 'initialCost', 'status'],
    });
    if (investments.length === 0) return result;

    const asOfDay = asOfDate.toISOString().split('T')[0];
    const valuations = await InvestmentValuation.findAll({
      where: {
        investmentId: { [Op.in]: investments.map(i => i.id) },
        valuationDate: { [Op.lte]: asOfDay },
      },
      attributes: ['investmentId', 'valuationDate', 'fairValue', 'createdAt'],
      order: [['valuationDate', 'ASC'], ['createdAt', 'ASC']],
    });
    const latest = new Map<number, Decimal>();
    valuations.forEach(v => latest.set(v.investmentId, new Decimal(v.fairValue || 0)));

    investments.forEach(inv => {
      const exited = inv.exitDate && new Date(inv.exitDate).getTime() <= asOfDate.getTime()
        && inv.status === 'fully_exited';
      const value = exited
        ? new Decimal(0)
        : latest.get(inv.id) ?? new Decimal(inv.initialCost || 0);
      result.set(inv.id, { fundId: inv.fundId, value });
    });
    return result;
  }

  /**
   * Called capital and distributions come from the Transactions ledger. Payments recorded
   * before the ledger was written (or by paths that do not write it) only exist on the
   * allocations, so when the ledger has no capital_call / distribution rows for the fund,
   * synthesize them from paid allocations dated on or before asOfDate.
   */
  private async withAllocationFallback(fundId: string | number, transactions: any[], asOfDate?: Date): Promise<any[]> {
    const hasCalls = transactions.some(t => t.transactionType === 'capital_call');
    const hasDistributions = transactions.some(t => t.transactionType === 'distribution');
    if (hasCalls && hasDistributions) return transactions;

    const synthetic: any[] = [];
    try {
      if (!hasCalls) {
        const where: any = { fundId, paidDate: { [Op.ne]: null } };
        if (asOfDate) where.paidDate = { [Op.ne]: null, [Op.lte]: asOfDate };
        const allocations = await CapitalAllocation.findAll({
          where,
          attributes: ['id', 'commitmentId', 'capitalActivityId', 'paidAmount', 'paidDate'],
        });
        allocations.forEach(a => {
          const amount = new Decimal(a.paidAmount || 0);
          if (amount.gt(0)) {
            synthetic.push({
              transactionType: 'capital_call',
              amount: amount.toString(),
              transactionDate: a.paidDate,
              commitmentId: a.commitmentId,
              capitalActivityId: a.capitalActivityId,
              synthetic: true,
            });
          }
        });
      }
      if (!hasDistributions) {
        const where: any = { fundId, status: 'paid' };
        if (asOfDate) where.paymentDate = { [Op.lte]: asOfDate };
        const allocations = await DistributionAllocation.findAll({
          where,
          attributes: ['id', 'commitmentId', 'capitalActivityId', 'totalDistribution', 'paymentDate', 'distributionDate'],
        });
        allocations.forEach(a => {
          const amount = new Decimal(a.totalDistribution || 0);
          const date = a.paymentDate || a.distributionDate;
          if (amount.gt(0) && date) {
            synthetic.push({
              transactionType: 'distribution',
              amount: amount.toString(),
              transactionDate: date,
              commitmentId: a.commitmentId,
              capitalActivityId: a.capitalActivityId,
              synthetic: true,
            });
          }
        });
      }
    } catch {
      return transactions;
    }

    if (synthetic.length === 0) return transactions;
    return [...transactions, ...synthetic].sort(
      (a, b) => new Date(a.transactionDate).getTime() - new Date(b.transactionDate).getTime()
    );
  }

  /**
   * Investor NAV: each fund's NAV times the investor's share of that fund's called capital
   */
  private async calculateInvestorNav(commitments: Commitment[], asOfDate?: Date): Promise<number> {
    const fundIds = Array.from(new Set(commitments.map(c => c.fundId)));
    if (fundIds.length === 0) return 0;

    const [navs, fundCommitments] = await Promise.all([
      this.getFundNavs(fundIds, asOfDate),
      Commitment.findAll({
        where: { fundId: { [Op.in]: fundIds }, status: 'active' },
        attributes: ['fundId', 'capitalCalled'],
      }),
    ]);

    const calledByFund = new Map<number, number>();
    fundCommitments.forEach(c => {
      calledByFund.set(c.fundId, (calledByFund.get(c.fundId) || 0) + (parseFloat(c.capitalCalled) || 0));
    });

    return commitments.reduce((sum, c) => {
      const fundCalled = calledByFund.get(c.fundId) || 0;
      const fundNav = navs.get(String(c.fundId)) || 0;
      if (fundCalled <= 0 || fundNav <= 0) return sum;
      return sum + fundNav * ((parseFloat(c.capitalCalled) || 0) / fundCalled);
    }, 0);
  }

  /**
   * Gross and net IRR for a fund.
   *
   * Gross: deal-level cash flows (cost out at investment date, realized proceeds back,
   * current fair value as terminal flow). Falls back to LP flows with management fees
   * added back when the fund has no investments recorded.
   * Net: LP cash flows (calls out, distributions in) with terminal NAV reduced by
   * management fees posted but not yet paid. Falls back to deal flows less all posted /
   * paid management fees when there are no LP transactions.
   */
  async calculateGrossAndNetIrr(
    fundId: string | number,
    transactions: any[],
    nav: number,
    asOfDate?: Date
  ): Promise<{ grossIrr: number; netIrr: number; managementFees: number }> {
    const asOf = asOfDate || new Date();
    const feeWhere: any = { fundId, feeType: 'management', status: { [Op.in]: ['posted', 'paid'] } };
    if (asOfDate) feeWhere.periodEndDate = { [Op.lte]: asOfDate };
    const investmentWhere: any = { fundId, status: { [Op.ne]: 'written_off' } };
    if (asOfDate) investmentWhere.investmentDate = { [Op.lte]: asOfDate };

    const [fees, investments] = await Promise.all([
      FeeCalculation.findAll({ where: feeWhere, attributes: ['periodEndDate', 'netFeeAmount', 'status'] }),
      Investment.findAll({
        where: investmentWhere,
        attributes: ['id', 'investmentDate', 'exitDate', 'initialCost', 'realizedValue', 'currentValue', 'status'],
      }),
    ]);

    const feeFlows: DatedCashFlow[] = fees.map(f => ({ date: f.periodEndDate, amount: new Decimal(f.netFeeAmount || 0) }));
    const totalFees = feeFlows.reduce((sum, f) => sum.plus(f.amount), new Decimal(0));
    const unpaidFees = fees
      .filter(f => f.status === 'posted')
      .reduce((sum, f) => sum.plus(new Decimal(f.netFeeAmount || 0)), new Decimal(0));

    const lpFlows: DatedCashFlow[] = transactions
      .filter(t => t.transactionType === 'capital_call' || t.transactionType === 'distribution')
      .map(t => ({
        date: t.transactionDate,
        amount: t.transactionType === 'capital_call' ? new Decimal(t.amount || 0).neg() : new Decimal(t.amount || 0),
      }));

    // Unrealized value as of the date (historical marks for a past asOfDate).
    const valuesAsOf = await this.getInvestmentValuesAsOf([fundId], asOfDate);
    const historical = this.isHistorical(asOfDate);

    const dealFlows: DatedCashFlow[] = [];
    investments.forEach(inv => {
      dealFlows.push({ date: inv.investmentDate, amount: new Decimal(inv.initialCost || 0).neg() });
      const exitedByAsOf = !inv.exitDate || new Date(inv.exitDate).getTime() <= asOf.getTime();
      const realized = historical && !exitedByAsOf ? new Decimal(0) : new Decimal(inv.realizedValue || 0);
      if (realized.gt(0)) dealFlows.push({ date: inv.exitDate || asOf, amount: realized });
      const unrealized = valuesAsOf.get(inv.id)?.value ?? new Decimal(0);
      if (unrealized.gt(0)) dealFlows.push({ date: asOf, amount: unrealized });
    });

    const navDec = new Decimal(nav || 0);
    let grossFlows: DatedCashFlow[];
    let netFlows: DatedCashFlow[];

    if (dealFlows.length > 0) {
      grossFlows = dealFlows;
    } else {
      // No deals recorded: gross = LP flows with fees added back (fees did not reduce gross returns).
      grossFlows = [...lpFlows, ...feeFlows];
      if (navDec.gt(0)) grossFlows.push({ date: asOf, amount: navDec });
    }

    if (lpFlows.length > 0) {
      netFlows = [...lpFlows];
      const netNav = Decimal.max(navDec.minus(unpaidFees), 0);
      if (netNav.gt(0)) netFlows.push({ date: asOf, amount: netNav });
    } else {
      netFlows = [...dealFlows, ...feeFlows.map(f => ({ date: f.date, amount: new Decimal(f.amount as any).neg() }))];
    }

    return {
      grossIrr: calculateXIRR(grossFlows),
      netIrr: calculateXIRR(netFlows),
      managementFees: totalFees.toNumber(),
    };
  }

  /**
   * Calculate Public Market Equivalent (PME)
   */
  private async calculatePME(cashFlows: IRRData[], _asOfDate?: Date): Promise<number> {
    // Simplified PME calculation
    // In production, this would use actual market index data
    const marketReturn = 0.08; // Assume 8% market return
    
    let pmeNumerator = 0;
    let pmeDenominator = 0;

    cashFlows.forEach(cf => {
      const yearsFromStart = this.calculateYearsBetween(cashFlows[0].date, cf.date);
      const discountFactor = Math.pow(1 + marketReturn, yearsFromStart);

      if (cf.cashFlow > 0) {
        pmeNumerator += cf.cashFlow / discountFactor;
      } else {
        pmeDenominator += Math.abs(cf.cashFlow) / discountFactor;
      }
    });

    return pmeDenominator > 0 ? pmeNumerator / pmeDenominator : 0;
  }

  /**
   * Group transactions by time period
   */
  private groupTransactionsByPeriod(
    transactions: any[],
    frequency: 'daily' | 'monthly' | 'quarterly'
  ): Map<Date, any[]> {
    // Key by timestamp: distinct Date objects for the same period would never match as Map keys
    const byKey = new Map<number, { date: Date; items: any[] }>();

    transactions.forEach(transaction => {
      const periodDate = this.getPeriodDate(new Date(transaction.transactionDate), frequency);
      const key = periodDate.getTime();
      if (!byKey.has(key)) {
        byKey.set(key, { date: periodDate, items: [] });
      }
      byKey.get(key)!.items.push(transaction);
    });

    const groups = new Map<Date, any[]>();
    Array.from(byKey.keys()).sort((a, b) => a - b).forEach(key => {
      const group = byKey.get(key)!;
      groups.set(group.date, group.items);
    });
    return groups;
  }

  /**
   * Calculate return for a specific period
   */
  private calculatePeriodReturn(transactions: any[]): number {
    let inflows = 0;
    let outflows = 0;

    transactions.forEach(transaction => {
      const amount = parseFloat(transaction.amount);
      if (transaction.transactionType === 'distribution') {
        inflows += amount;
      } else if (transaction.transactionType === 'capital_call') {
        outflows += amount;
      }
    });

    return outflows > 0 ? (inflows - outflows) / outflows : 0;
  }

  /**
   * Calculate quartile ranking based on benchmark
   */
  private calculateQuartileRanking(irr: number, benchmarkType: string): number {
    // Simplified quartile calculation
    // In production, this would use peer group data
    const quartileThresholds = {
      sp500: [0.05, 0.08, 0.12, 0.18],
      nasdaq: [0.06, 0.10, 0.15, 0.22],
      custom: [0.05, 0.08, 0.12, 0.18]
    };

    const thresholds = quartileThresholds[benchmarkType as keyof typeof quartileThresholds] || quartileThresholds.custom;
    
    for (let i = 0; i < thresholds.length; i++) {
      if (irr <= thresholds[i]) {
        return i + 1;
      }
    }
    return 1; // Top quartile
  }

  /**
   * Helper method to calculate years between dates
   */
  private calculateYearsBetween(startDate: Date, endDate: Date): number {
    return (new Date(endDate).getTime() - new Date(startDate).getTime()) / (1000 * 60 * 60 * 24 * 365.25);
  }

  /**
   * Get period date for grouping
   */
  private getPeriodDate(date: Date, frequency: 'daily' | 'monthly' | 'quarterly'): Date {
    const periodDate = new Date(date);
    
    switch (frequency) {
      case 'daily':
        return new Date(periodDate.getFullYear(), periodDate.getMonth(), periodDate.getDate());
      case 'monthly':
        return new Date(periodDate.getFullYear(), periodDate.getMonth(), 1);
      case 'quarterly': {
        const quarter = Math.floor(periodDate.getMonth() / 3);
        return new Date(periodDate.getFullYear(), quarter * 3, 1);
      }
      default:
        return periodDate;
    }
  }
}

export default new PerformanceAnalyticsService();