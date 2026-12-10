// The rules every journal entry goes through, whoever writes it: the fund's chart of accounts,
// balanced lines in whole cents, the closed-period check, entry numbers and mirror reversals.
import { Decimal } from 'decimal.js';
import { Op, Transaction } from 'sequelize';
import sequelize from '../db/database';
import Fund from '../models/Fund';
import { GLAccount } from '../models/GLAccount';
import { JournalEntry, JournalEntryLineItem } from '../models/JournalEntry';
import { GLPeriodClose } from '../models/GLPeriodClose';
import { AppError } from '../middleware/errorHandler';

export const toDay = (value: Date | string): string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : new Date(value).toISOString().slice(0, 10);
export const today = (): string => toDay(new Date());

type AccountType = GLAccount['accountType'];
type Category = GLAccount['category'];

export const DEFAULT_CATEGORY: Record<AccountType, Category> = {
  asset: 'current_assets',
  liability: 'current_liabilities',
  equity: 'equity',
  revenue: 'operating_revenue',
  expense: 'operating_expenses',
};
const NORMAL_BALANCE: Record<AccountType, 'debit' | 'credit'> = {
  asset: 'debit', expense: 'debit', liability: 'credit', equity: 'credit', revenue: 'credit',
};
export const normalBalance = (type: AccountType) => NORMAL_BALANCE[type];

interface StarterAccount {
  key: string;
  number: string;
  name: string;
  type: AccountType;
  category?: Category;
  /** Where the account's balance normally sits, when it is not the side its type implies. */
  normal?: 'debit' | 'credit';
}

/** The accounts a fund's books start with. Automatic postings find them by `key`. */
export const STARTER_ACCOUNTS = [
  { key: 'cash', number: '1000', name: 'Cash', type: 'asset' },
  { key: 'capital_call_receivable', number: '1100', name: 'Capital call receivable', type: 'asset' },
  { key: 'investments_at_cost', number: '1200', name: 'Investments at cost', type: 'asset', category: 'non_current_assets' },
  { key: 'unrealized_appreciation', number: '1210', name: 'Unrealized appreciation (depreciation) on investments', type: 'asset', category: 'non_current_assets' },
  { key: 'distributions_payable', number: '2000', name: 'Distributions payable', type: 'liability' },
  { key: 'withholding_payable', number: '2010', name: 'Withholding and deductions payable', type: 'liability' },
  { key: 'management_fee_payable', number: '2200', name: 'Management fee payable', type: 'liability' },
  { key: 'interest_payable', number: '2300', name: 'Interest payable', type: 'liability' },
  { key: 'credit_facility_payable', number: '2500', name: 'Credit facility payable', type: 'liability', category: 'non_current_liabilities' },
  { key: 'contributions', number: '3000', name: "Partners' capital – contributions", type: 'equity' },
  { key: 'distributions', number: '3100', name: "Partners' capital – distributions", type: 'equity', normal: 'debit' },
  { key: 'realized_gain_loss', number: '4000', name: 'Realized gain (loss) on investments', type: 'revenue', category: 'non_operating_revenue' },
  { key: 'unrealized_gain_loss', number: '4100', name: 'Unrealized gain (loss) on investments', type: 'revenue', category: 'non_operating_revenue' },
  { key: 'other_income', number: '4900', name: 'Other income', type: 'revenue', category: 'non_operating_revenue' },
  { key: 'management_fee_expense', number: '6000', name: 'Management fee expense', type: 'expense' },
  { key: 'interest_expense', number: '6200', name: 'Interest expense', type: 'expense', category: 'non_operating_expenses' },
  { key: 'credit_facility_fees', number: '6300', name: 'Credit facility fees', type: 'expense', category: 'non_operating_expenses' },
  { key: 'other_expenses', number: '6900', name: 'Other expenses', type: 'expense' },
] as const satisfies readonly StarterAccount[];

export type AccountKey = (typeof STARTER_ACCOUNTS)[number]['key'];

/**
 * Makes postings to one fund's books take turns for the rest of the transaction, so the chart
 * is set up once and a posting cannot slip in beside a period close. An advisory lock, because
 * it must not tangle with the row locks the calling services already hold.
 */
export async function lockBooks(fundId: number, transaction: Transaction): Promise<void> {
  await sequelize.query('SELECT pg_advisory_xact_lock(7461, :fundId)', { replacements: { fundId }, transaction });
}

/** The fund's starter accounts by key, creating any that are missing. Safe to repeat. */
export async function ensureChart(fundId: number, transaction: Transaction): Promise<Record<AccountKey, GLAccount>> {
  await lockBooks(fundId, transaction);
  if (!(await Fund.findByPk(fundId, { transaction }))) throw new AppError('Fund not found', 404);
  const existing = await GLAccount.findAll({ where: { fundId }, transaction });
  const chart = {} as Record<AccountKey, GLAccount>;
  for (const starter of STARTER_ACCOUNTS as readonly StarterAccount[]) {
    let account = existing.find((row) => row.systemKey === starter.key);
    if (!account) {
      // An account the fund already keeps under this number becomes the one postings use.
      const sameNumber = existing.find((row) => row.accountNumber === starter.number);
      if (sameNumber && (sameNumber.systemKey || sameNumber.accountType !== starter.type)) {
        throw new AppError(
          `Account ${starter.number} (${sameNumber.accountName}) is in the way of the starter account "${starter.name}". Renumber it, then set up the accounts again.`,
          409
        );
      }
      account = sameNumber
        ? await sameNumber.update({ systemKey: starter.key, isActive: true }, { transaction })
        : await GLAccount.create({
          fundId,
          systemKey: starter.key,
          accountNumber: starter.number,
          accountName: starter.name,
          accountType: starter.type,
          category: starter.category ?? DEFAULT_CATEGORY[starter.type],
          normalBalance: starter.normal ?? NORMAL_BALANCE[starter.type],
          isActive: true,
          requiresSubAccount: false,
          allowsDirectPosting: true,
        }, { transaction });
    }
    chart[starter.key as AccountKey] = account;
  }
  return chart;
}

/** The last day a fund's books are closed through, or null when every period is open. */
export async function closedThrough(fundId: number, transaction?: Transaction): Promise<string | null> {
  const last = await GLPeriodClose.findOne({ where: { fundId, status: 'closed' }, order: [['periodEnd', 'DESC']], transaction });
  return last ? toDay(last.periodEnd) : null;
}

export async function assertOpen(fundId: number | null | undefined, day: string, transaction?: Transaction): Promise<void> {
  if (!fundId) return;
  const closed = await closedThrough(fundId, transaction);
  if (closed && day <= closed) {
    throw new AppError(
      `The fund's books are closed through ${closed}, so nothing can be posted dated ${day}. Reopen the period or use a later date.`,
      409
    );
  }
}

export interface EntryLine {
  glAccountId: number;
  debit?: Decimal.Value | null;
  credit?: Decimal.Value | null;
  description?: string | null;
  reference?: string | null;
  investorId?: number | null;
  investmentId?: number | null;
  metadata?: Record<string, any>;
}

export interface EntryInput {
  fundId?: number | null;
  entryDate: string;
  description: string;
  reference?: string | null;
  sourceType: string;
  sourceId?: string | null;
  sourceEvent?: string | null;
  status: 'draft' | 'posted';
  userId?: number | null;
  metadata?: Record<string, any>;
  lines: EntryLine[];
}

const cents = (value: Decimal.Value | null | undefined, what: string): Decimal => {
  let amount: Decimal;
  try {
    amount = new Decimal(value === undefined || value === null || value === '' ? 0 : value);
  } catch {
    throw new AppError(`${what} must be a number`, 400);
  }
  if (!amount.isFinite()) throw new AppError(`${what} must be a number`, 400);
  if (amount.isNegative()) throw new AppError(`${what} cannot be negative`, 400);
  if (!amount.equals(amount.toDecimalPlaces(2))) throw new AppError(`${what} has more than two decimals`, 400);
  return amount;
};

/** Checks the lines and returns them in cents with the entry's total. Debits must equal credits. */
export async function checkLines(input: Pick<EntryInput, 'fundId' | 'lines'>, transaction?: Transaction) {
  if (input.lines.length < 2) throw new AppError('A journal entry needs at least two lines', 400);
  // Lock referenced accounts in deterministic ID order with SHARE so deactivation (FOR UPDATE) cannot race with writes.
  const accountIds = [...new Set(input.lines.map((line) => line.glAccountId))].sort((a, b) => a - b);
  const accounts = new Map(
    (await GLAccount.findAll({
      where: { id: accountIds },
      order: [['id', 'ASC']],
      ...(transaction ? { transaction, lock: transaction.LOCK.SHARE } : {}),
    }))
      .map((account) => [account.id, account])
  );
  let debits = new Decimal(0);
  let credits = new Decimal(0);
  const lines = input.lines.map((line, index) => {
    const label = `Line ${index + 1}`;
    const account = accounts.get(line.glAccountId);
    if (!account) throw new AppError(`${label}: GL account ${line.glAccountId} not found`, 400);
    if (!account.canPostDirectly()) throw new AppError(`${label}: account ${account.accountNumber} ${account.accountName} is inactive or does not take postings`, 400);
    if (account.fundId && account.fundId !== (input.fundId ?? null)) {
      throw new AppError(`${label}: account ${account.accountNumber} ${account.accountName} belongs to another fund's books`, 400);
    }
    const debit = cents(line.debit, `${label} debit`);
    const credit = cents(line.credit, `${label} credit`);
    if (debit.isZero() === credit.isZero()) throw new AppError(`${label} needs a debit or a credit, not both and not neither`, 400);
    debits = debits.plus(debit);
    credits = credits.plus(credit);
    return { ...line, debit, credit };
  });
  if (!debits.equals(credits)) {
    throw new AppError(`The entry does not balance: debits ${debits.toFixed(2)}, credits ${credits.toFixed(2)}`, 400);
  }
  return { lines, total: debits };
}

const entryNumber = (day: string, id: number) => `JE${day.slice(0, 4)}${day.slice(5, 7)}-${String(id).padStart(6, '0')}`;

async function writeLines(entry: JournalEntry, lines: Awaited<ReturnType<typeof checkLines>>['lines'], transaction: Transaction) {
  await JournalEntryLineItem.bulkCreate(lines.map((line, index) => ({
    journalEntryId: entry.id,
    lineNumber: index + 1,
    glAccountId: line.glAccountId,
    debitAmount: line.debit.toFixed(2),
    creditAmount: line.credit.toFixed(2),
    description: line.description ?? undefined,
    reference: line.reference ?? undefined,
    fundId: entry.fundId,
    investorId: line.investorId ?? undefined,
    investmentId: line.investmentId ?? undefined,
    metadata: line.metadata,
  })), { transaction });
}

/** Writes one balanced entry. A posted entry must be dated in an open period. */
export async function writeEntry(input: EntryInput, transaction: Transaction): Promise<JournalEntry> {
  const entryDate = toDay(input.entryDate);
  if (input.fundId) await lockBooks(input.fundId, transaction);
  const { lines, total } = await checkLines(input, transaction);
  if (input.status === 'posted') await assertOpen(input.fundId, entryDate, transaction);

  const entry = await JournalEntry.create({
    // The number is built from the row's id, so it is set once the row exists.
    entryNumber: `NEW-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    entryDate: entryDate as any,
    description: input.description,
    reference: input.reference ?? undefined,
    sourceType: input.sourceType,
    sourceId: input.sourceId ?? undefined,
    sourceEvent: input.sourceEvent ?? null,
    status: input.status,
    totalDebitAmount: total.toFixed(2),
    totalCreditAmount: total.toFixed(2),
    fundId: input.fundId ?? undefined,
    createdBy: input.userId ?? null,
    postedBy: input.status === 'posted' ? input.userId ?? undefined : undefined,
    postedAt: input.status === 'posted' ? new Date() : undefined,
    metadata: input.metadata,
  }, { transaction });
  await entry.update({ entryNumber: entryNumber(entryDate, entry.id) }, { transaction });
  await writeLines(entry, lines, transaction);
  return entry;
}

/** Replaces a draft's header and lines. Posted entries never change. */
export async function rewriteDraft(
  entry: JournalEntry,
  input: Pick<EntryInput, 'fundId' | 'entryDate' | 'description' | 'reference' | 'lines'>,
  transaction: Transaction
): Promise<void> {
  if (entry.status !== 'draft') throw new AppError(`A ${entry.status} entry cannot be edited. Reverse it and enter a new one.`, 409);
  const { lines, total } = await checkLines(input, transaction);
  await entry.update({
    fundId: input.fundId ?? (null as any),
    entryDate: toDay(input.entryDate) as any,
    description: input.description,
    reference: input.reference ?? (null as any),
    totalDebitAmount: total.toFixed(2),
    totalCreditAmount: total.toFixed(2),
  }, { transaction });
  await JournalEntryLineItem.destroy({ where: { journalEntryId: entry.id }, transaction });
  await writeLines(entry, lines, transaction);
}

export async function postDraft(entry: JournalEntry, userId: number | null, transaction: Transaction): Promise<void> {
  if (entry.status !== 'draft') throw new AppError(`This entry is already ${entry.status}`, 409);
  if (entry.fundId) await lockBooks(entry.fundId, transaction);
  const lines = await JournalEntryLineItem.findAll({ where: { journalEntryId: entry.id }, order: [['lineNumber', 'ASC']], transaction });
  await checkLines({
    fundId: entry.fundId,
    lines: lines.map((line) => ({ glAccountId: line.glAccountId, debit: line.debitAmount, credit: line.creditAmount })),
  }, transaction);
  await assertOpen(entry.fundId, toDay(entry.entryDate), transaction);
  await entry.update({ status: 'posted', postedBy: userId ?? undefined, postedAt: new Date() }, { transaction });
}

/**
 * Reverses a posted entry with a mirror entry: the same lines with debits and credits swapped.
 * The original stays in the ledger, marked reversed and linked to its mirror.
 */
export async function reverseEntry(
  entryId: number,
  options: { reason: string; date?: string; userId?: number | null; sourceType?: string },
  transaction: Transaction
): Promise<JournalEntry> {
  const original = await JournalEntry.findByPk(entryId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!original) throw new AppError('Journal entry not found', 404);
  if (original.status === 'draft') throw new AppError('A draft has not been posted, so there is nothing to reverse. Edit or delete it.', 409);
  if (original.status === 'reversed' || original.reversalId) throw new AppError(`Entry ${original.entryNumber} is already reversed`, 409);
  if (original.metadata?.reversalOf) throw new AppError(`Entry ${original.entryNumber} is itself a reversal and cannot be reversed`, 409);

  const lines = await JournalEntryLineItem.findAll({ where: { journalEntryId: original.id }, order: [['lineNumber', 'ASC']], transaction });
  const date = options.date ? toDay(options.date) : today();
  if (date < toDay(original.entryDate)) {
    throw new AppError(`A reversal cannot be dated before the entry it reverses (${toDay(original.entryDate)})`, 400);
  }
  if (original.fundId) await lockBooks(original.fundId, transaction);
  await assertOpen(original.fundId, date, transaction);

  const total = new Decimal(original.totalDebitAmount);
  const mirror = await JournalEntry.create({
    entryNumber: `NEW-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    entryDate: date as any,
    description: `Reversal of ${original.entryNumber}: ${options.reason}`,
    reference: original.reference,
    sourceType: options.sourceType ?? original.sourceType,
    sourceId: original.sourceId,
    sourceEvent: original.sourceEvent ? `reversal:${original.id}` : null,
    status: 'posted',
    totalDebitAmount: total.toFixed(2),
    totalCreditAmount: total.toFixed(2),
    fundId: original.fundId,
    createdBy: options.userId ?? null,
    postedBy: options.userId ?? undefined,
    postedAt: new Date(),
    metadata: { ...original.metadata, reversalOf: original.id, reversalOfNumber: original.entryNumber, reversalReason: options.reason },
  }, { transaction });
  await mirror.update({ entryNumber: entryNumber(date, mirror.id) }, { transaction });
  await JournalEntryLineItem.bulkCreate(lines.map((line) => ({
    journalEntryId: mirror.id,
    lineNumber: line.lineNumber,
    glAccountId: line.glAccountId,
    debitAmount: new Decimal(line.creditAmount).toFixed(2),
    creditAmount: new Decimal(line.debitAmount).toFixed(2),
    description: line.description,
    reference: line.reference,
    fundId: line.fundId,
    investorId: line.investorId,
    investmentId: line.investmentId,
    metadata: { ...line.metadata, reversalOf: line.id },
  })), { transaction });

  await original.update({
    status: 'reversed',
    reversalId: mirror.id,
    reversedBy: options.userId ?? undefined,
    reversedAt: new Date(),
    reversalReason: options.reason,
  }, { transaction });
  return mirror;
}

/** The live automatic entries of a source record for the given event or events. */
export function findPosting(sourceType: string, sourceId: number | string, sourceEvent: string | string[] | { [Op.like]: string }, transaction?: Transaction) {
  return JournalEntry.findAll({
    where: { sourceType, sourceId: String(sourceId), sourceEvent, status: { [Op.ne]: 'reversed' } },
    order: [['id', 'ASC']],
    transaction,
  });
}

// ---- Automatic postings ----

export interface PostingLine {
  account: AccountKey;
  debit?: Decimal.Value;
  credit?: Decimal.Value;
  investorId?: number;
  investmentId?: number;
  description?: string;
}

export interface Posting {
  fundId: number;
  date: string;
  description: string;
  reference?: string;
  source: { type: string; id: number; event: string };
  lines: PostingLine[];
  metadata?: Record<string, any>;
  userId?: number | null;
}

export interface Posted {
  /** The entry for this event; null when there was nothing to post (every amount was zero). */
  entry: JournalEntry | null;
  /** False when the event had already been posted and this call changed nothing. */
  created: boolean;
}

export const inTransaction = <T>(transaction: Transaction | undefined, work: (transaction: Transaction) => Promise<T>): Promise<T> =>
  transaction ? work(transaction) : sequelize.transaction(work);

export const amount = (value: Decimal.Value | null | undefined) => new Decimal(value || 0).toDecimalPlaces(2);
export const accountNumber = (key: AccountKey) => STARTER_ACCOUNTS.find((account) => account.key === key)!.number;
const laterOf = (a: string, b: string) => (a > b ? a : b);

/** Posts one event to the fund's books, unless it is already there. */
export async function post(posting: Posting, transaction: Transaction): Promise<Posted> {
  await lockBooks(posting.fundId, transaction);
  const [existing] = await findPosting(posting.source.type, posting.source.id, posting.source.event, transaction);
  if (existing) return { entry: existing, created: false };

  const lines = posting.lines.filter((line) => !amount(line.debit).isZero() || !amount(line.credit).isZero());
  if (!lines.length) return { entry: null, created: false };

  const chart = await ensureChart(posting.fundId, transaction);
  const entry = await writeEntry({
    fundId: posting.fundId,
    entryDate: posting.date,
    description: posting.description,
    reference: posting.reference,
    sourceType: posting.source.type,
    sourceId: String(posting.source.id),
    sourceEvent: posting.source.event,
    status: 'posted',
    userId: posting.userId,
    metadata: { ...posting.metadata, automatic: true },
    lines: lines.map((line) => ({
      glAccountId: chart[line.account].id,
      debit: amount(line.debit),
      credit: amount(line.credit),
      investorId: line.investorId,
      investmentId: line.investmentId,
      description: line.description,
    })),
  }, transaction);
  return { entry, created: true };
}

/** Mirrors every live entry of a source record whose event matches, newest first. */
export async function reversePostings(
  source: { type: string; id: number; events: string[] },
  reason: string,
  transaction: Transaction,
  userId?: number | null
): Promise<JournalEntry[]> {
  const live = await findPosting(source.type, source.id, source.events, transaction);
  const mirrors: JournalEntry[] = [];
  for (const entry of live.reverse()) {
    mirrors.push(await reverseEntry(entry.id, { reason, date: laterOf(today(), toDay(entry.entryDate)), userId }, transaction));
  }
  return mirrors;
}
