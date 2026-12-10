import { Decimal } from 'decimal.js';
import { Op, QueryTypes, WhereOptions } from 'sequelize';
import sequelize from '../db/database';
import Fund from '../models/Fund';
import InvestorEntity from '../models/InvestorEntity';
import { GLAccount } from '../models/GLAccount';
import { GLPeriodClose } from '../models/GLPeriodClose';
import { JournalEntry, JournalEntryLineItem } from '../models/JournalEntry';
import { AppError } from '../middleware/errorHandler';
import {
  DEFAULT_CATEGORY, EntryLine, closedThrough, ensureChart, lockBooks, normalBalance, postDraft, reverseEntry,
  rewriteDraft, toDay, today, writeEntry,
} from './ledgerCore';
import { accrueThroughPeriodEnd, lockFundFacilities } from './ledgerPostingCredit';

export interface EntryFilters {
  fundId?: number;
  from?: string;
  to?: string;
  source?: string;
  status?: string;
  page?: number;
  limit?: number;
}

/** The journal's source filter: a group of source types, or one exact source type. */
export const SOURCE_GROUPS: Record<string, string[]> = {
  manual: ['manual', 'adjustment', 'closing', 'import'],
  capital: ['capital_activity', 'capital_allocation', 'distribution_allocation'],
  fees: ['fee_calculation'],
  investments: ['investment', 'investment_event'],
  credit: ['credit_drawdown', 'credit_paydown', 'credit_facility'],
};

const lastDayOfMonth = (month: string): string => {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
};

const linesFrom = (lineItems: any[]): EntryLine[] => lineItems.map((line) => ({
  glAccountId: Number(line.glAccountId),
  debit: line.debitAmount,
  credit: line.creditAmount,
  description: line.description || null,
  reference: line.reference || null,
  investorId: line.investorId || null,
  investmentId: line.investmentId || null,
}));

const csvCell = (value: unknown): string => {
  const text = value === null || value === undefined ? '' : String(value);
  // A leading =, +, - or @ would run as a formula when the file is opened in a spreadsheet.
  const safe = /^[=+\-@]/.test(text) && Number.isNaN(Number(text)) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export class GeneralLedgerService {
  // ---- Chart of accounts ----

  /** A fund's accounts together with the accounts shared by every fund; without a fund, all of them. */
  async accounts(options: { fundId?: number; includeInactive?: boolean } = {}): Promise<GLAccount[]> {
    const where: WhereOptions = {};
    if (options.fundId) Object.assign(where, { [Op.or]: [{ fundId: options.fundId }, { fundId: null }] });
    if (!options.includeInactive) Object.assign(where, { isActive: true });
    return GLAccount.findAll({ where, order: [['accountNumber', 'ASC'], ['id', 'ASC']] });
  }

  async setUpAccounts(fundId: number): Promise<GLAccount[]> {
    await sequelize.transaction((transaction) => ensureChart(fundId, transaction));
    return this.accounts({ fundId, includeInactive: true });
  }

  async createAccount(body: Record<string, any>): Promise<GLAccount> {
    const fundId: number | null = body.fundId ?? null;
    if (fundId && !(await Fund.findByPk(fundId))) throw new AppError('Fund not found', 404);
    const accountNumber = String(body.accountNumber).trim();
    if (await GLAccount.findOne({ where: { fundId, accountNumber } })) {
      throw new AppError(`Account number ${accountNumber} already exists ${fundId ? "in this fund's books" : 'among the shared accounts'}`, 409);
    }
    const accountType: GLAccount['accountType'] = body.accountType;
    return GLAccount.create({
      fundId,
      accountNumber,
      accountName: String(body.accountName).trim(),
      accountType,
      category: body.category ?? DEFAULT_CATEGORY[accountType],
      subCategory: body.subCategory,
      normalBalance: normalBalance(accountType),
      description: body.description,
      isActive: true,
      requiresSubAccount: false,
      allowsDirectPosting: true,
    });
  }

  async updateAccount(id: number, body: Record<string, any>): Promise<GLAccount> {
    const account = await GLAccount.findByPk(id);
    if (!account) throw new AppError('GL account not found', 404);
    const changes: Record<string, unknown> = {};
    if (body.accountName !== undefined) changes.accountName = String(body.accountName).trim();
    if (body.description !== undefined) changes.description = body.description;
    return account.update(changes);
  }

  /** Deactivating keeps the account and its history; it only stops new lines being written to it. */
  async setAccountActive(id: number, isActive: boolean): Promise<GLAccount> {
    return sequelize.transaction(async (transaction) => {
      // Lock the account row so concurrent journal entry writes (which take SHARE locks on accounts) serialize cleanly.
      const account = await GLAccount.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!account) throw new AppError('GL account not found', 404);
      if (!isActive) {
        if (account.systemKey) {
          throw new AppError(`${account.accountNumber} ${account.accountName} is a starter account that automatic postings use, so it stays active`, 409);
        }
        const [row] = await sequelize.query<{ net: string; drafts: string }>(
          `SELECT COALESCE(SUM(l.debit_amount - l.credit_amount) FILTER (WHERE e.status <> 'draft'), 0) AS net,
                  COUNT(*) FILTER (WHERE e.status = 'draft') AS drafts
             FROM "JournalEntryLineItems" l JOIN "JournalEntries" e ON e.id = l.journal_entry_id
            WHERE l.gl_account_id = :id`,
          { replacements: { id }, type: QueryTypes.SELECT, transaction }
        );
        if (!new Decimal(row.net).isZero()) {
          throw new AppError(`${account.accountNumber} ${account.accountName} has a balance of ${new Decimal(row.net).toFixed(2)}. Move it to another account before deactivating.`, 409);
        }
        if (Number(row.drafts)) {
          throw new AppError(`${account.accountNumber} ${account.accountName} is used by ${row.drafts} draft entr${Number(row.drafts) === 1 ? 'y' : 'ies'}. Post or delete them first.`, 409);
        }
      }
      return account.update({ isActive }, { transaction });
    });
  }

  // ---- Journal ----

  private entryWhere(filters: EntryFilters): WhereOptions {
    const where: Record<string, unknown> = {};
    if (filters.fundId) where.fundId = filters.fundId;
    if (filters.from || filters.to) {
      where.entryDate = { ...(filters.from && { [Op.gte]: toDay(filters.from) }), ...(filters.to && { [Op.lte]: toDay(filters.to) }) };
    }
    if (filters.status) where.status = filters.status;
    if (filters.source === 'automatic') where.sourceEvent = { [Op.ne]: null };
    else if (filters.source) where.sourceType = SOURCE_GROUPS[filters.source] ?? filters.source;
    return where;
  }

  async entries(filters: EntryFilters) {
    const limit = Math.min(filters.limit || 50, 200);
    const page = Math.max(filters.page || 1, 1);
    const { rows, count } = await JournalEntry.findAndCountAll({
      where: this.entryWhere(filters),
      order: [['entryDate', 'DESC'], ['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
    });
    return { entries: rows, total: count, page, limit };
  }

  async entry(id: number) {
    const entry = await JournalEntry.findByPk(id, {
      include: [
        { model: JournalEntryLineItem, as: 'lineItems', include: [{ model: GLAccount, as: 'glAccount', attributes: ['id', 'accountNumber', 'accountName', 'accountType'] }] },
        { model: JournalEntry, as: 'reversalEntry', attributes: ['id', 'entryNumber', 'entryDate'] },
      ],
      order: [[{ model: JournalEntryLineItem, as: 'lineItems' }, 'lineNumber', 'ASC']],
    });
    if (!entry) throw new AppError('Journal entry not found', 404);
    const investorIds = [...new Set(entry.lineItems!.map((line) => line.investorId).filter(Boolean))] as number[];
    const investors = new Map(
      (investorIds.length ? await InvestorEntity.findAll({ where: { id: investorIds }, attributes: ['id', 'name'] }) : [])
        .map((investor) => [investor.id, investor.name])
    );
    const plain: any = entry.toJSON();
    plain.lineItems = plain.lineItems.map((line: any) => ({ ...line, investorName: line.investorId ? investors.get(line.investorId) ?? null : null }));
    return plain;
  }

  /** A hand-written entry. It is saved as a draft unless `post` is set. */
  async createEntry(body: Record<string, any>, userId?: number) {
    const entry = await sequelize.transaction((transaction) => writeEntry({
      fundId: body.fundId ?? null,
      entryDate: toDay(body.entryDate),
      description: body.description,
      reference: body.reference,
      sourceType: 'manual',
      status: body.post ? 'posted' : 'draft',
      userId,
      lines: linesFrom(body.lineItems),
    }, transaction));
    return this.entry(entry.id);
  }

  async updateEntry(id: number, body: Record<string, any>) {
    await sequelize.transaction(async (transaction) => {
      const entry = await JournalEntry.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!entry) throw new AppError('Journal entry not found', 404);
      await rewriteDraft(entry, {
        fundId: body.fundId ?? null,
        entryDate: toDay(body.entryDate),
        description: body.description,
        reference: body.reference,
        lines: linesFrom(body.lineItems),
      }, transaction);
    });
    return this.entry(id);
  }

  /** Only a draft can be deleted: it was never part of the ledger. */
  async deleteDraft(id: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const entry = await JournalEntry.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!entry) throw new AppError('Journal entry not found', 404);
      if (entry.status !== 'draft') throw new AppError(`A ${entry.status} entry cannot be deleted. Reverse it instead.`, 409);
      await JournalEntryLineItem.destroy({ where: { journalEntryId: id }, transaction });
      await entry.destroy({ transaction });
    });
  }

  async postEntry(id: number, userId?: number) {
    await sequelize.transaction(async (transaction) => {
      const entry = await JournalEntry.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!entry) throw new AppError('Journal entry not found', 404);
      await postDraft(entry, userId ?? null, transaction);
    });
    return this.entry(id);
  }

  /** Returns the mirror entry. */
  async reverse(id: number, body: { reason: string; date?: string }, userId?: number) {
    const mirror = await sequelize.transaction((transaction) =>
      reverseEntry(id, { reason: body.reason, date: body.date ? toDay(body.date) : undefined, userId }, transaction));
    return this.entry(mirror.id);
  }

  /** Every line of the entries that match the filters, one CSV row per line. */
  async exportCsv(filters: EntryFilters): Promise<string> {
    const entries = await JournalEntry.findAll({
      where: this.entryWhere(filters),
      include: [{ model: JournalEntryLineItem, as: 'lineItems', include: [{ model: GLAccount, as: 'glAccount' }] }],
      order: [['entryDate', 'ASC'], ['id', 'ASC'], [{ model: JournalEntryLineItem, as: 'lineItems' }, 'lineNumber', 'ASC']],
    });
    const funds = new Map((await Fund.findAll({ attributes: ['id', 'code'] })).map((fund) => [fund.id, fund.code]));
    const header = ['Entry', 'Date', 'Status', 'Fund', 'Source', 'Source ID', 'Event', 'Description', 'Reference',
      'Line', 'Account', 'Account name', 'Debit', 'Credit', 'Investor ID', 'Investment ID', 'Line description'];
    const rows = entries.flatMap((entry) => entry.lineItems!.map((line) => [
      entry.entryNumber, toDay(entry.entryDate), entry.status, entry.fundId ? funds.get(entry.fundId) : '', entry.sourceType,
      entry.sourceId, entry.sourceEvent, entry.description, entry.reference, line.lineNumber, line.glAccount?.accountNumber,
      line.glAccount?.accountName, new Decimal(line.debitAmount).toFixed(2), new Decimal(line.creditAmount).toFixed(2),
      line.investorId, line.investmentId, line.description,
    ]));
    return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  // ---- Trial balance ----

  /**
   * Every account's debits and credits up to a date. A reversed entry and its mirror both
   * count: they are both in the ledger and cancel out. Drafts never count.
   */
  async trialBalance(options: { fundId?: number; asOf?: string; includeInactive?: boolean }) {
    const asOf = options.asOf ? toDay(options.asOf) : today();
    const rows = await sequelize.query<any>(
      `SELECT a.id, a.fund_id, a.account_number, a.account_name, a.account_type, a.category, a.normal_balance, a.is_active,
              COALESCE(SUM(l.debit_amount) FILTER (WHERE e.id IS NOT NULL), 0) AS debits,
              COALESCE(SUM(l.credit_amount) FILTER (WHERE e.id IS NOT NULL), 0) AS credits
         FROM "GLAccounts" a
         LEFT JOIN "JournalEntryLineItems" l ON l.gl_account_id = a.id
         LEFT JOIN "JournalEntries" e ON e.id = l.journal_entry_id AND e.status <> 'draft' AND e.entry_date <= :asOf
              ${options.fundId ? 'AND e.fund_id = :fundId' : ''}
        ${options.fundId ? 'WHERE a.fund_id = :fundId OR a.fund_id IS NULL' : ''}
        GROUP BY a.id
        ORDER BY a.account_number, a.id`,
      { replacements: { asOf, fundId: options.fundId ?? null }, type: QueryTypes.SELECT }
    );
    let totalDebits = new Decimal(0);
    let totalCredits = new Decimal(0);
    const accounts = rows
      .filter((row) => options.includeInactive || row.is_active || !new Decimal(row.debits).equals(row.credits))
      .map((row) => {
        const net = new Decimal(row.debits).minus(row.credits);
        const debitBalance = net.isPositive() ? net : new Decimal(0);
        const creditBalance = net.isNegative() ? net.abs() : new Decimal(0);
        totalDebits = totalDebits.plus(debitBalance);
        totalCredits = totalCredits.plus(creditBalance);
        return {
          accountId: row.id,
          fundId: row.fund_id,
          accountNumber: row.account_number,
          accountName: row.account_name,
          accountType: row.account_type,
          category: row.category,
          normalBalance: row.normal_balance,
          debitTotal: new Decimal(row.debits).toFixed(2),
          creditTotal: new Decimal(row.credits).toFixed(2),
          debitBalance: debitBalance.toFixed(2),
          creditBalance: creditBalance.toFixed(2),
          netBalance: net.toFixed(2),
        };
      });
    return {
      asOfDate: asOf,
      fundId: options.fundId ?? null,
      accounts,
      totalDebits: totalDebits.toFixed(2),
      totalCredits: totalCredits.toFixed(2),
      balanced: totalDebits.equals(totalCredits),
    };
  }

  // ---- Period close ----

  async periods(fundId: number) {
    if (!(await Fund.findByPk(fundId))) throw new AppError('Fund not found', 404);
    const periods = await GLPeriodClose.findAll({ where: { fundId }, order: [['periodEnd', 'DESC']] });
    return { fundId, closedThrough: await closedThrough(fundId), periods };
  }

  /**
   * Closes a month on a fund's books. From then on nothing can be posted to the fund dated on
   * or before the month's last day, by hand or automatically. Interest on the fund's credit
   * facilities is accrued through the month end first.
   */
  async closePeriod(fundId: number, month: string, userId?: number) {
    const periodEnd = lastDayOfMonth(month);
    if (periodEnd >= today()) throw new AppError(`${month} has not ended yet. A month can be closed once it is over.`, 400);
    return sequelize.transaction(async (transaction) => {
      if (!(await Fund.findByPk(fundId, { transaction }))) throw new AppError('Fund not found', 404);
      const facilities = await lockFundFacilities(fundId, transaction);
      await lockBooks(fundId, transaction);
      const closed = await closedThrough(fundId, transaction);
      if (closed && closed >= periodEnd) throw new AppError(`The fund's books are already closed through ${closed}`, 409);
      const drafts = await JournalEntry.count({ where: { fundId, status: 'draft', entryDate: { [Op.lte]: periodEnd } }, transaction });
      if (drafts) {
        throw new AppError(`${drafts} draft entr${drafts === 1 ? 'y is' : 'ies are'} dated on or before ${periodEnd}. Post or delete ${drafts === 1 ? 'it' : 'them'} before closing.`, 409);
      }
      const accruals = await accrueThroughPeriodEnd(facilities, periodEnd, transaction);
      const existing = await GLPeriodClose.findOne({ where: { fundId, periodEnd }, transaction });
      const values = { status: 'closed' as const, closedBy: userId ?? null, closedAt: new Date(), reopenedBy: null, reopenedAt: null };
      const period = existing
        ? await existing.update(values, { transaction })
        : await GLPeriodClose.create({ fundId, periodEnd, ...values }, { transaction });
      return { period, closedThrough: periodEnd, interestAccrualsPosted: accruals };
    });
  }

  /** Reopens the latest closed month. Earlier months stay closed until the later ones are reopened. */
  async reopenPeriod(fundId: number, month: string, userId?: number) {
    const periodEnd = lastDayOfMonth(month);
    return sequelize.transaction(async (transaction) => {
      await lockBooks(fundId, transaction);
      const period = await GLPeriodClose.findOne({ where: { fundId, periodEnd, status: 'closed' }, transaction });
      if (!period) throw new AppError(`${month} is not closed for this fund`, 409);
      const closed = await closedThrough(fundId, transaction);
      if (closed !== periodEnd) throw new AppError(`The books are closed through ${closed}. Reopen the later months first.`, 409);
      await period.update({ status: 'reopened', reopenedBy: userId ?? null, reopenedAt: new Date() }, { transaction });
      return { period, closedThrough: await closedThrough(fundId, transaction) };
    });
  }
}

export default new GeneralLedgerService();
