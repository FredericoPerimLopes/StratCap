import { Op, QueryTypes, Transaction } from 'sequelize';
import sequelize from '../../db/database';
import Fund from '../../models/Fund';
import FXRate from '../../models/FXRate';
import FXRevaluationRun from '../../models/FXRevaluationRun';
import { JournalEntry } from '../../models/JournalEntry';
import { GeneralLedgerService } from '../GeneralLedgerService';
import { AppError } from '../../middleware/errorHandler';
import logger from '../../utils/logger';
import { getRevaluationMaxRateAgeDays } from './fxFeedConfig';
import {
  BalanceBucket,
  buildRevaluationJournalLines,
  ClosingRate,
  computeRevaluation,
  FxRateRow,
  isMonetaryAccount,
  nextDay,
  pickClosingRate,
} from './fxRevaluationMath';

export const ROUNDING_RULE =
  'Per account and currency: remeasured = foreign balance x closing rate and carrying amount are each rounded ' +
  'half-up to 0.01 functional currency; gain/loss = remeasured - carrying. Gain/loss offset lines are exact sums ' +
  'of those rounded differences, so the entry balances to the cent.';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseIsoDate(raw: unknown, field: string): string {
  const text = String(raw ?? '').trim();
  const parsed = new Date(`${text}T00:00:00Z`);
  if (!ISO_DATE_RE.test(text) || isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw new AppError(`${field} must be a valid date (YYYY-MM-DD)`, 400);
  }
  return text;
}

/** Noon UTC keeps the DATEONLY column on the intended day whatever the server time zone. */
const entryDateOf = (iso: string) => new Date(`${iso}T12:00:00Z`);

const lockKey = (fundId: number, periodEndDate: string) => `stratcap:fx-reval:${fundId}:${periodEndDate}`;

/** Run in the caller's transaction (an approval executor's savepoint) or a new one. */
const inTransaction = <T>(outer: Transaction | undefined, fn: (t: Transaction) => Promise<T>): Promise<T> =>
  outer ? fn(outer) : sequelize.transaction(fn);

export interface RevaluationOptions {
  maxRateAgeDays?: number;
}

export class FxRevaluationService {
  private gl = new GeneralLedgerService();

  private resolveMaxAge(raw: unknown): number {
    if (raw === undefined || raw === null || raw === '') return getRevaluationMaxRateAgeDays();
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 60) {
      throw new AppError('maxRateAgeDays must be an integer between 0 and 60', 400);
    }
    return n;
  }

  /**
   * Foreign-currency balances per account and currency, from posted (and reversed + their reversal)
   * entries of the fund up to the period end whose functional currency is the fund's.
   * Prior revaluation lines are in functional currency but tagged with the remeasured currency, so they
   * add to the carrying amount without changing the foreign balance.
   */
  async loadBalances(fundId: number, functionalCurrency: string, periodEndDate: string, transaction?: Transaction) {
    const rows = await sequelize.query<any>(
      `SELECT gl.id AS account_id, gl.account_number, gl.account_name, gl.account_type, gl.category,
              gl.metadata AS account_metadata,
              COALESCE(jel.metadata->>'fxRevaluationCurrency', je.currency) AS currency,
              SUM(CASE WHEN jel.metadata->>'fxRevaluationCurrency' IS NULL
                       THEN jel.debit_amount - jel.credit_amount ELSE 0 END) AS foreign_balance,
              SUM(COALESCE(jel.functional_debit_amount, jel.debit_amount * je.exchange_rate)
                - COALESCE(jel.functional_credit_amount, jel.credit_amount * je.exchange_rate)) AS carrying_amount
         FROM "JournalEntryLineItems" jel
         JOIN "JournalEntries" je ON je.id = jel.journal_entry_id
         JOIN "GLAccounts" gl ON gl.id = jel.gl_account_id
        WHERE je.status IN ('posted', 'reversed')
          AND je.entry_date <= :periodEndDate
          AND (je.fund_id = :fundId OR jel.fund_id = :fundId)
          AND je.functional_currency = :fc
          AND COALESCE(jel.metadata->>'fxRevaluationCurrency', je.currency) <> :fc
        GROUP BY gl.id, gl.account_number, gl.account_name, gl.account_type, gl.category, gl.metadata,
                 COALESCE(jel.metadata->>'fxRevaluationCurrency', je.currency)
        ORDER BY gl.account_number, currency`,
      { replacements: { fundId, fc: functionalCurrency, periodEndDate }, type: QueryTypes.SELECT, transaction }
    );

    const [{ mismatched }] = await sequelize.query<{ mismatched: string }>(
      `SELECT COUNT(DISTINCT je.id) AS mismatched
         FROM "JournalEntries" je
        WHERE je.status IN ('posted', 'reversed') AND je.entry_date <= :periodEndDate
          AND je.fund_id = :fundId AND je.functional_currency <> :fc`,
      { replacements: { fundId, fc: functionalCurrency, periodEndDate }, type: QueryTypes.SELECT, transaction }
    );

    const buckets: BalanceBucket[] = rows
      .filter(r => isMonetaryAccount({ accountType: r.account_type, category: r.category, metadata: r.account_metadata }))
      .map(r => ({
        accountId: Number(r.account_id),
        accountNumber: r.account_number,
        accountName: r.account_name,
        accountType: r.account_type,
        category: r.category,
        currency: String(r.currency).toUpperCase(),
        foreignBalance: String(r.foreign_balance ?? '0'),
        carryingAmount: String(r.carrying_amount ?? '0'),
      }))
      .filter(b => Number(b.foreignBalance) !== 0 || Number(b.carryingAmount) !== 0);

    return { buckets, skippedNonMonetary: rows.length - buckets.length, mismatchedEntries: Number(mismatched || 0) };
  }

  async resolveClosingRates(currencies: string[], functionalCurrency: string, periodEndDate: string, transaction?: Transaction) {
    const result: Record<string, ClosingRate | null> = {};
    for (const currency of currencies) {
      const rows = await FXRate.findAll({
        where: {
          rateType: { [Op.in]: ['closing', 'spot'] },
          effectiveDate: { [Op.lte]: periodEndDate },
          [Op.or]: [
            { baseCurrency: currency, quoteCurrency: functionalCurrency },
            { baseCurrency: functionalCurrency, quoteCurrency: currency },
          ],
        },
        order: [['effectiveDate', 'DESC'], ['id', 'DESC']],
        limit: 8,
        transaction,
      });
      result[currency] = pickClosingRate(
        rows.map(r => ({
          baseCurrency: r.baseCurrency,
          quoteCurrency: r.quoteCurrency,
          rate: r.rate,
          rateType: r.rateType,
          effectiveDate: String(r.effectiveDate),
          source: r.source,
        })) as FxRateRow[],
        currency,
        functionalCurrency
      );
    }
    return result;
  }

  private async loadFund(fundId: number, transaction?: Transaction) {
    if (!Number.isInteger(fundId) || fundId <= 0) throw new AppError('Valid fundId is required', 400);
    const fund = await Fund.findByPk(fundId, { transaction });
    if (!fund) throw new AppError('Fund not found', 404);
    const functionalCurrency = String(fund.currency || 'USD').trim().toUpperCase();
    return { fund, functionalCurrency };
  }

  async preview(fundId: number, rawPeriodEnd: unknown, options: RevaluationOptions = {}, transaction?: Transaction) {
    const periodEndDate = parseIsoDate(rawPeriodEnd, 'periodEndDate');
    const maxRateAgeDays = this.resolveMaxAge(options.maxRateAgeDays);
    const { fund, functionalCurrency } = await this.loadFund(fundId, transaction);
    const { buckets, skippedNonMonetary, mismatchedEntries } =
      await this.loadBalances(fund.id, functionalCurrency, periodEndDate, transaction);
    const currencies = Array.from(new Set(buckets.map(b => b.currency))).sort();
    const rates = await this.resolveClosingRates(currencies, functionalCurrency, periodEndDate, transaction);
    const computation = computeRevaluation(buckets, rates, { functionalCurrency, periodEndDate, maxRateAgeDays });
    const existingRun = await FXRevaluationRun.findOne({
      where: { fundId: fund.id, periodEndDate, status: 'posted' },
      transaction,
    });

    const warnings: string[] = [];
    if (mismatchedEntries > 0) {
      warnings.push(`${mismatchedEntries} posted entries carry a functional currency other than ${functionalCurrency} and were ignored`);
    }
    if (existingRun) {
      warnings.push(`Run ${existingRun.id} is already posted for this period end; reverse it before posting again`);
    }

    return {
      fundId: fund.id,
      fundName: fund.name,
      fundCode: (fund as any).code,
      functionalCurrency,
      periodEndDate,
      maxRateAgeDays,
      roundingRule: ROUNDING_RULE,
      ...computation,
      canPost: computation.canPost && !existingRun && computation.lines.some(l => l.status === 'ok' && Number(l.gainLoss) !== 0),
      skippedNonMonetaryBalances: skippedNonMonetary,
      existingRunId: existingRun?.id ?? null,
      warnings,
    };
  }

  async post(
    fundId: number,
    rawPeriodEnd: unknown,
    options: RevaluationOptions & { autoReverse?: boolean; userId: number },
    outer?: Transaction
  ) {
    const periodEndDate = parseIsoDate(rawPeriodEnd, 'periodEndDate');
    return inTransaction(outer, async (t) => {
      await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
        replacements: { key: lockKey(fundId, periodEndDate) }, transaction: t,
      });
      const preview = await this.preview(fundId, periodEndDate, options, t);
      if (preview.existingRunId) {
        throw new AppError(`FX revaluation run ${preview.existingRunId} is already posted for ${periodEndDate}; reverse it first`, 409);
      }
      if (preview.missingPairs.length > 0) {
        throw new AppError(`Missing closing rate(s) on or before ${periodEndDate}: ${preview.missingPairs.join(', ')}`, 422);
      }
      if (preview.stalePairs.length > 0) {
        throw new AppError(`Stale closing rate(s): ${preview.stalePairs.join('; ')}`, 422);
      }
      if (!preview.lines.some(l => Number(l.gainLoss) !== 0)) {
        throw new AppError('No foreign-currency monetary balance needs remeasurement for this period end', 422);
      }

      const accounts = await this.gl.ensureDefaultAccounts(fundId, t);
      const run = await FXRevaluationRun.create({
        fundId,
        periodEndDate,
        functionalCurrency: preview.functionalCurrency,
        status: 'posted',
        autoReverse: Boolean(options.autoReverse),
        totalGain: preview.totalGain,
        totalLoss: preview.totalLoss,
        netGainLoss: preview.netGainLoss,
        maxRateAgeDays: preview.maxRateAgeDays,
        lines: preview.lines as any,
        postedBy: options.userId,
        postedAt: new Date(),
      }, { transaction: t });

      const lineItems = buildRevaluationJournalLines(
        preview.lines,
        { gainAccountId: accounts.UNREALIZED_FX_GAIN.id, lossAccountId: accounts.UNREALIZED_FX_LOSS.id },
        run.id
      ).map(line => ({ ...line, fundId }));

      const reference = `FXREVAL-${fundId}-${periodEndDate}`;
      const entry = await this.gl.createJournalEntry({
        entryDate: entryDateOf(periodEndDate),
        description: `Period-end FX revaluation ${periodEndDate} (${preview.functionalCurrency}): net ${preview.netGainLoss}`,
        reference,
        sourceType: 'adjustment',
        sourceId: `fx-revaluation:${run.id}`,
        fundId,
        currency: preview.functionalCurrency,
        functionalCurrency: preview.functionalCurrency,
        exchangeRate: '1',
        lineItems,
        metadata: { fxRevaluationRunId: run.id, periodEndDate, roundingRule: ROUNDING_RULE },
      }, options.userId, t);
      await this.gl.postJournalEntry(entry.id, options.userId, t);

      const updates: Record<string, any> = { journalEntryId: entry.id };
      if (options.autoReverse) {
        const reversalDate = nextDay(periodEndDate);
        const reversal = await this.gl.reverseJournalEntry(
          entry.id, `Auto-reversal of FX revaluation ${periodEndDate}`, options.userId, t,
          { entryDate: entryDateOf(reversalDate) }
        );
        updates.reversalJournalEntryId = reversal.id;
        updates.reversalDate = reversalDate;
      }
      await run.update(updates, { transaction: t });
      logger.info('FX revaluation posted', { runId: run.id, fundId, periodEndDate, net: preview.netGainLoss, journalEntryId: entry.id });
      return this.getRun(run.id, t);
    });
  }

  async reverse(runId: number, options: { reversalDate?: unknown; reason?: string; userId: number }, outer?: Transaction) {
    if (!Number.isInteger(runId) || runId <= 0) throw new AppError('Valid run id is required', 400);
    return inTransaction(outer, async (t) => {
      const probe = await FXRevaluationRun.findByPk(runId, { transaction: t });
      if (!probe) throw new AppError('FX revaluation run not found', 404);
      await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
        replacements: { key: lockKey(probe.fundId, String(probe.periodEndDate)) }, transaction: t,
      });
      const run = await FXRevaluationRun.findByPk(runId, { transaction: t, lock: t.LOCK.UPDATE });
      if (!run || run.status !== 'posted') {
        throw new AppError(`FX revaluation run ${runId} is not posted (status ${run?.status})`, 409);
      }
      if (run.reversalJournalEntryId) {
        throw new AppError(
          `FX revaluation run ${runId} was auto-reversed on ${run.reversalDate}; it no longer affects later periods`, 409
        );
      }
      if (!run.journalEntryId) throw new AppError(`FX revaluation run ${runId} has no journal entry`, 409);

      const periodEndDate = String(run.periodEndDate);
      const reversalDate = options.reversalDate ? parseIsoDate(options.reversalDate, 'reversalDate') : periodEndDate;
      if (reversalDate < periodEndDate) {
        throw new AppError('reversalDate cannot be before the period end date', 400);
      }
      const reason = String(options.reason || 'FX revaluation reversed').trim().slice(0, 500) || 'FX revaluation reversed';
      const reversal = await this.gl.reverseJournalEntry(run.journalEntryId, reason, options.userId, t, {
        entryDate: entryDateOf(reversalDate),
      });
      await run.update({
        status: 'reversed',
        reversalJournalEntryId: reversal.id,
        reversalDate,
        reversedBy: options.userId,
        reversedAt: new Date(),
        reversalReason: reason,
      }, { transaction: t });
      logger.info('FX revaluation reversed', { runId, reversalJournalEntryId: reversal.id, reversalDate });
      return this.getRun(runId, t);
    });
  }

  private runIncludes() {
    return [
      { model: Fund, as: 'fund', attributes: ['id', 'name', 'code', 'currency'] },
      { model: JournalEntry, as: 'journalEntry', attributes: ['id', 'entryNumber', 'entryDate', 'status'] },
      { model: JournalEntry, as: 'reversalJournalEntry', attributes: ['id', 'entryNumber', 'entryDate', 'status'] },
    ];
  }

  async getRun(runId: number, transaction?: Transaction) {
    const run = await FXRevaluationRun.findByPk(runId, { include: this.runIncludes(), transaction });
    if (!run) throw new AppError('FX revaluation run not found', 404);
    return run;
  }

  async listRuns(filters: { fundId?: number; limit?: number } = {}) {
    const where: Record<string, any> = {};
    if (filters.fundId !== undefined) {
      if (!Number.isInteger(filters.fundId) || filters.fundId <= 0) throw new AppError('Invalid fundId', 400);
      where.fundId = filters.fundId;
    }
    const limit = Math.min(Math.max(Number(filters.limit) || 50, 1), 200);
    return FXRevaluationRun.findAll({
      where,
      include: this.runIncludes(),
      attributes: { exclude: ['lines'] },
      order: [['periodEndDate', 'DESC'], ['id', 'DESC']],
      limit,
    });
  }
}

export default new FxRevaluationService();
