// Pure maths, no database. Run: npx jest --config '{"preset":"ts-jest","testEnvironment":"node"}' tests/scenarioEngine
import { runScenario, toJson, TermsInput, CashFlowInput } from '../src/services/scenarioEngine';

const classic = (overrides: Partial<TermsInput> = {}): TermsInput => ({
  style: 'european',
  compounding: 'simple',
  hurdles: [{ rate: '0.08', carry: '0.2', catchUp: '1' }],
  ...overrides,
});
const call = (date: string, amount: number, deal?: string): CashFlowInput => ({ date, type: 'contribution', amount, deal });
const exit = (date: string, amount: number, deal?: string): CashFlowInput => ({ date, type: 'distribution', amount, deal });
const steps = (result: ReturnType<typeof runScenario>, period = 0) =>
  result.periods[period].steps.map((s) => [s.tier, s.amount.toFixed(4), s.lp.toFixed(4), s.gp.toFixed(4)]);

describe('scenario engine', () => {
  it('runs the classic cascade: capital, 8% preferred, full catch-up, 80/20', () => {
    // 100 in, 150 out 365 days later. Preferred 100 x 8% = 8. Catch-up 8 x 0.2/0.8 = 2. The last 40 splits 32/8.
    const result = runScenario(classic(), [call('2023-01-01', 100), exit('2024-01-01', 150)]);
    expect(steps(result, 1)).toEqual([
      ['return_of_capital', '100.0000', '100.0000', '0.0000'],
      ['preferred_return', '8.0000', '8.0000', '0.0000'],
      ['catch_up', '2.0000', '0.0000', '2.0000'],
      ['carry_split', '40.0000', '32.0000', '8.0000'],
    ]);
    expect(result.periods[1].steps.map((s) => s.basis)).toEqual([
      'min(available 150.00, unreturned capital 100.00)',
      'min(available 50.00, unpaid 8% preferred return 8.00)',
      '100% to GP of min(available 42.00, GP shortfall 1.60 / (100% catch-up - 20% carry))',
      '20% to GP of min(available 40.00)',
    ]);
    expect(result.totals.lp.toString()).toBe('140');
    expect(result.totals.gp.toString()).toBe('10');
    // The GP ends with exactly 20% of the 50 profit.
    expect(result.metrics.gpShareOfProfit).toBeCloseTo(0.2, 10);
    expect(result.metrics.lpMultiple).toBeCloseTo(1.4, 10);
    expect(result.metrics.lpIrr).toBeCloseTo(0.4, 6);
  });

  it('a partial catch-up shares the catch-up dollars and still lands the GP on its carry', () => {
    // 50% catch-up: 0.2 x 8 / (0.5 - 0.2) = 5.3333 is split evenly, then 36.6667 splits 80/20.
    const result = runScenario(
      classic({ hurdles: [{ rate: '0.08', carry: '0.2', catchUp: '0.5' }] }),
      [call('2023-01-01', 100), exit('2024-01-01', 150)],
    );
    expect(steps(result, 1)[2]).toEqual(['catch_up', '5.3333', '2.6667', '2.6667']);
    expect(result.totals.gp.toFixed(6)).toBe('10.000000');
  });

  it('no catch-up leaves the GP with carry on the profit above the hurdle only', () => {
    // 42 above capital and preferred, 20% of it is 8.4.
    const result = runScenario(
      classic({ hurdles: [{ rate: '0.08', carry: '0.2', catchUp: '0' }] }),
      [call('2023-01-01', 100), exit('2024-01-01', 150)],
    );
    expect(result.totals.gp.toString()).toBe('8.4');
    expect(result.milestones.catchUpComplete).toBeNull();
  });

  it('compounds the preferred return when asked to', () => {
    // Two years of 365 days: simple accrues 16, compound 100 x (1.08^2 - 1) = 16.64.
    const flows = [call('2022-01-01', 100), exit('2024-01-01', 110)];
    expect(runScenario(classic(), flows).ending.unpaidPreferred[0].toString()).toBe('6');
    expect(runScenario(classic({ compounding: 'compound' }), flows).ending.unpaidPreferred[0].toFixed(4)).toBe('6.6400');
  });

  it('accrues the simple preferred return on unreturned capital only', () => {
    // Year 1: 8 accrues, 60 returns capital. Year 2: 40 x 8% = 3.2 more. 11.2 is then owed.
    const result = runScenario(classic(), [call('2022-01-01', 100), exit('2023-01-01', 60), exit('2024-01-01', 60)]);
    expect(steps(result, 2)).toEqual([
      ['return_of_capital', '40.0000', '40.0000', '0.0000'],
      ['preferred_return', '11.2000', '11.2000', '0.0000'],
      ['catch_up', '2.8000', '0.0000', '2.8000'],
      ['carry_split', '6.0000', '4.8000', '1.2000'],
    ]);
    expect(result.milestones.capitalReturned).toEqual({ date: '2024-01-01', years: 2 });
    expect(result.milestones.hurdlesCleared[0]).toEqual({ date: '2024-01-01', years: 2 });
    expect(result.milestones.firstCarry?.date).toBe('2024-01-01');
  });

  it('a lower hurdle clears sooner and pays the GP earlier', () => {
    const flows = [call('2022-01-01', 100), exit('2023-01-01', 60), exit('2024-01-01', 50), exit('2025-01-01', 60)];
    // At 8%, 11.2 is owed in 2024 and only 10 is left after capital: the hurdle waits for 2025.
    const eight = runScenario(classic(), flows);
    expect(eight.milestones.hurdlesCleared[0]?.date).toBe('2025-01-01');
    expect(eight.milestones.firstCarry?.date).toBe('2025-01-01');
    // At 6%, 8.4 is owed in 2024: it is paid and the GP starts catching up with the 1.6 left.
    const six = runScenario(classic({ hurdles: [{ rate: '0.06', carry: '0.2', catchUp: '1' }] }), flows);
    expect(six.milestones.hurdlesCleared[0]?.date).toBe('2024-01-01');
    expect(six.milestones.firstCarry?.date).toBe('2024-01-01');
    expect(six.periods[2].gp.total.toFixed(2)).toBe('1.60');
    // With a full catch-up the GP ends on 20% of profit either way: the hurdle moves the timing, not the total.
    expect(eight.totals.gp.toFixed(6)).toBe('14.000000');
    expect(six.totals.gp.toFixed(6)).toBe('14.000000');
  });

  it('steps the carry up through several hurdles', () => {
    // 100 in, 200 out two years later, compounding. 8% hurdle balance 16.64, 15% hurdle balance 32.25.
    const result = runScenario(
      classic({
        compounding: 'compound',
        hurdles: [{ rate: '0.08', carry: '0.2', catchUp: '1' }, { rate: '0.15', carry: '0.3', catchUp: '0' }],
      }),
      [call('2022-01-01', 100), exit('2024-01-01', 200)],
    );
    expect(steps(result, 1)).toEqual([
      ['return_of_capital', '100.0000', '100.0000', '0.0000'],
      ['preferred_return', '16.6400', '16.6400', '0.0000'],
      // 0.2 x 16.64 / 0.8
      ['catch_up', '4.1600', '0.0000', '4.1600'],
      // LPs still need 32.25 - 16.64 = 15.61 to reach 15%. At 80% that takes 19.5125.
      ['carry_split', '19.5125', '15.6100', '3.9025'],
      // The remaining 59.6875 splits 70/30.
      ['carry_split', '59.6875', '41.7813', '17.9063'],
    ]);
    expect(result.periods[1].steps.map((s) => s.hurdle)).toEqual([0, 1, 1, 1, 2]);
    expect(result.totals.gp.toFixed(5)).toBe('25.96875');
    expect(result.totals.lp.toFixed(5)).toBe('174.03125');
    expect(result.milestones.hurdlesCleared.map((m) => m?.date)).toEqual(['2024-01-01', '2024-01-01']);
  });

  it('a compounding hurdle is an IRR hurdle: paying exactly the hurdle gives LPs that IRR', () => {
    const result = runScenario(classic({ compounding: 'compound' }), [call('2022-01-01', 100), exit('2024-01-01', 116.64)]);
    expect(result.totals.gp.toString()).toBe('0');
    expect(result.metrics.lpIrr).toBeCloseTo(0.08, 8);
    expect(result.milestones.hurdlesCleared[0]?.years).toBe(2);
  });

  it('deal by deal pays carry on the winner first, and reports what the GP would owe back', () => {
    const flows = [
      call('2022-01-01', 50, 'A'), call('2022-01-01', 50, 'B'),
      exit('2023-01-01', 100, 'A'), exit('2024-01-01', 10, 'B'),
    ];
    // Deal A alone: 50 capital, 4 preferred, 1 catch-up, 45 split 36/9. The GP takes 10 in 2023. Deal B returns 10 of 50.
    const american = runScenario(classic({ style: 'american' }), flows);
    expect(american.periods[1].gp.total.toString()).toBe('10');
    expect(american.periods[1].steps.every((s) => s.deal === 'A')).toBe(true);
    expect(american.totals.gp.toString()).toBe('10');
    expect(american.milestones.capitalReturned).toBeNull();
    // Whole fund: 100 capital back in 2023, then 8 preferred and 2 catch-up in 2024. The GP takes 2, 20% of the 10 profit.
    const european = runScenario(classic(), flows);
    expect(european.periods[1].gp.total.toString()).toBe('0');
    expect(european.totals.gp.toString()).toBe('2');
    expect(american.clawback?.wholeFundGp.toString()).toBe('2');
    expect(american.clawback?.exposure.toString()).toBe('8');
    expect(european.clawback).toBeUndefined();
  });

  it('a later capital call reopens the capital and hurdle milestones', () => {
    const result = runScenario(classic(), [
      call('2022-01-01', 100), exit('2023-01-01', 150), call('2023-07-01', 50),
    ]);
    expect(result.periods[1].unreturnedCapital.toString()).toBe('0');
    expect(result.milestones.capitalReturned).toBeNull();
    expect(result.milestones.hurdlesCleared[0]).toBeNull();
    expect(result.ending.unreturnedCapital.toString()).toBe('50');
  });

  it('every distributed dollar goes to an LP or the GP', () => {
    const result = runScenario(
      classic({
        compounding: 'compound',
        hurdles: [
          { rate: '0.07', carry: '0.15', catchUp: '0.6' },
          { rate: '0.12', carry: '0.2', catchUp: '0' },
          { rate: '0.18', carry: '0.3', catchUp: '0.5' },
        ],
      }),
      [
        call('2021-03-15', 40), call('2021-11-02', 35), exit('2022-06-30', 12.5), call('2022-09-09', 25),
        exit('2023-04-18', 61.37), exit('2024-02-29', 88.01), exit('2025-08-08', 140.2),
      ],
    );
    for (const period of result.periods) {
      expect(period.lp.total.plus(period.gp.total).minus(period.distributions).abs().toNumber()).toBeLessThan(1e-9);
    }
    expect(result.totals.lp.plus(result.totals.gp).minus(result.totals.distributions).abs().toNumber()).toBeLessThan(1e-9);
    // The last tier has a catch-up and the exits run well past it, so the GP ends on that tier's 30% of all profit.
    expect(result.milestones.hurdlesCleared.every(Boolean)).toBe(true);
    expect(result.metrics.gpShareOfProfit!).toBeCloseTo(0.3, 9);
  });

  it('refuses terms that cannot be run', () => {
    const flows = [call('2022-01-01', 100)];
    expect(() => runScenario(classic({ hurdles: [] }), flows)).toThrow('at least one hurdle');
    expect(() => runScenario(classic({ hurdles: [{ rate: '0.08', carry: '0.2', catchUp: '0.1' }] }), flows)).toThrow('above the carry rate');
    expect(() => runScenario(
      classic({ hurdles: [{ rate: '0.08', carry: '0.2', catchUp: '1' }, { rate: '0.08', carry: '0.3', catchUp: '0' }] }),
      flows,
    )).toThrow('above the one before it');
    expect(() => runScenario(classic(), [call('2022-01-01', 0)])).toThrow('above zero');
    expect(() => runScenario(classic(), [call('not a date', 5)])).toThrow('Invalid date');
  });

  it('serializes money as two-decimal strings and leaves ratios as numbers', () => {
    const json = toJson(runScenario(classic(), [call('2023-01-01', 100), exit('2024-01-01', 150)])) as any;
    expect(json.totals.gp).toBe('10.00');
    expect(json.periods[1].steps[2].gp).toBe('2.00');
    expect(typeof json.metrics.lpIrr).toBe('number');
    expect(json.milestones.hurdlesCleared[0]).toEqual({ date: '2024-01-01', years: 1 });
  });
});
