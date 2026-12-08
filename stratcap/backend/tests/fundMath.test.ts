// Pure maths, no database. Run: npx jest --config '{"preset":"ts-jest","testEnvironment":"node"}' tests/fundMath
import { Decimal } from 'decimal.js';
import { annualizedRate, carriedInterestSplit, catchUp, preferredReturn, returnOfCapital } from '../src/services/waterfallMath';
import PreferredReturnService from '../src/services/PreferredReturnService';
import CarriedInterestService from '../src/services/CarriedInterestService';

const D = (v: string | number) => new Decimal(v);
const M = 1000000;
const HUNDRED_M = D('100000000');

describe('waterfall tier math', () => {
  it('tier 1 returns capital capped at what LPs are still owed', () => {
    expect(returnOfCapital(D(150 * M), D(100 * M)).toString()).toBe('100000000');
    expect(returnOfCapital(D(5 * M), D(100 * M)).toString()).toBe('5000000');
    expect(returnOfCapital(D(150 * M), D(0)).toString()).toBe('0');
    expect(returnOfCapital(D(150 * M), D(-3)).toString()).toBe('0');
  });

  it('tier 2 accrues preferred return on contributions, minus prior payments, capped by what is available', () => {
    // 100M at 8% for a full year accrues 8M.
    const full = preferredReturn(HUNDRED_M, D('0.08'), 365, D(0), D(150 * M));
    expect(full.accrued.toString()).toBe('8000000');
    expect(full.toDistribute.toString()).toBe('8000000');

    // Half a year: 100M x 8% x 182/365 = 3,989,041.0958904... 2M already paid.
    const half = preferredReturn(HUNDRED_M, D('0.08'), 182, D(2 * M), D(150 * M));
    expect(half.accrued.toFixed(2)).toBe('3989041.10');
    expect(half.unpaid.toFixed(2)).toBe('1989041.10');

    // Available caps the payment.
    const capped = preferredReturn(HUNDRED_M, D('0.08'), 365, D(0), D(1 * M));
    expect(capped.toDistribute.toString()).toBe('1000000');
  });

  it('tier 3 catch-up gives the GP preferred * carry / (1 - carry)', () => {
    // 8M preferred at 20% carry: the GP catches up to 8M x 0.2/0.8 = 2M.
    const full = catchUp(D(8 * M), D('0.2'), D(150 * M));
    expect(full.target.toString()).toBe('2000000');
    expect(full.toDistribute.toString()).toBe('2000000');

    // Limited by what is available.
    const capped = catchUp(D(8 * M), D('0.2'), D(1 * M));
    expect(capped.toDistribute.toString()).toBe('1000000');

    // No preferred paid, nothing to catch up. A 100% carry rate has no catch-up.
    expect(catchUp(D(0), D('0.2'), D(150 * M)).toDistribute.toString()).toBe('0');
    expect(catchUp(D(8 * M), D(1), D(150 * M)).toDistribute.toString()).toBe('0');
  });

  it('tier 4 splits the residual: GP gets the carry rate, LPs the rest', () => {
    const split = carriedInterestSplit(D(40 * M), D('0.2'));
    expect(split.gp.toString()).toBe('8000000');
    expect(split.lp.toString()).toBe('32000000');
  });

  it('the whole waterfall is fair: GP carry ends up 20% of total profit', () => {
    // Fund with 100M contributed, 150M available, 8% preferred for 365 days, 20% carry.
    let remaining = D(150 * M);
    const roc = returnOfCapital(remaining, D(100 * M));
    remaining = remaining.minus(roc);

    const pref = preferredReturn(D(100 * M), D('0.08'), 365, D(0), remaining);
    remaining = remaining.minus(pref.toDistribute);

    const cu = catchUp(pref.toDistribute, D('0.2'), remaining);
    remaining = remaining.minus(cu.toDistribute);

    const split = carriedInterestSplit(remaining, D('0.2'));

    // 100M + 8M + 2M + 40M = 150M, nothing lost or invented.
    expect(roc.plus(pref.toDistribute).plus(cu.toDistribute).plus(split.gp).plus(split.lp).toString()).toBe('150000000');
    // Profit is 50M; GP took 2M catch-up + 8M carry = 10M = exactly 20%.
    expect(cu.toDistribute.plus(split.gp).toString()).toBe('10000000');
  });

  it('annualizedRate prorates a rate over the period', () => {
    expect(annualizedRate(D('0.02'), 365).toString()).toBe('0.02');
    // 2% for 90 days: 60M commitment basis would fee 60M x 0.02 x 90/365 = 295,890.41.
    expect(HUNDRED_M.times(0.6).times(annualizedRate(D('0.02'), 90)).toFixed(2)).toBe('295890.41');
  });
});

describe('PreferredReturnService', () => {
  const service = new PreferredReturnService();

  it('accrues and caps a preferred return', async () => {
    const result = await service.calculatePreferredReturn(HUNDRED_M, D('0.08'), 365, D(0), D(150 * M));
    expect(result.accruedAmount.toString()).toBe('8000000');
    expect(result.amountToDistribute.toString()).toBe('8000000');
    expect(result.remainingAccrual.toString()).toBe('0');
  });

  it('compounds annually at a fraction rate', async () => {
    // 100M at 8% for one year, compounded annually: 108M, accrued 8M.
    const result = await service.calculateCompoundPreferredReturn(HUNDRED_M, D('0.08'), D(1), 'annually');
    expect(result.finalAmount.toFixed(2)).toBe('108000000.00');
    expect(result.accruedPreferred.toFixed(2)).toBe('8000000.00');
  });
});

describe('CarriedInterestService', () => {
  const service = new CarriedInterestService();

  it('splits a distribution at the carry rate once the hurdle is met', async () => {
    // Hurdle: 100M x 8% = 8M; 50M returned clears it. 10M split 80/20.
    const result = await service.calculateCarriedInterest(D(10 * M), D('0.2'), D(50 * M), HUNDRED_M, D('0.08'));
    expect(result.gpAmount.toString()).toBe('2000000');
    expect(result.lpAmount.toString()).toBe('8000000');
  });

  it('gives the LP everything while the hurdle is unmet', async () => {
    const result = await service.calculateCarriedInterest(D(10 * M), D('0.2'), D(5 * M), HUNDRED_M, D('0.08'));
    expect(result.gpAmount.toString()).toBe('0');
    expect(result.lpAmount.toString()).toBe('10000000');
  });

  it('European waterfall: carry on profit above the hurdle, not proceeds above it', async () => {
    // Proceeds 150M, contributions 100M: profit 50M, hurdle 8M, carry 20% of 42M = 8.4M.
    const result = await service.calculateEuropeanCarriedInterest(D(150 * M), HUNDRED_M, D('0.2'), D('0.08'));
    expect(result.gpAmount.toFixed(1)).toBe('8400000.0');
    // LPs get contributions, the hurdle and their 80% of the above-hurdle profit.
    expect(HUNDRED_M.plus(D(8 * M)).plus(D(42 * M).minus(D('8400000'))).toString()).toBe('141600000');
  });

  it('clawback: GP repays carry above 20% of final profit', async () => {
    // Final: 150M distributed, 100M contributed, 12M carried paid. Correct carry: 10M. Clawback 2M.
    const result = await service.calculateClawback(D(150 * M), HUNDRED_M, D(12 * M), D('0.2'));
    expect(result.clawbackRequired.toString()).toBe('2000000');
    expect(result.netCarriedInterest.toString()).toBe('10000000');
  });
});
