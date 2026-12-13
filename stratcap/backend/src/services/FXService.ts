import { Op } from 'sequelize';
import { Decimal } from 'decimal.js';
import FXRate, { FX_RATE_TYPES, FXRateType } from '../models/FXRate';
import Fund from '../models/Fund';
import { GeneralLedgerService, TrialBalanceAccount } from './GeneralLedgerService';
import { AppError } from '../middleware/errorHandler';
import { isFeedSource } from './fx/providers';

export interface UpsertRateInput {
  baseCurrency: string;
  quoteCurrency: string;
  rate: string | number;
  rateType?: FXRateType;
  effectiveDate: string;
  source?: string;
  createdBy?: number;
}

export interface FXLookupResult {
  baseCurrency: string;
  quoteCurrency: string;
  rate: string;
  inverted: boolean;
  rateType: string;
  effectiveDate: string | null;
  source: string;
}

export interface TranslatedTrialBalanceAccount extends TrialBalanceAccount {
  rateApplied: string;
  rateRule: 'closing' | 'average' | 'cta';
  translatedDebitBalance: string;
  translatedCreditBalance: string;
  translatedNetBalance: string;
}

const ISO_CURRENCY_RE = /^[A-Z]{3}$/;

export function normalizeCurrency(code: unknown, field = 'currency'): string {
  const clean = String(code || '').trim().toUpperCase();
  if (!ISO_CURRENCY_RE.test(clean)) {
    throw new AppError(`${field} must be a 3-letter ISO currency code`, 400);
  }
  return clean;
}

export function parsePositiveRate(value: unknown, field = 'rate'): Decimal {
  let d: Decimal;
  try {
    d = new Decimal(value as any);
  } catch {
    throw new AppError(`${field} must be a valid number`, 400);
  }
  if (!d.isFinite() || d.lte(0)) {
    throw new AppError(`${field} must be greater than zero`, 400);
  }
  return d;
}

/**
 * Pure Decimal helper to convert a single monetary amount with an already resolved rate.
 */
export function applyFxConversion(
  amount: string | number | Decimal,
  exchangeRate: string | number | Decimal,
  decimals = 2
): string {
  let amt: Decimal;
  let rate: Decimal;
  try {
    amt = new Decimal(amount as any);
    rate = new Decimal(exchangeRate as any);
  } catch {
    throw new AppError('Invalid numeric amount or exchange rate', 400);
  }
  if (!amt.isFinite() || !rate.isFinite() || rate.lte(0)) {
    throw new AppError('Amount and positive exchange rate are required', 400);
  }
  return amt.times(rate).toDecimalPlaces(decimals).toFixed(decimals);
}

/**
 * Pure CTA / balance sheet + income statement trial balance translator (ASC 830 / IAS 21 style).
 * - Asset / liability / equity (non-CTA) use closingRate.
 * - Revenue / expense use averageRate.
 * - Residual difference posts to Cumulative Translation Adjustment (3200) so debits == credits.
 */
export function translateAccountsWithRates(
  accounts: TrialBalanceAccount[],
  closingRate: string | number | Decimal,
  averageRate: string | number | Decimal
): {
  accounts: TranslatedTrialBalanceAccount[];
  totalDebits: string;
  totalCredits: string;
  ctaAmount: string;
  isBalanced: boolean;
} {
  const close = new Decimal(closingRate);
  const avg = new Decimal(averageRate);

  const translated: TranslatedTrialBalanceAccount[] = [];
  let sumDebits = new Decimal(0);
  let sumCredits = new Decimal(0);

  for (const acc of accounts) {
    if (acc.accountNumber === '3200') continue;
    const isFlow = acc.accountType === 'revenue' || acc.accountType === 'expense';
    const rate = isFlow ? avg : close;
    const rateRule: 'closing' | 'average' = isFlow ? 'average' : 'closing';

    const origNet = new Decimal(acc.debitBalance || 0).minus(new Decimal(acc.creditBalance || 0));
    const transNet = origNet.times(rate).toDecimalPlaces(2);
    const transDebit = transNet.gt(0) ? transNet : new Decimal(0);
    const transCredit = transNet.lt(0) ? transNet.abs() : new Decimal(0);

    sumDebits = sumDebits.plus(transDebit);
    sumCredits = sumCredits.plus(transCredit);

    translated.push({
      ...acc,
      rateApplied: rate.toFixed(8),
      rateRule,
      translatedDebitBalance: transDebit.toFixed(2),
      translatedCreditBalance: transCredit.toFixed(2),
      translatedNetBalance: transNet.toFixed(2),
    });
  }

  // Residual CTA balances translated debits vs credits
  const diff = sumDebits.minus(sumCredits); // positive means debits > credits, so CTA sits as credit
  const ctaCredit = diff.gt(0) ? diff : new Decimal(0);
  const ctaDebit = diff.lt(0) ? diff.abs() : new Decimal(0);

  if (diff.abs().gt(0)) {
    sumDebits = sumDebits.plus(ctaDebit);
    sumCredits = sumCredits.plus(ctaCredit);
    translated.push({
      accountId: 0,
      accountNumber: '3200',
      accountName: 'Cumulative Translation Adjustment',
      accountType: 'equity',
      category: 'equity',
      normalBalance: 'credit',
      debitBalance: '0.00',
      creditBalance: '0.00',
      netBalance: '0.00',
      rateApplied: close.toFixed(8),
      rateRule: 'cta',
      translatedDebitBalance: ctaDebit.toFixed(2),
      translatedCreditBalance: ctaCredit.toFixed(2),
      translatedNetBalance: ctaDebit.minus(ctaCredit).toFixed(2),
    });
  }

  return {
    accounts: translated,
    totalDebits: sumDebits.toFixed(2),
    totalCredits: sumCredits.toFixed(2),
    // Credit-normal sign convention: positive CTA = translation gain (credit), negative = loss (debit)
    ctaAmount: diff.toFixed(2),
    isBalanced: sumDebits.equals(sumCredits),
  };
}

class FXService {
  private glService = new GeneralLedgerService();

  async upsertRate(input: UpsertRateInput): Promise<FXRate> {
    const baseCurrency = normalizeCurrency(input.baseCurrency, 'baseCurrency');
    const quoteCurrency = normalizeCurrency(input.quoteCurrency, 'quoteCurrency');
    if (baseCurrency === quoteCurrency) {
      throw new AppError('baseCurrency and quoteCurrency cannot be identical', 400);
    }

    const rateType: FXRateType = input.rateType || 'spot';
    if (!(FX_RATE_TYPES as readonly string[]).includes(rateType)) {
      throw new AppError(`Invalid rateType "${rateType}". Allowed: ${FX_RATE_TYPES.join(', ')}`, 400);
    }

    const rate = parsePositiveRate(input.rate, 'rate');
    const parsedDate = new Date(input.effectiveDate);
    if (!input.effectiveDate || isNaN(parsedDate.getTime())) {
      throw new AppError('Valid effectiveDate (YYYY-MM-DD) is required', 400);
    }
    const effectiveDate = parsedDate.toISOString().split('T')[0];
    const source = String(input.source || 'manual').trim().slice(0, 50) || 'manual';
    if (isFeedSource(source)) {
      throw new AppError(`source "${source}" is reserved for automated feeds`, 400);
    }

    const existing = await FXRate.findOne({
      where: { baseCurrency, quoteCurrency, rateType, effectiveDate },
    });
    if (existing) {
      return existing.update({
        rate: rate.toFixed(8),
        source,
        createdBy: input.createdBy ?? existing.createdBy,
        // A manual entry always takes precedence over a feed row and is no longer feed-attributed.
        feedRunId: null,
      });
    }

    return FXRate.create({
      baseCurrency,
      quoteCurrency,
      rate: rate.toFixed(8),
      rateType,
      effectiveDate,
      source,
      createdBy: input.createdBy ?? null,
    });
  }

  async listRates(filters?: {
    baseCurrency?: string;
    quoteCurrency?: string;
    rateType?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<FXRate[]> {
    const where: Record<string, any> = {};
    if (filters?.baseCurrency) where.baseCurrency = normalizeCurrency(filters.baseCurrency, 'baseCurrency');
    if (filters?.quoteCurrency) where.quoteCurrency = normalizeCurrency(filters.quoteCurrency, 'quoteCurrency');
    if (filters?.rateType) {
      if (!(FX_RATE_TYPES as readonly string[]).includes(filters.rateType)) {
        throw new AppError(`Invalid rateType "${filters.rateType}"`, 400);
      }
      where.rateType = filters.rateType;
    }
    if (filters?.startDate || filters?.endDate) {
      where.effectiveDate = {};
      if (filters.startDate) where.effectiveDate[Op.gte] = filters.startDate;
      if (filters.endDate) where.effectiveDate[Op.lte] = filters.endDate;
    }

    return FXRate.findAll({
      where,
      order: [
        ['effectiveDate', 'DESC'],
        ['baseCurrency', 'ASC'],
        ['quoteCurrency', 'ASC'],
        ['id', 'DESC'],
      ],
      limit: 250,
    });
  }

  async getRate(
    rawBase: string,
    rawQuote: string,
    options?: { rateType?: FXRateType; asOfDate?: string; fallbackToSpot?: boolean }
  ): Promise<FXLookupResult> {
    const baseCurrency = normalizeCurrency(rawBase, 'fromCurrency');
    const quoteCurrency = normalizeCurrency(rawQuote, 'toCurrency');
    const asOfDate = options?.asOfDate ? new Date(options.asOfDate).toISOString().split('T')[0] : null;
    if (options?.asOfDate && asOfDate === 'Invalid Date') {
      throw new AppError('Invalid asOfDate', 400);
    }

    if (baseCurrency === quoteCurrency) {
      return {
        baseCurrency,
        quoteCurrency,
        rate: '1.00000000',
        inverted: false,
        rateType: 'identity',
        effectiveDate: asOfDate,
        source: 'identity',
      };
    }

    const requestedType: FXRateType = options?.rateType || 'spot';
    const typesToTry: FXRateType[] =
      options?.fallbackToSpot !== false && requestedType !== 'spot'
        ? [requestedType, 'spot']
        : [requestedType];

    const dateFilter = asOfDate ? { [Op.lte]: asOfDate } : undefined;

    for (const rateType of typesToTry) {
      const directWhere: Record<string, any> = { baseCurrency, quoteCurrency, rateType };
      if (dateFilter) directWhere.effectiveDate = dateFilter;

      const direct = await FXRate.findOne({
        where: directWhere,
        order: [['effectiveDate', 'DESC'], ['id', 'DESC']],
      });
      if (direct) {
        return {
          baseCurrency,
          quoteCurrency,
          rate: new Decimal(direct.rate).toFixed(8),
          inverted: false,
          rateType: direct.rateType,
          effectiveDate: direct.effectiveDate,
          source: direct.source,
        };
      }

      const inverseWhere: Record<string, any> = {
        baseCurrency: quoteCurrency,
        quoteCurrency: baseCurrency,
        rateType,
      };
      if (dateFilter) inverseWhere.effectiveDate = dateFilter;

      const inverse = await FXRate.findOne({
        where: inverseWhere,
        order: [['effectiveDate', 'DESC'], ['id', 'DESC']],
      });
      if (inverse && new Decimal(inverse.rate).gt(0)) {
        return {
          baseCurrency,
          quoteCurrency,
          rate: new Decimal(1).div(new Decimal(inverse.rate)).toFixed(8),
          inverted: true,
          rateType: inverse.rateType,
          effectiveDate: inverse.effectiveDate,
          source: inverse.source,
        };
      }
    }

    throw new AppError(`No FX rate found for ${baseCurrency}/${quoteCurrency}`, 404);
  }

  async convertAmount(input: {
    amount: string | number;
    fromCurrency: string;
    toCurrency: string;
    rateType?: FXRateType;
    asOfDate?: string;
  }) {
    let amt: Decimal;
    try {
      amt = new Decimal(input.amount);
    } catch {
      throw new AppError('amount must be a valid number', 400);
    }
    if (!amt.isFinite()) {
      throw new AppError('amount must be finite', 400);
    }

    const lookup = await this.getRate(input.fromCurrency, input.toCurrency, {
      rateType: input.rateType,
      asOfDate: input.asOfDate,
      fallbackToSpot: true,
    });

    const convertedAmount = applyFxConversion(amt, lookup.rate, 2);
    return {
      originalAmount: amt.toFixed(2),
      fromCurrency: lookup.baseCurrency,
      toCurrency: lookup.quoteCurrency,
      exchangeRate: lookup.rate,
      convertedAmount,
      inverted: lookup.inverted,
      rateType: lookup.rateType,
      effectiveDate: lookup.effectiveDate,
      source: lookup.source,
    };
  }

  async translateTrialBalance(fundId: number, rawTargetCurrency?: string, asOfDateStr?: string) {
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    const sourceCurrency = normalizeCurrency(fund.currency || 'USD', 'fundCurrency');
    const targetCurrency = normalizeCurrency(rawTargetCurrency || sourceCurrency, 'targetCurrency');
    const asOfDate = asOfDateStr ? new Date(asOfDateStr) : new Date();
    if (isNaN(asOfDate.getTime())) {
      throw new AppError('Invalid asOfDate', 400);
    }
    const isoDate = asOfDate.toISOString().split('T')[0];

    const [closingLookup, averageLookup, rawTrialBalance] = await Promise.all([
      this.getRate(sourceCurrency, targetCurrency, { rateType: 'closing', asOfDate: isoDate, fallbackToSpot: true }),
      this.getRate(sourceCurrency, targetCurrency, { rateType: 'average', asOfDate: isoDate, fallbackToSpot: true }),
      this.glService.getTrialBalance({ fundId, asOfDate }),
    ]);

    const translated = translateAccountsWithRates(rawTrialBalance, closingLookup.rate, averageLookup.rate);

    return {
      fundId: fund.id,
      fundName: fund.name,
      fundCode: fund.code,
      sourceCurrency,
      targetCurrency,
      asOfDate: isoDate,
      closingRate: closingLookup.rate,
      averageRate: averageLookup.rate,
      accounts: translated.accounts,
      summary: {
        totalDebits: translated.totalDebits,
        totalCredits: translated.totalCredits,
        ctaAmount: translated.ctaAmount,
        isBalanced: translated.isBalanced,
      },
    };
  }
}

export default new FXService();
export { FXService };
