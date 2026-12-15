import fc from 'fast-check';
import { Decimal } from 'decimal.js';
import WaterfallCalculationService from '../src/services/WaterfallCalculationService';
import TierAuditService from '../src/services/TierAuditService';
import DistributionAllocationService from '../src/services/DistributionAllocationService';
import Fund from '../src/models/Fund';
import Commitment from '../src/models/Commitment';
import WaterfallCalculation from '../src/models/WaterfallCalculation';
import WaterfallTier from '../src/models/WaterfallTier';
import CapitalAllocation from '../src/models/CapitalAllocation';
import DistributionAllocation from '../src/models/DistributionAllocation';
import sequelize from '../src/db/database';

// The same harness as tests/waterfall.test.ts: the models and the collaborators with their own
// suites are stubbed, so each run exercises the tier calculation only and opens no database.
jest.mock('../src/models/Fund');
jest.mock('../src/models/Commitment');
jest.mock('../src/models/WaterfallCalculation');
jest.mock('../src/models/DistributionEvent');
jest.mock('../src/models/TierAudit');
jest.mock('../src/models/CapitalAllocation');
jest.mock('../src/models/CapitalActivity');
jest.mock('../src/models/DistributionAllocation');
jest.mock('../src/models/Investment');
jest.mock('../src/models/InvestorEntity');
jest.mock('../src/services/DistributionAllocationService');
jest.mock('../src/services/TierAuditService');
jest.mock('../src/models', () => ({
  sequelize: { sync: jest.fn(), close: jest.fn() },
  User: {},
}));

type MockedModel = Record<string, jest.Mock>;
const mocked = (model: unknown) => model as MockedModel;

const DISTRIBUTION_DATE = new Date('2026-01-01T00:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const CENT = new Decimal('0.01');
const money = (cents: number) => new Decimal(cents).div(100);

interface Scenario {
  preferredReturnRate: number; // percent
  carriedInterestRate: number; // percent
  catchUpShare: number; // percent of the catch-up tier that goes to the GP
  compounding: 'simple' | 'compound';
  commitments: Array<{ calledCents: number; daysAgo: number }>;
}

// A fund with no earlier distributions: 1 to 8 investors with up to 1 billion called each, up to
// ten years ago; preferred return 0 to 25%, carry 0 to 50%, catch-up 1 to 100% to the GP.
const scenario: fc.Arbitrary<Scenario> = fc.record({
  preferredReturnRate: fc.integer({ min: 0, max: 25 }),
  carriedInterestRate: fc.integer({ min: 0, max: 50 }),
  catchUpShare: fc.integer({ min: 1, max: 100 }),
  compounding: fc.constantFrom('simple' as const, 'compound' as const),
  commitments: fc.array(
    fc.record({ calledCents: fc.integer({ min: 0, max: 100_000_000_000 }), daysAgo: fc.integer({ min: 0, max: 3650 }) }),
    { minLength: 1, maxLength: 8 }
  ),
});
const cents = fc.integer({ min: 1, max: 2_000_000_000_000 });

interface Outcome {
  amount: Decimal;
  contributed: Decimal;
  carry: Decimal;
  tiers: Array<{ type: string; distributed: Decimal }>;
  total: Decimal;
  returnOfCapital: Decimal;
  gp: Decimal;
  lp: Decimal;
}

const run = async (given: Scenario, amountCents: number): Promise<Outcome> => {
  // Mocks remember every call; forget them so thousands of runs do not exhaust memory.
  jest.clearAllMocks();
  const fraction = (percent: number) => new Decimal(percent).div(100).toFixed(4);
  mocked(Fund).findByPk.mockResolvedValue({
    id: 1,
    name: 'Generated Fund',
    currency: 'USD',
    preferredReturnRate: fraction(given.preferredReturnRate),
    carriedInterestRate: fraction(given.carriedInterestRate),
    settings: { waterfallStructure: { catchUpPercentage: fraction(given.catchUpShare) } },
  });
  mocked(Commitment).findAll.mockResolvedValue(
    given.commitments.map((commitment, index) => ({
      id: index + 1,
      fundId: 1,
      investorEntityId: index + 1,
      commitmentAmount: money(commitment.calledCents).toFixed(2),
      capitalCalled: money(commitment.calledCents).toFixed(2),
      commitmentDate: new Date(DISTRIBUTION_DATE.getTime() - commitment.daysAgo * DAY),
    }))
  );

  const amount = money(amountCents);
  const result = await new WaterfallCalculationService().calculateWaterfall({
    fundId: 1,
    distributionAmount: amount,
    distributionDate: DISTRIBUTION_DATE,
    calculationType: 'hypothetical',
    userId: 1,
    compounding: given.compounding,
  });

  const sum = (values: Decimal[]) => values.reduce((total, value) => total.plus(value), new Decimal(0));
  const tiers = result.tiers.map((tier) => ({ type: tier.tierType, distributed: tier.distributedAmountDecimal }));
  const total = sum(tiers.map((tier) => tier.distributed));
  const gp = sum(result.tiers.map((tier) => tier.distributedAmountDecimal.mul(tier.gpAllocationDecimal).div(100)));
  return {
    amount,
    contributed: sum(given.commitments.map((commitment) => money(commitment.calledCents))),
    carry: new Decimal(given.carriedInterestRate).div(100),
    tiers,
    total,
    returnOfCapital: sum(tiers.filter((tier) => tier.type === 'distribution').map((tier) => tier.distributed)),
    gp,
    lp: total.minus(gp),
  };
};

// A failure is reported with the smallest example found within the time limit, well inside the
// suite's 30 second timeout; a passing property finishes its runs in under a second.
const RUNS = { numRuns: 300, interruptAfterTimeLimit: 15_000 };

describe('waterfall tier calculation', () => {
  beforeEach(() => {
    jest.spyOn(sequelize, 'transaction').mockImplementation((async (cb: (t: unknown) => unknown) => cb({})) as any);
    let tierId = 0;
    jest
      .spyOn(WaterfallTier, 'create')
      .mockImplementation((async (data: Record<string, unknown>) => WaterfallTier.build({ id: ++tierId, ...data } as any)) as any);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    (DistributionAllocationService.prototype.allocateToInvestors as jest.Mock).mockResolvedValue([]);
    (TierAuditService.prototype.generateAuditTrail as jest.Mock).mockResolvedValue([]);
    mocked(WaterfallCalculation).create.mockImplementation((data: Record<string, unknown>) => ({ id: 1, ...data, update: jest.fn() }));
    mocked(WaterfallCalculation).findAll.mockResolvedValue([]);
    mocked(CapitalAllocation).findAll.mockResolvedValue([]);
    mocked(DistributionAllocation).findAll.mockResolvedValue([]);
  });

  it('distributes exactly the amount it is given', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, cents, async (given, amountCents) => {
        const { total, amount } = await run(given, amountCents);
        expect(total.toFixed(2)).toBe(amount.toFixed(2));
      }),
      RUNS
    );
  });

  it('never gives a tier a negative amount', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, cents, async (given, amountCents) => {
        for (const tier of (await run(given, amountCents)).tiers) {
          expect(tier.distributed.gte(0)).toBe(true);
        }
      }),
      RUNS
    );
  });

  it('returns contributed capital before it pays any profit', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, cents, async (given, amountCents) => {
        const { returnOfCapital, amount, contributed } = await run(given, amountCents);
        expect(returnOfCapital.toFixed(2)).toBe(Decimal.min(amount, contributed).toFixed(2));
      }),
      RUNS
    );
  });

  it('never pays the GP more than the carry rate of the profit distributed', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, cents, async (given, amountCents) => {
        const { gp, total, returnOfCapital, carry } = await run(given, amountCents);
        expect(gp.gte(0)).toBe(true);
        expect(gp.minus(carry.mul(total.minus(returnOfCapital))).lte(CENT)).toBe(true);
      }),
      RUNS
    );
  });

  it('pays the GP exactly the carry rate of the profit once the catch-up is complete', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, cents, async (given, amountCents) => {
        fc.pre(given.catchUpShare > given.carriedInterestRate);
        const { gp, total, returnOfCapital, carry, tiers } = await run(given, amountCents);
        fc.pre(tiers.some((tier) => tier.type === 'carried_interest' && tier.distributed.gt(0)));
        expect(gp.minus(carry.mul(total.minus(returnOfCapital))).abs().lte(CENT)).toBe(true);
      }),
      RUNS
    );
  });

  it('never pays a tier, the investors or the GP less when there is more to distribute', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, cents, cents, async (given, first, second) => {
        const smaller = await run(given, Math.min(first, second));
        const larger = await run(given, Math.max(first, second));
        const paid = (outcome: Outcome, type: string) =>
          outcome.tiers.filter((tier) => tier.type === type).reduce((total, tier) => total.plus(tier.distributed), new Decimal(0));
        for (const type of ['distribution', 'preferred_return', 'catch_up', 'carried_interest']) {
          expect(paid(larger, type).gte(paid(smaller, type))).toBe(true);
        }
        expect(larger.lp.gte(smaller.lp)).toBe(true);
        expect(larger.gp.gte(smaller.gp)).toBe(true);
      }),
      RUNS
    );
  });
});
