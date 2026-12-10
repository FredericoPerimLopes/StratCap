// Automatic postings for credit facilities. These only read the facility's history; they
// never change a facility, drawdown or paydown row.
import { Decimal } from 'decimal.js';
import { Op, Transaction } from 'sequelize';
import { CreditDrawdown } from '../models/CreditDrawdown';
import { CreditFacility } from '../models/CreditFacility';
import { CreditPaydown } from '../models/CreditPaydown';
import { computePosition } from './creditAccrual';
import { loadLedger } from './creditLedger';
import { Posted, findPosting, inTransaction, post, toDay } from './ledgerCore';

const nextDay = (day: string): string => new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);

/** Dr cash / Cr credit facility payable on the funding date. */
export async function drawdownFunded(drawdown: CreditDrawdown, facility: CreditFacility, transaction?: Transaction): Promise<Posted> {
  return inTransaction(transaction, (t) => post({
    fundId: facility.fundId,
    date: toDay(drawdown.fundingDate!),
    description: `Drawdown funded on ${facility.facilityName}`,
    reference: drawdown.fundingReference ?? undefined,
    source: { type: 'credit_drawdown', id: drawdown.id, event: 'funded' },
    metadata: { facilityId: facility.id, drawdownId: drawdown.id },
    lines: [
      { account: 'cash', debit: drawdown.drawdownAmount },
      { account: 'credit_facility_payable', credit: drawdown.drawdownAmount },
    ],
  }, t));
}

/**
 * Interest accrued and not yet in the ledger: Dr interest expense / Cr interest payable.
 * Works from the running total, so it can be called at any time and as often as wanted:
 * `upTo` is the first day not accrued (interest runs up to, not including, that day), and
 * only the difference from what earlier accruals posted is booked, dated `entryDate`.
 */
export async function interestAccrued(
  facility: CreditFacility,
  upTo: string,
  transaction?: Transaction,
  entryDate: string = upTo
): Promise<Posted> {
  return inTransaction(transaction, async (t) => {
    const ledger = await loadLedger(facility, upTo, t);
    const paid = ledger.payments.filter((payment) => payment.date <= upTo)
      .reduce((sum, payment) => sum.plus(payment.interest), new Decimal(0));
    const accrued = computePosition(ledger).interestDue.plus(paid);
    const earlier = await findPosting('credit_facility', facility.id, { [Op.like]: 'accrual:%' }, t);
    // An accrual entry credits interest payable; a correcting one (after terms change) debits it.
    const booked = earlier.reduce(
      (sum, entry) => (entry.metadata?.direction === 'decrease' ? sum.minus(entry.totalDebitAmount) : sum.plus(entry.totalDebitAmount)),
      new Decimal(0)
    );
    const change = accrued.minus(booked).toDecimalPlaces(2);
    const more = change.isPositive();
    return post({
      fundId: facility.fundId,
      date: entryDate,
      description: `Interest accrued on ${facility.facilityName} to ${entryDate}`,
      source: { type: 'credit_facility', id: facility.id, event: `accrual:${entryDate}:${accrued.toFixed(2)}` },
      metadata: { facilityId: facility.id, accruedToDate: accrued.toFixed(2), direction: more ? 'increase' : 'decrease' },
      lines: [
        { account: more ? 'interest_expense' : 'interest_payable', debit: change.abs() },
        { account: more ? 'interest_payable' : 'interest_expense', credit: change.abs() },
      ],
    }, t);
  });
}

/**
 * A payment to the facility, split the way the paydown row records it:
 * Dr credit facility fees (fees are expensed when paid), Dr interest payable (after interest
 * is accrued up to the payment day), Dr credit facility payable (principal) / Cr cash.
 */
export async function paydownProcessed(paydown: CreditPaydown, facility: CreditFacility, transaction?: Transaction): Promise<Posted> {
  return inTransaction(transaction, async (t) => {
    const day = toDay(paydown.paymentDate);
    await interestAccrued(facility, day, t);
    return post({
      fundId: facility.fundId,
      date: day,
      description: `Payment on ${facility.facilityName}`,
      reference: paydown.paymentReference ?? undefined,
      source: { type: 'credit_paydown', id: paydown.id, event: 'processed' },
      metadata: { facilityId: facility.id, paydownId: paydown.id },
      lines: [
        { account: 'credit_facility_fees', debit: paydown.feesAmount },
        { account: 'interest_payable', debit: paydown.interestAmount },
        { account: 'credit_facility_payable', debit: paydown.principalAmount },
        { account: 'cash', credit: paydown.paydownAmount },
      ],
    }, t);
  });
}

/**
 * A fund's facilities, locked. A period close takes these before the fund's books, the same
 * order a paydown takes its locks in.
 */
export function lockFundFacilities(fundId: number, transaction: Transaction): Promise<CreditFacility[]> {
  return CreditFacility.findAll({ where: { fundId }, order: [['id', 'ASC']], transaction, lock: transaction.LOCK.UPDATE });
}

/** Month-end accrual for the facilities, through the whole of `periodEnd`. Returns how many entries it posted. */
export async function accrueThroughPeriodEnd(facilities: CreditFacility[], periodEnd: string, transaction: Transaction): Promise<number> {
  let posted = 0;
  for (const facility of facilities) {
    if ((await interestAccrued(facility, nextDay(periodEnd), transaction, periodEnd)).created) posted++;
  }
  return posted;
}
