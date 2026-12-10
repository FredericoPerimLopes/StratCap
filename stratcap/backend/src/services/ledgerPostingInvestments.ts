// Automatic postings for portfolio investments: cost in, changes in fair value, exits.
import { Decimal } from 'decimal.js';
import { Op, Transaction } from 'sequelize';
import Investment from '../models/Investment';
import InvestmentEvent from '../models/InvestmentEvent';
import { JournalEntryLineItem } from '../models/JournalEntry';
import { Posted, PostingLine, findPosting, inTransaction, post, reversePostings, toDay } from './ledgerCore';

export interface InvestmentBooks {
  /** Cost still carried in investments at cost. */
  cost: Decimal;
  /** Fair value above (or below) that cost, carried in unrealized appreciation. */
  unrealized: Decimal;
  /** Gains less losses taken on exits and write-offs so far. */
  realized: Decimal;
}

type BookEvent = Pick<InvestmentEvent, 'eventType' | 'amount' | 'remainingValue'>;

/**
 * What the ledger carries for an investment after its events, applied in order.
 * A realization relieves cost in the proportion sold: proceeds / (proceeds + value still held),
 * and all remaining cost on a full exit. The gain or loss is proceeds less the cost relieved.
 */
export function investmentBooks(initialCost: Decimal.Value, events: BookEvent[]): InvestmentBooks {
  const books: InvestmentBooks = { cost: new Decimal(initialCost), unrealized: new Decimal(0), realized: new Decimal(0) };
  for (const event of events) {
    if (event.eventType === 'valuation') {
      books.unrealized = new Decimal(event.amount).minus(books.cost);
    } else if (event.eventType === 'realization') {
      const proceeds = new Decimal(event.amount);
      const held = new Decimal(event.remainingValue ?? 0);
      const relieved = held.isZero() ? books.cost : books.cost.times(proceeds).dividedBy(proceeds.plus(held)).toDecimalPlaces(2);
      books.realized = books.realized.plus(proceeds.minus(relieved));
      books.cost = books.cost.minus(relieved);
      books.unrealized = held.minus(books.cost);
    } else {
      books.realized = books.realized.minus(books.cost);
      books.cost = new Decimal(0);
      books.unrealized = new Decimal(0);
    }
  }
  return books;
}

/** A debit on `debitWhenPositive` and a credit on the other account, or the reverse for a negative amount. */
const pair = (value: Decimal, debitWhenPositive: PostingLine['account'], creditWhenPositive: PostingLine['account'], investmentId: number): PostingLine[] =>
  value.isZero() ? [] : value.isPositive()
    ? [{ account: debitWhenPositive, debit: value, investmentId }, { account: creditWhenPositive, credit: value, investmentId }]
    : [{ account: creditWhenPositive, debit: value.abs(), investmentId }, { account: debitWhenPositive, credit: value.abs(), investmentId }];

/**
 * Keeps the investment's cost entry in step with it: Dr investments at cost / Cr cash on the
 * investment date. Called when an investment is created and again when its cost or date is
 * corrected, which mirrors the old entry and posts the new one.
 */
export async function investmentRecorded(investment: Investment, transaction?: Transaction): Promise<Posted> {
  return inTransaction(transaction, async (t) => {
    const cost = new Decimal(investment.initialCost).toFixed(2);
    const date = toDay(investment.investmentDate);
    const event = `cost:${date}:${cost}`;
    const stale = (await findPosting('investment', investment.id, { [Op.like]: 'cost:%' }, t))
      .filter((entry) => entry.sourceEvent !== event);
    if (stale.length) {
      await reversePostings(
        { type: 'investment', id: investment.id, events: stale.map((entry) => entry.sourceEvent!) },
        `Cost or date of ${investment.code} corrected`, t
      );
    }
    return post({
      fundId: investment.fundId,
      date,
      description: `Investment in ${investment.name} (${investment.code}) at cost`,
      reference: investment.code,
      source: { type: 'investment', id: investment.id, event },
      metadata: { investmentId: investment.id },
      lines: [
        { account: 'investments_at_cost', debit: cost, investmentId: investment.id },
        { account: 'cash', credit: cost, investmentId: investment.id },
      ],
    }, t);
  });
}

/** An investment deleted before anything was recorded on it: its cost entry is mirrored. */
export async function investmentRemoved(investment: Investment, transaction?: Transaction): Promise<void> {
  await inTransaction(transaction, async (t) => {
    const live = await findPosting('investment', investment.id, { [Op.like]: 'cost:%' }, t);
    await reversePostings(
      { type: 'investment', id: investment.id, events: live.map((entry) => entry.sourceEvent!) },
      `Investment ${investment.code} deleted`, t
    );
    // The lines stay; only their link to the row that is about to go is cleared.
    await JournalEntryLineItem.update({ investmentId: null as any }, { where: { investmentId: investment.id }, transaction: t });
  });
}

/**
 * A valuation, realization or write-off just recorded. `events` is every event of the
 * investment including the new one.
 *   valuation    Dr/Cr unrealized appreciation against unrealized gain (loss), for the change in value
 *   realization  Dr cash, Cr investments at cost for the cost relieved, the difference to realized
 *                gain (loss), and unrealized appreciation reset to what is still held
 *   write-off    Dr realized gain (loss) / Cr investments at cost for the remaining cost, and
 *                unrealized appreciation cleared
 */
export async function investmentEventRecorded(
  investment: Investment,
  events: InvestmentEvent[],
  event: InvestmentEvent,
  transaction?: Transaction
): Promise<Posted> {
  return inTransaction(transaction, async (t) => {
    await investmentRecorded(investment, t);
    const ordered = [...events].sort((a, b) => (a.eventDate === b.eventDate ? a.id - b.id : a.eventDate < b.eventDate ? -1 : 1));
    const at = ordered.findIndex((row) => row.id === event.id);
    const before = investmentBooks(investment.initialCost, ordered.slice(0, at));
    const after = investmentBooks(investment.initialCost, ordered.slice(0, at + 1));
    const id = investment.id;
    const relieved = before.cost.minus(after.cost);
    const realized = after.realized.minus(before.realized);
    const proceeds = event.eventType === 'realization' ? new Decimal(event.amount) : new Decimal(0);

    const lines: PostingLine[] = [
      { account: 'cash', debit: proceeds, investmentId: id },
      { account: 'investments_at_cost', credit: relieved, investmentId: id },
      ...(realized.isNegative()
        ? [{ account: 'realized_gain_loss' as const, debit: realized.abs(), investmentId: id }]
        : [{ account: 'realized_gain_loss' as const, credit: realized, investmentId: id }]),
      ...pair(after.unrealized.minus(before.unrealized), 'unrealized_appreciation', 'unrealized_gain_loss', id),
    ];
    const what = { valuation: 'Valuation of', realization: 'Realization of', write_off: 'Write-off of' }[event.eventType];
    return post({
      fundId: investment.fundId,
      date: event.eventDate,
      description: `${what} ${investment.name} (${investment.code})`,
      reference: investment.code,
      source: { type: 'investment_event', id: event.id, event: 'recorded' },
      metadata: { investmentId: id, investmentEventId: event.id, eventType: event.eventType },
      userId: event.createdBy,
      lines,
    }, t);
  });
}
