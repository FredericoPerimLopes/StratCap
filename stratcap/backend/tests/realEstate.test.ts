import { Decimal } from 'decimal.js';
import realEstateService, {
  computeAnnualDebtService,
  computeCapRate,
  computeDebtMetrics,
  computeNoi,
} from '../src/services/RealEstateService';
import { AppError } from '../src/middleware/errorHandler';
import Fund from '../src/models/Fund';
import RealEstateProperty from '../src/models/RealEstateProperty';

// Pure unit suite: every model read below is stubbed with jest.spyOn, so no Postgres connection is opened.

// Stub the model registry: tests/setup.ts only touches it under RUN_DB_TESTS=true, and this suite must
// stay DB-free even then.
jest.mock('../src/models', () => ({ sequelize: { sync: jest.fn(), close: jest.fn() }, User: {} }));

const expectAppError = async (promise: Promise<unknown>, statusCode: number, message?: RegExp) => {
  const error = await promise.then(
    () => {
      throw new Error('expected the call to reject');
    },
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).statusCode).toBe(statusCode);
  if (message) expect((error as AppError).message).toMatch(message);
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('computeNoi', () => {
  it('subtracts operating expenses from gross potential rent', () => {
    expect(computeNoi('1500000', '600000').toFixed(2)).toBe('900000.00');
  });

  it('never returns a negative NOI', () => {
    expect(computeNoi(100, 250).toFixed(2)).toBe('0.00');
  });

  it('treats blank inputs as zero', () => {
    expect(computeNoi('', null as any).toFixed(2)).toBe('0.00');
  });
});

describe('computeCapRate', () => {
  it('divides NOI by valuation', () => {
    expect(computeCapRate(900000, 15000000).toFixed(4)).toBe('0.0600');
  });

  it('returns 0 when there is no valuation', () => {
    expect(computeCapRate(900000, 0).toNumber()).toBe(0);
  });
});

describe('computeAnnualDebtService', () => {
  it('computes interest-only debt service as balance * rate', () => {
    expect(computeAnnualDebtService('10000000', '0.065').toFixed(2)).toBe('650000.00');
  });

  it('normalizes percentage rates (6.5 -> 0.065)', () => {
    expect(computeAnnualDebtService('10000000', '6.5').toFixed(2)).toBe('650000.00');
  });

  it('stays interest-only while an IO period applies', () => {
    expect(computeAnnualDebtService('10000000', '0.06', 360, 24).toFixed(2)).toBe('600000.00');
  });

  it('computes 30-year amortizing P+I with the level-payment annuity', () => {
    const balance = new Decimal('1000000');
    const r = new Decimal('0.06').div(12);
    const monthly = balance.times(r).div(new Decimal(1).minus(r.plus(1).pow(-360)));
    const expected = monthly.times(12).toDecimalPlaces(2);

    const result = computeAnnualDebtService(balance, '0.06', 360, 0);
    expect(result.toFixed(2)).toBe(expected.toFixed(2));
    // Standard mortgage tables: $1M at 6% over 30 years is ~$5,995.51 / month.
    expect(result.div(12).toFixed(2)).toBe('5995.51');
  });

  it('spreads principal evenly for a zero-rate amortizing loan', () => {
    expect(computeAnnualDebtService('1200000', 0, 120).toFixed(2)).toBe('120000.00');
  });

  it('returns zero for a non-positive balance', () => {
    expect(computeAnnualDebtService(0, '0.05', 360).toNumber()).toBe(0);
  });
});

describe('computeDebtMetrics', () => {
  const property = { id: 7, name: 'Harbor Point', currentValuation: '20000000', annualNoi: '1200000' } as any;
  const debt = (overrides: Record<string, unknown> = {}) =>
    ({
      id: 1,
      lender: 'First Bank',
      status: 'active',
      currentBalance: '12000000',
      annualDebtService: '800000',
      minDscrCovenant: null,
      maxLtvCovenant: null,
      ...overrides,
    }) as any;

  it('computes LTV, DSCR and debt yield from outstanding debt', () => {
    const metrics = computeDebtMetrics(property, [debt()]);
    expect(metrics.totalDebt).toBe('12000000.00');
    expect(metrics.totalAnnualDebtService).toBe('800000.00');
    expect(metrics.ltv).toBe('0.600000');
    expect(metrics.dscr).toBe('1.5000');
    expect(metrics.debtYield).toBe('0.100000');
    expect(metrics.covenantBreaches).toEqual([]);
  });

  it('ignores paid-off and defaulted loans', () => {
    const metrics = computeDebtMetrics(property, [
      debt(),
      debt({ id: 2, status: 'paid_off', currentBalance: '5000000', annualDebtService: '400000' }),
      debt({ id: 3, status: 'defaulted', currentBalance: '1000000', annualDebtService: '100000' }),
    ]);
    expect(metrics.totalDebt).toBe('12000000.00');
    expect(metrics.ltv).toBe('0.600000');
  });

  it('flags a min_dscr covenant breach', () => {
    const metrics = computeDebtMetrics(property, [debt({ minDscrCovenant: '1.75' })]);
    expect(metrics.covenantBreaches).toEqual([
      expect.objectContaining({
        debtId: 1,
        propertyId: 7,
        propertyName: 'Harbor Point',
        lender: 'First Bank',
        covenant: 'min_dscr',
        threshold: '1.7500',
        actual: '1.5000',
      }),
    ]);
  });

  it('flags a max_ltv covenant breach given as a percentage', () => {
    const metrics = computeDebtMetrics(property, [debt({ maxLtvCovenant: '55' })]);
    expect(metrics.covenantBreaches).toEqual([
      expect.objectContaining({ covenant: 'max_ltv', threshold: '0.5500', actual: '0.6000' }),
    ]);
  });

  it('reports no breach when covenants are met', () => {
    const metrics = computeDebtMetrics(property, [debt({ minDscrCovenant: '1.25', maxLtvCovenant: '0.65' })]);
    expect(metrics.covenantBreaches).toHaveLength(0);
  });

  it('returns null ratios when there is no debt or valuation', () => {
    const metrics = computeDebtMetrics({ ...property, currentValuation: '0' }, []);
    expect(metrics.ltv).toBeNull();
    expect(metrics.dscr).toBeNull();
    expect(metrics.debtYield).toBeNull();
  });
});

describe('RealEstateService.calculateRealEstateFee', () => {
  it('charges the default 1% acquisition fee on an explicit basis', async () => {
    const result = await realEstateService.calculateRealEstateFee({ feeType: 'acquisition', basisAmount: '25000000' });
    expect(result).toMatchObject({
      feeType: 'acquisition',
      basisSource: 'request',
      rate: '0.010000',
      rateSource: 'default',
      equityPercentage: '1.0000',
      feeAmount: '250000.00',
      periodMonths: null,
    });
  });

  it('prorates asset management fees by periodMonths', async () => {
    const result = await realEstateService.calculateRealEstateFee({
      feeType: 'asset_management',
      basisAmount: '40000000',
      rate: '1.5',
      periodMonths: 3,
    });
    expect(result.rate).toBe('0.015000');
    expect(result.rateSource).toBe('request');
    expect(result.periodMonths).toBe(3);
    expect(result.feeAmount).toBe('150000.00');
  });

  it('charges the 4% default development fee', async () => {
    const result = await realEstateService.calculateRealEstateFee({ feeType: 'development', basisAmount: '5000000' });
    expect(result.feeAmount).toBe('200000.00');
  });

  it('charges the 0.5% default disposition fee', async () => {
    const result = await realEstateService.calculateRealEstateFee({ feeType: 'disposition', basisAmount: '30000000' });
    expect(result.feeAmount).toBe('150000.00');
  });

  it('applies a JV equity ownership multiplier', async () => {
    const result = await realEstateService.calculateRealEstateFee({
      feeType: 'acquisition',
      basisAmount: '20000000',
      equityPercentage: '60',
    });
    expect(result.grossBasisAmount).toBe('20000000.00');
    expect(result.equityPercentage).toBe('0.6000');
    expect(result.basisAmount).toBe('12000000.00');
    expect(result.feeAmount).toBe('120000.00');
  });

  it("uses the property's ownership share and promote-term fee rate", async () => {
    jest.spyOn(RealEstateProperty, 'findByPk').mockResolvedValue({
      id: 11,
      fundId: 3,
      purchasePrice: '10000000',
      capexBudget: '2000000',
      ownershipPercentage: '75',
      promoteTerms: { fees: { acquisition: '2' } },
      debts: [],
    } as any);
    jest.spyOn(Fund, 'findByPk').mockResolvedValue({ id: 3, settings: {} } as any);

    const result = await realEstateService.calculateRealEstateFee({
      feeType: 'acquisition',
      propertyId: 11,
      basis: 'gross_cost',
    });
    expect(result).toMatchObject({
      fundId: 3,
      propertyId: 11,
      basisSource: 'property',
      grossBasisAmount: '12000000.00',
      equityPercentage: '0.7500',
      basisAmount: '9000000.00',
      rate: '0.020000',
      rateSource: 'property',
      feeAmount: '180000.00',
    });
  });

  it('rejects an invalid feeType with AppError(400)', async () => {
    await expectAppError(
      realEstateService.calculateRealEstateFee({ feeType: 'leasing', basisAmount: '100' }),
      400,
      /Invalid feeType/
    );
  });

  it('requires a basis, property or fund', async () => {
    await expectAppError(realEstateService.calculateRealEstateFee({ feeType: 'acquisition' }), 400, /basisAmount/);
  });

  it('rejects a negative basis', async () => {
    await expectAppError(
      realEstateService.calculateRealEstateFee({ feeType: 'acquisition', basisAmount: '-5' }),
      400,
      /cannot be negative/
    );
  });
});

describe('RealEstateService.calculatePromoteWaterfall', () => {
  const base = { totalProceeds: '20000000', investedEquity: '10000000', holdingPeriodYears: 5 };

  it('runs the default 4-tier waterfall with a full GP catch-up: $2M GP / $18M LP on a 2.0x', async () => {
    const result = await realEstateService.calculatePromoteWaterfall({ ...base, catchUpPct: '100' });

    expect(result.realizedMultiple).toBe('2.0000');
    expect(result.netProfit).toBe('10000000.00');
    expect(result.gpTotal).toBe('2000000.00');
    expect(result.lpTotal).toBe('18000000.00');
    expect(result.gpPromoteTotal).toBe('2000000.00');
    expect(result.gpShareOfProfit).toBe('0.2000');
    expect(result.lpMultiple).toBe('1.8000');
    expect(result.tiers.map((t) => t.type)).toEqual(['return_of_capital', 'preferred_return', 'catch_up', 'promote']);

    // Tier 1 returns capital, tier 2 pays LP up to 10M * 1.08^5.
    const prefTarget = new Decimal('10000000').times(new Decimal('1.08').pow(5)).toFixed(2);
    expect(result.tiers[0].amount).toBe('10000000.00');
    expect(result.tiers[1].hurdleAmount).toBe(prefTarget);
    expect(result.tiers[1].lpCumulative).toBe(prefTarget);
    expect(result.tiers[1].gpAmount).toBe('0.00');
  });

  it('pays the GP only its promote split above the hurdle when there is no catch-up', async () => {
    const result = await realEstateService.calculatePromoteWaterfall(base);
    const prefTarget = new Decimal('10000000').times(new Decimal('1.08').pow(5));
    const expectedGp = new Decimal('20000000').minus(prefTarget).times('0.2').toFixed(2);

    expect(result.tiers[2].amount).toBe('0.00');
    expect(result.gpTotal).toBe(expectedGp);
    expect(new Decimal(result.lpTotal).plus(result.gpTotal).toFixed(2)).toBe('20000000.00');
  });

  it('supports custom IRR and equity-multiple tiers', async () => {
    const result = await realEstateService.calculatePromoteWaterfall({
      ...base,
      tiers: [
        { name: 'ROC', type: 'return_of_capital' },
        { name: '8% pref', type: 'preferred_return', hurdleIrr: '8' },
        { name: '1.5x', type: 'promote', emHurdle: '1.5', lpSplit: '80', gpSplit: '20' },
        { name: 'Residual', type: 'promote', lpSplit: '70', gpSplit: '30' },
      ],
    });

    expect(result.tiers).toHaveLength(4);
    expect(result.tiers[2].emHurdle).toBe('1.5000');
    // LP cumulative reaches exactly 1.5x at the end of tier 3.
    expect(result.tiers[2].lpCumulative).toBe('15000000.00');
    const tier3Amount = new Decimal('15000000').minus(result.tiers[1].lpCumulative).div('0.8');
    expect(result.tiers[2].amount).toBe(tier3Amount.toFixed(2));
    // The residual tier takes everything left at 70/30.
    const residual = new Decimal('20000000').minus(result.tiers[0].amount).minus(result.tiers[1].amount).minus(result.tiers[2].amount);
    expect(result.tiers[3].amount).toBe(residual.toFixed(2));
    expect(result.tiers[3].gpAmount).toBe(residual.times('0.3').toFixed(2));
    expect(new Decimal(result.lpTotal).plus(result.gpTotal).toFixed(2)).toBe('20000000.00');
  });

  it('pays no GP promote in a loss scenario', async () => {
    const result = await realEstateService.calculatePromoteWaterfall({ ...base, totalProceeds: '8000000', catchUpPct: '100' });
    expect(result.gpTotal).toBe('0.00');
    expect(result.gpPromoteTotal).toBe('0.00');
    expect(result.lpTotal).toBe('8000000.00');
    expect(result.netProfit).toBe('-2000000.00');
    expect(result.gpShareOfProfit).toBe('0.0000');
  });

  it('rejects zero invested equity', async () => {
    await expectAppError(
      realEstateService.calculatePromoteWaterfall({ ...base, investedEquity: '0' }),
      400,
      /investedEquity must be greater than 0/
    );
  });

  it('rejects default splits that do not add up to 100%', async () => {
    await expectAppError(
      realEstateService.calculatePromoteWaterfall({ ...base, lpSplitAfterHurdle: '70', gpPromoteAfterHurdle: '20' }),
      400,
      /add up to 100%/
    );
  });

  it('rejects custom tier splits that do not add up to 100%', async () => {
    await expectAppError(
      realEstateService.calculatePromoteWaterfall({
        ...base,
        tiers: [{ type: 'promote', lpSplit: '70', gpSplit: '20' }],
      }),
      400,
      /add up to 100%/
    );
  });

  it('requires holdingPeriodYears when a tier uses an IRR hurdle', async () => {
    await expectAppError(
      realEstateService.calculatePromoteWaterfall({ totalProceeds: '20000000', investedEquity: '10000000' }),
      400,
      /holdingPeriodYears is required/
    );
  });
});
