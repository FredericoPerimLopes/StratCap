import sequelize from '../src/db/database';
import hedgeFundService, { computeSeriesMetrics } from '../src/services/HedgeFundService';
import { AppError } from '../src/middleware/errorHandler';
import Fund from '../src/models/Fund';
import InvestorEntity from '../src/models/InvestorEntity';
import HedgeShareClass from '../src/models/HedgeShareClass';
import NavValuation from '../src/models/NavValuation';
import SubscriptionRedemption from '../src/models/SubscriptionRedemption';
import InvestorHighWaterMark from '../src/models/InvestorHighWaterMark';

// Pure unit suite: every Sequelize model call is stubbed with jest.spyOn and managed transactions
// run their callback in-process, so no Postgres connection is opened.

// Stub the model registry: tests/setup.ts only touches it under RUN_DB_TESTS=true, and this suite must
// stay DB-free even then.
jest.mock('../src/models', () => ({ sequelize: { sync: jest.fn(), close: jest.fn() }, User: {} }));

const FUND_ID = 1;
const fakeTransaction = { LOCK: { UPDATE: 'UPDATE' } };

/** A model instance double whose update() merges values into itself, like Model#update. */
const record = <T extends Record<string, unknown>>(values: T) => {
  const instance: any = { ...values };
  instance.update = jest.fn(async (changes: Record<string, unknown>) => Object.assign(instance, changes));
  return instance as T & { update: jest.Mock };
};

const shareClass = (overrides: Record<string, unknown> = {}) =>
  record({
    id: 10,
    fundId: FUND_ID,
    name: 'Class A',
    status: 'open',
    currentNavPerShare: '100.000000',
    initialNavPerShare: '100.000000',
    totalShares: '10000.000000',
    totalNav: '1000000.00',
    lockUpMonths: 0,
    noticePeriodDays: 0,
    investorGatePct: null as string | null,
    fundGatePct: null as string | null,
    sidePocketEligible: false,
    highWaterMarkEnabled: true,
    performanceFeeRate: '0.2000',
    hurdleRate: '0.0000',
    ...overrides,
  });

const position = (overrides: Record<string, unknown> = {}) =>
  record({
    id: 100,
    fundId: FUND_ID,
    shareClassId: 10,
    investorEntityId: 5,
    seriesCode: 'MAIN',
    currentShares: '1000.000000',
    investedCapital: '100000.00',
    highWaterMarkNav: '100.000000',
    lastCrystallizedNav: null as string | null,
    lossCarryforward: '0.00',
    crystallizedPerformanceFee: '0.00',
    sidePocketBalance: '0.00',
    lockUpExpiryDate: null as Date | null,
    ...overrides,
  });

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

let createdOrder: jest.SpyInstance;

beforeEach(() => {
  jest
    .spyOn(sequelize, 'transaction')
    .mockImplementation((async (cb: (t: unknown) => unknown) => cb(fakeTransaction)) as any);
  jest.spyOn(Fund, 'findByPk').mockResolvedValue({ id: FUND_ID } as any);
  jest.spyOn(InvestorEntity, 'findByPk').mockResolvedValue({ id: 5 } as any);
  createdOrder = jest
    .spyOn(SubscriptionRedemption, 'create')
    .mockImplementation((async (values: Record<string, unknown>) => ({ ...values })) as any);
});

afterEach(() => {
  jest.restoreAllMocks();
});

const useShareClass = (sc: ReturnType<typeof shareClass>) => jest.spyOn(HedgeShareClass, 'findByPk').mockResolvedValue(sc as any);
const usePosition = (pos: ReturnType<typeof position> | null) =>
  jest.spyOn(InvestorHighWaterMark, 'findOne').mockResolvedValue(pos as any);

describe('computeSeriesMetrics', () => {
  const series = [100, 110, 99, 121].map((navPerShare) => ({ navPerShare, frequency: 'monthly' as const }));

  it('computes time-weighted return, drawdown and win rate', () => {
    const m = computeSeriesMetrics(series);
    expect(m.periodCount).toBe(3);
    expect(m.periodsPerYear).toBe(12);
    // (1.1)(0.9)(1.2222...) - 1 = 0.21
    expect(m.cumulativeTwr).toBe('0.210000');
    // 1.21 ^ (12 / 3) - 1
    expect(m.annualizedReturn).toBe('1.143589');
    // Peak 110 -> trough 99
    expect(m.maxDrawdown).toBe('0.100000');
    expect(m.winRate).toBe('0.6667');
  });

  it('computes annualized volatility, Sharpe and Sortino', () => {
    const m = computeSeriesMetrics(series);
    const returns = [0.1, -0.1, 121 / 99 - 1];
    const mean = returns.reduce((a, r) => a + r, 0) / returns.length;
    const sampleVar = returns.reduce((a, r) => a + (r - mean) ** 2, 0) / (returns.length - 1);
    const vol = Math.sqrt(sampleVar) * Math.sqrt(12);
    expect(Number(m.annualizedVolatility)).toBeCloseTo(vol, 5);
    expect(Number(m.sharpeRatio)).toBeCloseTo(1.14358881 / vol, 3);
    // Downside deviation = sqrt(0.01 / 3) * sqrt(12) = 0.2
    expect(m.sortinoRatio).toBe('5.7179');
  });

  it('uses the frequency of the latest point for annualization', () => {
    const m = computeSeriesMetrics([
      { navPerShare: 100, frequency: 'quarterly' },
      { navPerShare: 105, frequency: 'quarterly' },
    ]);
    expect(m.periodsPerYear).toBe(4);
    expect(m.annualizedReturn).toBe(((1.05 ** 4) - 1).toFixed(6));
    // A single period has no sample variance.
    expect(m.annualizedVolatility).toBe('0.000000');
    expect(m.sharpeRatio).toBe('0.0000');
  });

  it('returns zeros for fewer than two valuations', () => {
    for (const points of [[], [{ navPerShare: 100 }]]) {
      const m = computeSeriesMetrics(points);
      expect(m).toMatchObject({
        cumulativeTwr: '0.000000',
        annualizedReturn: '0.000000',
        annualizedVolatility: '0.000000',
        sharpeRatio: '0.0000',
        sortinoRatio: '0.0000',
        maxDrawdown: '0.000000',
        winRate: '0.0000',
        periodCount: 0,
      });
    }
  });
});

describe('HedgeFundService.strikeNav', () => {
  it('strikes NAV = GAV - liabilities - fees and derives navPerShare', async () => {
    const sc = shareClass();
    useShareClass(sc);
    jest.spyOn(NavValuation, 'findOne').mockResolvedValue({ navPerShare: '100.000000' } as any);
    const create = jest
      .spyOn(NavValuation, 'create')
      .mockImplementation((async (values: Record<string, unknown>) => ({ ...values })) as any);

    const { valuation } = await hedgeFundService.strikeNav(FUND_ID, {
      shareClassId: 10,
      valuationDate: '2026-06-30',
      grossAssetValue: '1150000',
      liabilities: '30000',
      managementFeeAccrued: '5000',
      performanceFeeAccrued: '15000',
    });

    expect(create).toHaveBeenCalledTimes(1);
    expect(valuation).toMatchObject({
      netAssetValue: '1100000.00',
      totalShares: '10000.000000',
      navPerShare: '110.000000',
      netReturnPct: '0.100000',
      // Gross NAV adds back the 20,000 of fee accruals: 1,120,000 / 10,000 = 112.
      grossReturnPct: '0.120000',
      status: 'struck',
    });
    expect(sc.update).toHaveBeenCalledWith(
      { currentNavPerShare: '110.000000', totalShares: '10000.000000', totalNav: '1100000.00' },
      { transaction: fakeTransaction }
    );
  });

  it('does not move the share class for a draft valuation', async () => {
    const sc = shareClass();
    useShareClass(sc);
    jest.spyOn(NavValuation, 'findOne').mockResolvedValue(null);
    jest.spyOn(NavValuation, 'create').mockImplementation((async (values: Record<string, unknown>) => values) as any);

    await hedgeFundService.strikeNav(FUND_ID, {
      shareClassId: 10,
      valuationDate: '2026-06-30',
      grossAssetValue: '1050000',
      status: 'draft',
    });
    expect(sc.update).not.toHaveBeenCalled();
  });

  it('rejects a non-positive NAV', async () => {
    await expectAppError(
      hedgeFundService.strikeNav(FUND_ID, {
        shareClassId: 10,
        valuationDate: '2026-06-30',
        grossAssetValue: '100',
        liabilities: '100',
      }),
      400,
      /Net asset value must be greater than zero/
    );
  });
});

describe('HedgeFundService.submitOrder redemptions', () => {
  const redeem = (overrides: Record<string, unknown> = {}) =>
    hedgeFundService.submitOrder(FUND_ID, {
      orderType: 'redemption',
      shareClassId: 10,
      investorEntityId: 5,
      requestedAmount: '50000',
      requestDate: '2026-01-01',
      settlementDate: '2026-03-31',
      ...overrides,
    });

  it('blocks redemptions inside the lock-up period', async () => {
    useShareClass(shareClass({ lockUpMonths: 12 }));
    usePosition(position({ lockUpExpiryDate: new Date('2026-12-31') }));
    await expectAppError(redeem(), 400, /locked up until 2026-12-31/);
    expect(createdOrder).not.toHaveBeenCalled();
  });

  it('allows a redemption inside the lock-up when the lock-up is waived', async () => {
    useShareClass(shareClass());
    usePosition(position({ lockUpExpiryDate: new Date('2026-12-31') }));
    const { order } = (await redeem({ waiveLockUp: true })) as any;
    expect(order.status).toBe('settled');
  });

  it('blocks redemptions that do not give the notice period', async () => {
    useShareClass(shareClass({ noticePeriodDays: 90 }));
    usePosition(position());
    await expectAppError(
      redeem({ requestDate: '2026-03-01', settlementDate: '2026-03-31' }),
      400,
      /Notice period of 90 days is required \(30 days given\)/
    );
  });

  it('settles an ungated redemption and reduces the position pro rata', async () => {
    const sc = shareClass();
    const pos = position();
    useShareClass(sc);
    usePosition(pos);

    const { order } = (await redeem()) as any;
    expect(order).toMatchObject({ status: 'settled', approvedAmount: '50000.00', gatedAmount: '0.00', shares: '500.000000' });
    expect(pos.currentShares).toBe('500.000000');
    expect(pos.investedCapital).toBe('50000.00');
    expect(sc.totalNav).toBe('950000.00');
  });

  it('caps a redemption at the investor gate', async () => {
    useShareClass(shareClass({ investorGatePct: '0.25', fundGatePct: '0.10' }));
    usePosition(position());

    const { order } = (await redeem()) as any;
    // Investor gate: 25% of 100,000 = 25,000; fund gate: 10% of 1,000,000 = 100,000.
    expect(order).toMatchObject({ status: 'gated', approvedAmount: '25000.00', gatedAmount: '25000.00' });
    expect(order.metadata.gateCaps).toEqual(['25000.00', '100000.00']);
  });

  it('caps a redemption at the fund gate when it is tighter', async () => {
    useShareClass(shareClass({ investorGatePct: '25', fundGatePct: '10', totalNav: '200000.00' }));
    usePosition(position());

    const { order } = (await redeem()) as any;
    expect(order).toMatchObject({ status: 'gated', approvedAmount: '20000.00', gatedAmount: '30000.00' });
  });

  it('rejects a redemption when the investor holds no shares', async () => {
    useShareClass(shareClass());
    usePosition(null);
    await expectAppError(redeem(), 400, /holds no shares/);
  });
});

describe('HedgeFundService.submitOrder side-pocket transfers', () => {
  const transfer = (requestedAmount: string) =>
    hedgeFundService.submitOrder(FUND_ID, {
      orderType: 'side_pocket_transfer',
      shareClassId: 10,
      investorEntityId: 5,
      requestedAmount,
      requestDate: '2026-03-31',
    });

  it('rejects a transfer when the share class is not side-pocket eligible', async () => {
    useShareClass(shareClass({ sidePocketEligible: false }));
    usePosition(position());
    await expectAppError(transfer('10000'), 400, /not eligible for side pockets/);
  });

  it('moves value from the liquid position into the side pocket', async () => {
    const sc = shareClass({ sidePocketEligible: true });
    const pos = position();
    useShareClass(sc);
    usePosition(pos);

    const { order } = (await transfer('10000')) as any;
    expect(order).toMatchObject({ orderType: 'side_pocket_transfer', status: 'settled', shares: '100.000000' });
    expect(pos.currentShares).toBe('900.000000');
    expect(pos.sidePocketBalance).toBe('10000.00');
    expect(sc.totalShares).toBe('9900.000000');
    expect(sc.totalNav).toBe('990000.00');
  });

  it("rejects a transfer larger than the investor's liquid position", async () => {
    useShareClass(shareClass({ sidePocketEligible: true }));
    usePosition(position());
    await expectAppError(transfer('150000'), 400, /exceeds the investor's liquid position of 100000.00/);
  });
});

describe('HedgeFundService.crystallizePerformanceFees', () => {
  const crystallize = (navPerShare?: string) =>
    hedgeFundService.crystallizePerformanceFees(FUND_ID, {
      shareClassId: 10,
      crystallizationDate: '2026-12-31',
      navPerShare,
    });

  it('charges 20% of the gain above the high-water mark and resets the HWM', async () => {
    const sc = shareClass();
    const pos = position();
    useShareClass(sc);
    jest.spyOn(InvestorHighWaterMark, 'findAll').mockResolvedValue([pos] as any);

    const result = await crystallize('120');
    // (120 - 100) * 1000 shares = 20,000 gain; fee 4,000 settled as 4,000 / 120 shares.
    expect(result.totalCrystallizedFee).toBe('4000.00');
    expect(result.totalFeeShares).toBe('33.333333');
    expect(result.records[0]).toMatchObject({
      crystallized: true,
      grossGain: '20000.00',
      taxableGain: '20000.00',
      fee: '4000.00',
      newHighWaterMark: '120.000000',
    });
    expect(pos.highWaterMarkNav).toBe('120.000000');
    expect(pos.currentShares).toBe('966.666667');
    expect(sc.totalNav).toBe('996000.00');
  });

  it('only charges above the hurdle-adjusted high-water mark', async () => {
    useShareClass(shareClass({ hurdleRate: '5' }));
    jest.spyOn(InvestorHighWaterMark, 'findAll').mockResolvedValue([position()] as any);

    const result = await crystallize('120');
    // Effective HWM = 100 * 1.05 = 105; (120 - 105) * 1000 * 20% = 3,000.
    expect(result.records[0].effectiveHighWaterMark).toBe('105.000000');
    expect(result.totalCrystallizedFee).toBe('3000.00');
  });

  it('charges nothing to an investor whose peak HWM is above the current NAV', async () => {
    const belowPeak = position({ id: 101, investorEntityId: 6, highWaterMarkNav: '130.000000' });
    useShareClass(shareClass());
    jest.spyOn(InvestorHighWaterMark, 'findAll').mockResolvedValue([position(), belowPeak] as any);

    const result = await crystallize('120');
    expect(result.records[1]).toMatchObject({ crystallized: false, fee: '0.00' });
    expect(belowPeak.update).not.toHaveBeenCalled();
    // Only the first investor (HWM 100) pays.
    expect(result.totalCrystallizedFee).toBe('4000.00');
  });

  it('offsets carried-forward losses before charging a fee', async () => {
    useShareClass(shareClass());
    jest
      .spyOn(InvestorHighWaterMark, 'findAll')
      .mockResolvedValue([position({ lossCarryforward: '5000.00' })] as any);

    const result = await crystallize('120');
    expect(result.records[0]).toMatchObject({ lossOffset: '5000.00', taxableGain: '15000.00', fee: '3000.00' });
  });
});
