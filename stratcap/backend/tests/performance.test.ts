import { performance } from 'perf_hooks';
import { Decimal } from 'decimal.js';
import WaterfallCalculationService from '../src/services/WaterfallCalculationService';
import DistributionAllocationService from '../src/services/DistributionAllocationService';
import TierAuditService from '../src/services/TierAuditService';
import { computeSeriesMetrics } from '../src/services/HedgeFundService';
import realEstateService, { computeDebtMetrics } from '../src/services/RealEstateService';
import { xirr } from '../src/services/PerformanceAnalyticsService';
import Fund from '../src/models/Fund';
import Commitment from '../src/models/Commitment';
import WaterfallCalculation from '../src/models/WaterfallCalculation';
import WaterfallTier from '../src/models/WaterfallTier';
import sequelize from '../src/db/database';

// Performance smoke tests on mocked models: they guard against accidental O(n^2) regressions in the
// calculation engines, with generous time budgets so they stay stable on slow CI runners.
jest.mock('../src/models/Fund');
jest.mock('../src/models/Commitment');
jest.mock('../src/models/WaterfallCalculation');
jest.mock('../src/models/DistributionEvent');
jest.mock('../src/models/TierAudit');
jest.mock('../src/services/DistributionAllocationService');
jest.mock('../src/services/TierAuditService');
// Stub the model registry so it doesn't wire associations between the auto-mocked model classes.
jest.mock('../src/models', () => ({
  sequelize: { sync: jest.fn(), close: jest.fn() },
  User: {},
}));

type MockedModel = Record<string, jest.Mock>;
const MockedFund = Fund as unknown as MockedModel;
const MockedCommitment = Commitment as unknown as MockedModel;
const MockedWaterfallCalculation = WaterfallCalculation as unknown as MockedModel;

const time = async <T>(fn: () => Promise<T> | T): Promise<{ result: T; ms: number }> => {
  const start = performance.now();
  const result = await fn();
  return { result, ms: performance.now() - start };
};

const commitments = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    fundId: 1,
    investorEntityId: i + 1,
    // Deterministic sizes so results are reproducible.
    commitmentAmount: `${1_000_000 + (i % 50) * 100_000}.00`,
    capitalCalled: `${500_000 + (i % 30) * 50_000}.00`,
    capitalUncalled: '0.00',
    commitmentDate: new Date('2023-01-01'),
    investorEntity: { id: i + 1, entityName: `Investor ${i + 1}` },
  }));

describe('Waterfall calculation performance', () => {
  let service: WaterfallCalculationService;

  beforeEach(() => {
    service = new WaterfallCalculationService();
    jest
      .spyOn(sequelize, 'transaction')
      .mockImplementation((async (cb: (t: unknown) => unknown) => cb({})) as any);
    let tierId = 0;
    jest
      .spyOn(WaterfallTier, 'create')
      .mockImplementation((async (data: Record<string, unknown>) => WaterfallTier.build({ id: ++tierId, ...data } as any)) as any);
    (DistributionAllocationService.prototype.allocateToInvestors as jest.Mock).mockResolvedValue([]);
    (TierAuditService.prototype.generateAuditTrail as jest.Mock).mockResolvedValue([]);

    MockedFund.findByPk.mockResolvedValue({
      id: 1,
      name: 'Performance Test Fund',
      preferredReturnRate: '8.0',
      carriedInterestRate: '20.0',
      managementFeeRate: '2.0',
    });
    MockedWaterfallCalculation.create.mockImplementation((data: Record<string, unknown>) => ({ id: 1, ...data, update: jest.fn() }));
    MockedWaterfallCalculation.findAll.mockResolvedValue([]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const inputs = (amount: string) => ({
    fundId: 1,
    distributionAmount: new Decimal(amount),
    distributionDate: new Date('2024-01-01'),
    calculationType: 'distribution' as const,
    userId: 1,
  });

  it.each([100, 500, 2000])('distributes across %i investors within budget and conserves the total', async (count) => {
    MockedCommitment.findAll.mockResolvedValue(commitments(count));

    const { result, ms } = await time(() => service.calculateWaterfall(inputs('50000000')));

    expect(result.summary.totalDistributed.toString()).toBe('50000000');
    const tierTotal = result.tiers.reduce((sum, t) => sum.plus(t.distributedAmountDecimal), new Decimal(0));
    expect(tierTotal.toString()).toBe('50000000');
    expect(ms).toBeLessThan(5000);
  });

  it('runs concurrent calculations', async () => {
    MockedCommitment.findAll.mockResolvedValue(commitments(200));

    const { result, ms } = await time(() =>
      Promise.all(['10000000', '25000000', '50000000', '75000000', '100000000'].map((a) => service.calculateWaterfall(inputs(a))))
    );

    expect(result.map((r) => r.summary.totalDistributed.toString())).toEqual([
      '10000000',
      '25000000',
      '50000000',
      '75000000',
      '100000000',
    ]);
    expect(ms).toBeLessThan(10000);
  });

  it('handles very large distribution amounts without losing precision', async () => {
    MockedCommitment.findAll.mockResolvedValue(commitments(100));
    const amount = '999999999999.99';
    const result = await service.calculateWaterfall(inputs(amount));
    expect(result.summary.totalDistributed.toString()).toBe(amount);
  });
});

describe('Analytics engine performance', () => {
  it('computes hedge fund series metrics over 10 years of daily NAVs', async () => {
    // Deterministic oscillating series: 2,520 trading days.
    const points = Array.from({ length: 2520 }, (_, i) => ({
      navPerShare: 100 * (1 + 0.0003 * i) * (1 + 0.01 * Math.sin(i / 7)),
      frequency: 'daily' as const,
    }));

    const { result, ms } = await time(() => computeSeriesMetrics(points));

    expect(result.periodCount).toBe(2519);
    expect(result.periodsPerYear).toBe(252);
    expect(Number(result.maxDrawdown)).toBeGreaterThan(0);
    expect(ms).toBeLessThan(5000);
  });

  it('solves XIRR for 40 years of quarterly cash flows', async () => {
    const flows = Array.from({ length: 160 }, (_, i) => ({
      date: new Date(Date.UTC(1990, i * 3, 1)),
      amount: i < 20 ? -1_000_000 : 250_000,
    }));

    const { result, ms } = await time(() => xirr(flows));

    expect(result).not.toBeNull();
    expect(result!.toNumber()).toBeGreaterThan(0);
    expect(ms).toBeLessThan(5000);
  });

  it('computes debt metrics for a property with 1,000 loans', async () => {
    const debts = Array.from({ length: 1000 }, (_, i) => ({
      id: i + 1,
      lender: `Lender ${i}`,
      status: 'active',
      currentBalance: '100000',
      annualDebtService: '8000',
      minDscrCovenant: '1.25',
      maxLtvCovenant: '0.65',
    })) as any[];

    const { result, ms } = await time(() =>
      computeDebtMetrics({ id: 1, name: 'Tower', currentValuation: '200000000', annualNoi: '12000000' } as any, debts)
    );

    expect(result.totalDebt).toBe('100000000.00');
    expect(result.ltv).toBe('0.500000');
    expect(result.dscr).toBe('1.5000');
    expect(result.covenantBreaches).toHaveLength(0);
    expect(ms).toBeLessThan(2000);
  });

  it('runs 500 promote waterfalls', async () => {
    const { result, ms } = await time(async () => {
      let gpTotal = new Decimal(0);
      for (let i = 0; i < 500; i++) {
        const r = await realEstateService.calculatePromoteWaterfall({
          totalProceeds: String(12_000_000 + i * 20_000),
          investedEquity: '10000000',
          holdingPeriodYears: 4,
          catchUpPct: '100',
        });
        gpTotal = gpTotal.plus(r.gpTotal);
      }
      return gpTotal;
    });

    expect(result.gt(0)).toBe(true);
    expect(ms).toBeLessThan(5000);
  });
});

describe('Decimal precision', () => {
  it('keeps exact cents across one million additions', () => {
    let total = new Decimal(0);
    for (let i = 0; i < 1_000_000; i++) total = total.plus('0.01');
    expect(total.toFixed(2)).toBe('10000.00');
  });

  it('keeps precision through chained fee arithmetic', () => {
    const basis = new Decimal('123456789.123456789');
    const fee = basis.times('0.0175').times(91).div(365);
    expect(fee.times(365).div(91).div('0.0175').toDecimalPlaces(9).toString()).toBe('123456789.123456789');
  });
});
