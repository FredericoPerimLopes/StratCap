import { Decimal } from 'decimal.js';

/**
 * The true-up of a later close, as arithmetic only.
 *
 * Every earlier capital call is re-shared as if the commitments added at this close had
 * been there from the start. With T the fund's commitments after the close and P the
 * capital paid in on a call:
 *   - a commitment (or increase) of N pays a catch-up of P x N / T on that call;
 *   - the catch-up on a call goes back to the investors who funded it, in proportion to
 *     what each has paid in on that call;
 *   - the later investor also pays simple interest on each catch-up from the call's date
 *     to the close date (actual days / 365), shared among the same investors the same way.
 * Interest is not capital: it never counts towards paid-in capital or unfunded commitment.
 *
 * Rounding: a commitment's catch-up over all calls is its exact share rounded once to the
 * cent, and refunds over all investors add up to the catch-ups. The per-call figures are
 * fitted to those totals, so a per-call column can be a cent off its exact share.
 */
export interface PriorCall {
  id: number;
  /** The day interest runs from: the call's due date, or its event date when it has none. */
  date: string;
  /** Paid-in capital on this call by commitment, after any earlier true-up. */
  shares: Map<number, Decimal>;
}

export interface EqualizationInput {
  closeDate: string;
  rate: Decimal.Value;
  calls: PriorCall[];
  /** Commitments in the fund before this close, at their amounts before any increase. */
  existing: Array<{ commitmentId: number; amount: Decimal.Value }>;
  /** What this close adds: a new commitment's amount, or the amount of an increase. */
  lines: Array<{ commitmentId: number; amount: Decimal.Value }>;
}

export interface EqualizationRow {
  commitmentId: number;
  callId: number;
  kind: 'catch_up' | 'refund';
  capital: Decimal;
  interest: Decimal;
  days: number;
}

export interface EqualizationResult {
  totalCommitments: Decimal;
  rows: EqualizationRow[];
  capital: Decimal;
  interest: Decimal;
}

const ZERO = new Decimal(0);
const CENT = new Decimal('0.01');
const cents = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const add = (values: Decimal[]) => values.reduce((sum, value) => sum.plus(value), ZERO);

export const daysBetween = (from: string, to: string): number =>
  Math.max(0, Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86400000));

/** Splits `total` over `weights` in whole cents that add up to it: the largest remainders take the odd cents. */
export function shareOut(total: Decimal, weights: Decimal[]): Decimal[] {
  const weight = add(weights);
  if (weight.isZero() || total.isZero()) {
    return weights.map(() => ZERO);
  }
  const exact = weights.map((w) => total.times(w).div(weight));
  const shares = exact.map((value) => value.toDecimalPlaces(2, Decimal.ROUND_DOWN));
  const spare = total.minus(add(shares)).div(CENT).round().toNumber();
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value.minus(shares[index]) }))
    .sort((a, b) => b.remainder.comparedTo(a.remainder) || a.index - b.index);
  for (let i = 0; i < spare; i += 1) {
    const { index } = byRemainder[i % byRemainder.length];
    shares[index] = shares[index].plus(CENT);
  }
  return shares;
}

export function equalize(input: EqualizationInput): EqualizationResult {
  const rate = new Decimal(input.rate);
  const existing = input.existing.map((row) => ({ commitmentId: row.commitmentId, amount: new Decimal(row.amount) }));
  const lines = input.lines.map((row) => ({ commitmentId: row.commitmentId, amount: new Decimal(row.amount) }));
  const totalCommitments = add([...existing, ...lines].map((row) => row.amount));

  const holders = existing.map((row) => row.commitmentId);
  const calls = input.calls
    .map((call) => {
      const shares = holders.map((id) => Decimal.max(call.shares.get(id) ?? ZERO, ZERO));
      return { id: call.id, days: daysBetween(call.date, input.closeDate), shares, paid: add(shares) };
    })
    .filter((call) => call.paid.gt(0));

  const rows: EqualizationRow[] = [];
  const catchUpByCall = calls.map(() => ZERO);
  const interestByCall = calls.map(() => ZERO);

  for (const line of lines) {
    const fraction = line.amount.div(totalCommitments);
    let paidSoFar = ZERO;
    let chargedSoFar = ZERO;
    calls.forEach((call, k) => {
      paidSoFar = paidSoFar.plus(call.paid);
      const capital = cents(fraction.times(paidSoFar)).minus(chargedSoFar);
      chargedSoFar = chargedSoFar.plus(capital);
      const interest = cents(capital.times(rate).times(call.days).div(365));
      catchUpByCall[k] = catchUpByCall[k].plus(capital);
      interestByCall[k] = interestByCall[k].plus(interest);
      if (capital.gt(0) || interest.gt(0)) {
        rows.push({ commitmentId: line.commitmentId, callId: call.id, kind: 'catch_up', capital, interest, days: call.days });
      }
    });
  }

  // Each holder's refund over all calls, then its per-call figures fitted to that total.
  const exact = holders.map((_, i) => calls.map((call, k) => catchUpByCall[k].times(call.shares[i]).div(call.paid)));
  const refundTotals = shareOut(add(catchUpByCall), exact.map(add));
  const interestShares = calls.map((call, k) => shareOut(interestByCall[k], call.shares));

  holders.forEach((commitmentId, i) => {
    let exactSoFar = ZERO;
    let givenSoFar = ZERO;
    const perCall = calls.map((_, k) => {
      exactSoFar = exactSoFar.plus(exact[i][k]);
      const capital = cents(exactSoFar).minus(givenSoFar);
      givenSoFar = givenSoFar.plus(capital);
      return capital;
    });
    const odd = refundTotals[i].minus(givenSoFar);
    if (!odd.isZero() && perCall.length) {
      const largest = perCall.reduce((best, value, k) => (value.gt(perCall[best]) ? k : best), 0);
      perCall[largest] = perCall[largest].plus(odd);
    }
    calls.forEach((call, k) => {
      const interest = interestShares[k][i];
      if (perCall[k].gt(0) || interest.gt(0)) {
        rows.push({ commitmentId, callId: call.id, kind: 'refund', capital: perCall[k], interest, days: call.days });
      }
    });
  });

  return { totalCommitments, rows, capital: add(catchUpByCall), interest: add(interestByCall) };
}
