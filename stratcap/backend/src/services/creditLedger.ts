// Reads a facility's history from the database for creditAccrual, and locks the facility.
// Every change to a facility's balances takes the facility row lock first, which also
// serializes changes to its drawdowns and paydowns.
import { Transaction } from 'sequelize';
import { Decimal } from 'decimal.js';
import { CreditFacility } from '../models/CreditFacility';
import { CreditDrawdown } from '../models/CreditDrawdown';
import { CreditPaydown } from '../models/CreditPaydown';
import { AppError } from '../middleware/errorHandler';
import { allocatePayment, computePosition, LedgerInput, TermsEntry, totalOwed } from './creditAccrual';

export const toDay = (value: Date | string): string => new Date(value).toISOString().slice(0, 10);
export const fromDay = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

type TermsSource = Pick<CreditFacility, 'totalCommitment' | 'interestRate' | 'commitmentFeeRate' | 'utilizationFeeRate'>;

// Normalized, so that "0.065500" from the database equals "0.0655" from a form.
const plain = (value?: string | null): string | null =>
  value && !new Decimal(value).isZero() ? new Decimal(value).toString() : null;

export const termsOf = (facility: TermsSource, date: string): TermsEntry => ({
  date,
  commitment: new Decimal(facility.totalCommitment).toFixed(2),
  interestRate: plain(facility.interestRate) ?? '0',
  commitmentFeeRate: plain(facility.commitmentFeeRate),
  utilizationFeeRate: plain(facility.utilizationFeeRate),
});

export async function hasActivity(facilityId: number, transaction?: Transaction): Promise<boolean> {
  const draws = await CreditDrawdown.count({ where: { facilityId, status: 'funded' }, transaction });
  const paydowns = await CreditPaydown.count({ where: { facilityId, status: 'completed' }, transaction });
  return draws + paydowns > 0;
}

export async function lockFacility(facilityId: number, transaction: Transaction): Promise<CreditFacility> {
  const facility = await CreditFacility.findByPk(facilityId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!facility) throw new AppError(`Credit facility ${facilityId} not found`, 404);
  return facility;
}

export async function loadLedger(facility: CreditFacility, asOf: string, transaction?: Transaction): Promise<LedgerInput> {
  const draws = await CreditDrawdown.findAll({ where: { facilityId: facility.id, status: 'funded' }, transaction });
  const paydowns = await CreditPaydown.findAll({ where: { facilityId: facility.id, status: 'completed' }, transaction });
  const maturity = toDay(facility.maturityDate);
  const terminated = facility.terminationDate ? toDay(facility.terminationDate) : null;

  return {
    terms: facility.termsHistory?.length ? facility.termsHistory : [termsOf(facility, toDay(facility.effectiveDate))],
    draws: draws.map((d) => ({ date: toDay(d.fundingDate!), amount: String(d.drawdownAmount) })),
    payments: paydowns.map((p) => ({
      date: toDay(p.paymentDate),
      principal: String(p.principalAmount),
      interest: String(p.interestAmount),
      fees: String(p.feesAmount),
    })),
    // The commitment fee stops when the facility ends, however it ends.
    maturityDate: terminated && terminated < maturity ? terminated : maturity,
    asOf,
  };
}

const lastActivityDay = (ledger: LedgerInput): string | null =>
  [...ledger.draws, ...ledger.payments].map((e) => e.date).sort().pop() ?? null;

// History stays in date order, so what was accrued and paid before never has to be redone.
export function assertActivityDay(facility: CreditFacility, ledger: LedgerInput, day: string, label: string): void {
  const effective = toDay(facility.effectiveDate);
  const last = lastActivityDay(ledger);
  if (day < effective) throw new AppError(`${label} date is before the facility's effective date ${effective}`, 400);
  if (last && day < last) throw new AppError(`${label} date is before the latest activity on ${last}`, 400);
}

export function assertNotFuture(day: string, label: string): void {
  if (day > toDay(new Date())) throw new AppError(`${label} date ${day} is in the future`, 400);
}

// Where the facility stands on a day. With `amount`, also how a payment of it would be applied.
export async function getPosition(facility: CreditFacility, asOf: string, amount?: string, transaction?: Transaction) {
  const ledger = await loadLedger(facility, asOf, transaction);
  const position = computePosition(ledger);
  const allocation = amount ? allocatePayment(position, amount) : undefined;
  const upfront = (facility.upfrontFees || []).reduce((sum, c) => sum.plus(c.amount), new Decimal(0));

  return {
    asOf,
    totalCommitment: position.commitment.toFixed(2),
    outstandingBalance: position.outstanding.toFixed(2),
    availableAmount: position.commitment.minus(position.outstanding).toFixed(2),
    interestDue: position.interestDue.toFixed(2),
    feesDue: position.feesDue.toFixed(2),
    totalOwed: totalOwed(position).toFixed(2),
    upfrontFeesCharged: upfront.toFixed(2),
    lastActivityDate: lastActivityDay(ledger),
    allocation: allocation && {
      fees: allocation.fees.toFixed(2),
      interest: allocation.interest.toFixed(2),
      principal: allocation.principal.toFixed(2),
    },
  };
}
