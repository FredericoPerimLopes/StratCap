// What a credit facility owes on a date, worked out from its history. Pure: no database.
//
// Day count is actual/365. Money accrues from a day (inclusive) to the as-of day (exclusive):
//   interest         on the drawn balance, from each funding date
//   utilization fee  on the drawn balance
//   commitment fee   on the unused commitment, from the effective date until maturity
// A payment goes to fees, then interest, then principal.
import { Decimal } from 'decimal.js';
import { AppError } from '../middleware/errorHandler';

// The terms in force from `date` onwards. Rates are fractions.
export interface TermsEntry {
  date: string; // YYYY-MM-DD
  commitment: string;
  interestRate: string;
  commitmentFeeRate?: string | null;
  utilizationFeeRate?: string | null;
}

export interface LedgerInput {
  terms: TermsEntry[]; // at least one; the first is dated the effective date
  draws: { date: string; amount: string }[]; // funded drawdowns
  payments: { date: string; principal: string; interest: string; fees: string }[]; // completed paydowns
  maturityDate: string;
  asOf: string;
}

export interface Position {
  asOf: string;
  commitment: Decimal;
  outstanding: Decimal;
  interestDue: Decimal;
  feesDue: Decimal;
}

export interface Allocation {
  fees: Decimal;
  interest: Decimal;
  principal: Decimal;
}

const sameTerms = (a: TermsEntry, b: TermsEntry): boolean =>
  a.commitment === b.commitment && a.interestRate === b.interestRate &&
  a.commitmentFeeRate === b.commitmentFeeRate && a.utilizationFeeRate === b.utilizationFeeRate;

// A change of terms applies from the day it is made, so it does not reprice the past.
// Before the facility takes effect there is no past, and the change replaces the terms.
export function amendTerms(history: TermsEntry[], current: TermsEntry): TermsEntry[] {
  const last = history[history.length - 1];
  if (sameTerms(last, current)) return history;
  const date = current.date < history[0].date ? history[0].date : current.date;
  return [...history.filter((t) => t.date < date), { ...current, date }];
}

// The smallest commitment in force on any day from `day` onwards.
export function lowestCommitmentFrom(history: TermsEntry[], day: string): Decimal {
  const inForce = history.filter((t) => t.date <= day).pop() ?? history[0];
  return Decimal.min(inForce.commitment, ...history.filter((t) => t.date > day).map((t) => t.commitment));
}

const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const total = (values: (string | Decimal)[]): Decimal => values.reduce<Decimal>((sum, v) => sum.plus(v), new Decimal(0));

export function computePosition({ terms, draws, payments, maturityDate, asOf }: LedgerInput): Position {
  const history = [...terms].sort((a, b) => a.date.localeCompare(b.date));
  const start = history[0].date;
  const termsOn = (day: string) => history.filter((t) => t.date <= day).pop() ?? history[0];
  const outstandingOn = (day: string) =>
    total(draws.filter((d) => d.date <= day).map((d) => d.amount))
      .minus(total(payments.filter((p) => p.date <= day).map((p) => p.principal)));

  // Nothing changes between two neighbouring breakpoints, so each span accrues at one rate.
  const breakpoints = [...new Set([...history, ...draws, ...payments].map((e) => e.date).concat(maturityDate, asOf))]
    .filter((day) => day >= start && day <= asOf)
    .sort();

  let interest = new Decimal(0);
  let fees = new Decimal(0);
  for (let i = 0; i + 1 < breakpoints.length; i++) {
    const day = breakpoints[i];
    const yearFraction = new Decimal(daysBetween(day, breakpoints[i + 1])).dividedBy(365);
    const { commitment, interestRate, commitmentFeeRate, utilizationFeeRate } = termsOn(day);
    const drawn = outstandingOn(day);
    interest = interest.plus(drawn.times(interestRate).times(yearFraction));
    fees = fees.plus(drawn.times(utilizationFeeRate || 0).times(yearFraction));
    if (day < maturityDate) {
      const unused = Decimal.max(new Decimal(commitment).minus(drawn), 0);
      fees = fees.plus(unused.times(commitmentFeeRate || 0).times(yearFraction));
    }
  }

  const paid = payments.filter((p) => p.date <= asOf);
  const due = (accrued: Decimal, alreadyPaid: Decimal) => Decimal.max(accrued.toDecimalPlaces(2).minus(alreadyPaid), 0);

  return {
    asOf,
    commitment: new Decimal(termsOn(asOf).commitment),
    outstanding: outstandingOn(asOf),
    interestDue: due(interest, total(paid.map((p) => p.interest))),
    feesDue: due(fees, total(paid.map((p) => p.fees))),
  };
}

export const totalOwed = (position: Position): Decimal => position.feesDue.plus(position.interestDue).plus(position.outstanding);

export function allocatePayment(position: Position, amount: string | Decimal): Allocation {
  const payment = new Decimal(amount);
  const owed = totalOwed(position);
  if (payment.greaterThan(owed)) {
    throw new AppError(`Payment of ${payment.toFixed(2)} exceeds the ${owed.toFixed(2)} owed on ${position.asOf}`, 400);
  }
  const fees = Decimal.min(payment, position.feesDue);
  const interest = Decimal.min(payment.minus(fees), position.interestDue);
  return { fees, interest, principal: payment.minus(fees).minus(interest) };
}
