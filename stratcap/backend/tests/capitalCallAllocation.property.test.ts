import fc from 'fast-check';
import { Decimal } from 'decimal.js';
import { planProRataCall } from '../src/services/capitalCallAllocation';

// Each property is checked against generated funds: 1 to 40 commitments of up to 10 billion,
// each anywhere from fully funded to untouched. Amounts are generated in cents.
const CENT = new Decimal('0.01');
const money = (cents: number) => new Decimal(cents).div(100);
const sum = (values: Decimal[]) => values.reduce((total, value) => total.add(value), new Decimal(0));

interface GeneratedCommitment {
  id: number;
  commitmentAmount: string;
  unfundedCommitment: string;
}

const commitments = fc
  .array(
    fc
      .integer({ min: 1, max: 1_000_000_000_000 })
      .chain((size) => fc.tuple(fc.constant(size), fc.integer({ min: 0, max: size }))),
    { minLength: 1, maxLength: 40 }
  )
  .map((pairs) =>
    pairs.map(([size, unfunded], id): GeneratedCommitment => ({
      id,
      commitmentAmount: money(size).toFixed(2),
      unfundedCommitment: money(unfunded).toFixed(2),
    }))
  )
  .filter((list) => list.some((commitment) => commitment.unfundedCommitment !== '0.00'));

const unfundedOf = (list: GeneratedCommitment[]) => sum(list.map((c) => new Decimal(c.unfundedCommitment)));

/** A fund and a call of at least one cent that its unfunded commitments can cover. */
const fundAndCall = commitments.chain((list) =>
  fc.tuple(
    fc.constant(list),
    fc.integer({ min: 1, max: unfundedOf(list).mul(100).toNumber() }).map(money)
  )
);

// A failure is reported with the smallest example found within the time limit.
const RUNS = { numRuns: 1000, interruptAfterTimeLimit: 15_000 };

describe('planProRataCall', () => {
  it('allocates exactly the amount called', () => {
    fc.assert(
      fc.property(fundAndCall, ([list, call]) => {
        const { planned } = planProRataCall(list, call);
        expect(sum(planned.map((p) => p.amount)).toFixed(2)).toBe(call.toFixed(2));
      }),
      RUNS
    );
  });

  it('gives every investor whole cents, never negative and never above what they have unfunded', () => {
    fc.assert(
      fc.property(fundAndCall, ([list, call]) => {
        for (const { amount, unfundedAmount } of planProRataCall(list, call).planned) {
          expect(amount.decimalPlaces()).toBeLessThanOrEqual(2);
          expect(amount.gte(0)).toBe(true);
          expect(amount.lte(unfundedAmount)).toBe(true);
        }
      }),
      RUNS
    );
  });

  it('keeps every investor within one cent per investor of their exact share, and never below it rounded down', () => {
    fc.assert(
      fc.property(fundAndCall, ([list, call]) => {
        const { planned, totalUnfunded } = planProRataCall(list, call);
        for (const { amount, unfundedAmount } of planned) {
          const exact = call.mul(unfundedAmount).div(totalUnfunded);
          expect(amount.gte(exact.toDecimalPlaces(2, Decimal.ROUND_DOWN))).toBe(true);
          expect(amount.minus(exact).lt(CENT.mul(planned.length))).toBe(true);
        }
      }),
      RUNS
    );
  });

  it('gives leftover cents to the largest commitments first', () => {
    fc.assert(
      fc.property(fundAndCall, ([list, call]) => {
        const { planned, totalUnfunded } = planProRataCall(list, call);
        const gotExtra = planned.filter((p) =>
          p.amount.gt(call.mul(p.unfundedAmount).div(totalUnfunded).toDecimalPlaces(2, Decimal.ROUND_DOWN))
        );
        for (const smaller of gotExtra) {
          const larger = planned.filter((p) => new Decimal(p.commitment.commitmentAmount).gt(smaller.commitment.commitmentAmount));
          // A larger commitment is passed over only when it has nothing left unfunded.
          expect(larger.filter((p) => p.amount.lt(p.unfundedAmount))).toEqual([]);
        }
      }),
      RUNS
    );
  });

  it('gives the same split whatever order the commitments arrive in', () => {
    const outcome = (list: GeneratedCommitment[], call: Decimal) =>
      planProRataCall(list, call)
        .planned.map((p) => `${p.commitment.commitmentAmount} ${p.commitment.unfundedCommitment} ${p.amount.toFixed(2)}`)
        .sort();
    fc.assert(
      fc.property(
        fundAndCall.chain(([list, call]) =>
          fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length }), fc.constant(call))
        ),
        ([list, shuffled, call]) => {
          expect(outcome(shuffled, call)).toEqual(outcome(list, call));
        }
      ),
      RUNS
    );
  });

  it('calls each investor for all they have unfunded when the call equals the unfunded total', () => {
    fc.assert(
      fc.property(commitments, (list) => {
        for (const { amount, unfundedAmount } of planProRataCall(list, unfundedOf(list)).planned) {
          expect(amount.toFixed(2)).toBe(unfundedAmount.toFixed(2));
        }
      }),
      RUNS
    );
  });

  it('leaves fully funded commitments out', () => {
    fc.assert(
      fc.property(fundAndCall, ([list, call]) => {
        const called = planProRataCall(list, call).planned.map((p) => p.commitment.id);
        const fullyFunded = list.filter((c) => c.unfundedCommitment === '0.00').map((c) => c.id);
        expect(called.filter((id) => fullyFunded.includes(id))).toEqual([]);
      }),
      RUNS
    );
  });

  it('rounds a call given in fractions of a cent to the nearest cent before splitting it', () => {
    fc.assert(
      fc.property(fundAndCall, fc.integer({ min: 0, max: 99 }), ([list, call, ], fraction) => {
        const fractional = call.minus(CENT).add(money(fraction).div(100));
        fc.pre(fractional.gte(CENT));
        const { planned } = planProRataCall(list, fractional);
        expect(sum(planned.map((p) => p.amount)).toFixed(2)).toBe(fractional.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2));
      }),
      RUNS
    );
  });

  it('refuses a call larger than the unfunded total', () => {
    fc.assert(
      fc.property(commitments, fc.integer({ min: 1, max: 1_000_000_000 }), (list, excess) => {
        expect(() => planProRataCall(list, unfundedOf(list).add(money(excess)))).toThrow(/unfunded/);
      }),
      RUNS
    );
  });
});
