import { Op, Transaction, WhereOptions } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';
import { AppError } from '../middleware/errorHandler';
import Fund from '../models/Fund';
import InvestorEntity from '../models/InvestorEntity';
import HedgeShareClass, {
  CRYSTALLIZATION_FREQUENCIES,
  HEDGE_SHARE_CLASS_STATUSES,
} from '../models/HedgeShareClass';
import NavValuation, { NAV_FREQUENCIES, NAV_VALUATION_STATUSES, NavFrequency } from '../models/NavValuation';
import SubscriptionRedemption, {
  HEDGE_ORDER_STATUSES,
  HEDGE_ORDER_TYPES,
  HedgeOrderType,
} from '../models/SubscriptionRedemption';
import InvestorHighWaterMark from '../models/InvestorHighWaterMark';
import { toDecimalRate } from './PreferredReturnService';
import { GeneralLedgerService } from './GeneralLedgerService';

const ZERO = new Decimal(0);
const DEFAULT_SERIES = 'MAIN';
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const PERIODS_PER_YEAR: Record<NavFrequency, number> = { daily: 252, weekly: 52, monthly: 12, quarterly: 4 };
const COUNTED_NAV_STATUSES = ['struck', 'finalized'];

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

const dec = (value: Decimal.Value | null | undefined): Decimal => {
  if (value === null || value === undefined || value === '') return ZERO;
  const d = new Decimal(value);
  return d.isFinite() ? d : ZERO;
};

const parseDecimal = (value: unknown, field: string, { required = true, allowNegative = false } = {}): Decimal | null => {
  if (value === undefined || value === null || value === '') {
    if (required) throw new AppError(`${field} is required`, 400);
    return null;
  }
  let d: Decimal;
  try {
    d = new Decimal(value as Decimal.Value);
  } catch {
    throw new AppError(`${field} must be a number`, 400);
  }
  if (!d.isFinite()) throw new AppError(`${field} must be a finite number`, 400);
  if (!allowNegative && d.lt(0)) throw new AppError(`${field} cannot be negative`, 400);
  return d;
};

const requireDecimal = (value: unknown, field: string, opts: { allowNegative?: boolean } = {}): Decimal =>
  parseDecimal(value, field, { ...opts, required: true }) as Decimal;

const parseDate = (value: unknown, field: string, fallback?: Date): Date => {
  if (value === undefined || value === null || value === '') {
    if (fallback) return fallback;
    throw new AppError(`${field} is required`, 400);
  }
  const d = new Date(value as any);
  if (isNaN(d.getTime())) throw new AppError(`${field} must be a valid date`, 400);
  return d;
};

const parseNonNegativeInt = (value: unknown, field: string): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new AppError(`${field} must be a non-negative integer`, 400);
  return n;
};

const parseId = (value: unknown, field: string): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new AppError(`${field} must be a positive integer`, 400);
  return n;
};

/** Normalizes a rate (accepts 0.2 or 20) to a 4dp fraction in [0, 1]. */
const normalizeRate = (value: unknown, field: string): string => {
  const raw = parseDecimal(value, field, { required: true }) as Decimal;
  const rate = toDecimalRate(raw);
  if (rate.lt(0) || rate.gt(1)) throw new AppError(`${field} must be between 0 and 1 (or 0 and 100 as a percent)`, 400);
  return rate.toFixed(4);
};

const normalizeNullableRate = (value: unknown, field: string): string | null =>
  value === null || value === '' ? null : normalizeRate(value, field);

const addMonths = (date: Date, months: number): Date => {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(date.getUTCDate(), lastDay),
    date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds()));
};

const isoDate = (d: Date | string): string => new Date(d).toISOString().slice(0, 10);

const maxDecimal = (a: Decimal, b: Decimal): Decimal => (a.gt(b) ? a : b);

const ensureFund = async (fundId: number, transaction?: Transaction): Promise<void> => {
  const fund = await Fund.findByPk(fundId, { attributes: ['id'], transaction });
  if (!fund) throw new AppError('Fund not found', 404);
};

const loadShareClass = async (
  fundId: number,
  shareClassId: unknown,
  transaction?: Transaction,
): Promise<HedgeShareClass> => {
  const id = parseId(shareClassId, 'shareClassId');
  const shareClass = await HedgeShareClass.findByPk(id, {
    transaction,
    lock: transaction ? transaction.LOCK.UPDATE : undefined,
  });
  if (!shareClass) throw new AppError('Share class not found', 404);
  if (shareClass.fundId !== fundId) throw new AppError('Share class does not belong to this fund', 400);
  return shareClass;
};

// ---------------------------------------------------------------------------
// Share class field handling
// ---------------------------------------------------------------------------

const SHARE_CLASS_RATE_FIELDS = ['managementFeeRate', 'performanceFeeRate', 'hurdleRate'] as const;
const SHARE_CLASS_GATE_FIELDS = ['investorGatePct', 'fundGatePct'] as const;
const SHARE_CLASS_INT_FIELDS = ['lockUpMonths', 'noticePeriodDays'] as const;
const SHARE_CLASS_BOOL_FIELDS = ['highWaterMarkEnabled', 'sidePocketEligible'] as const;

const buildShareClassFields = (data: Record<string, any>, isCreate: boolean): Record<string, any> => {
  const out: Record<string, any> = {};
  for (const field of ['name', 'code'] as const) {
    if (data[field] !== undefined) {
      const v = String(data[field] ?? '').trim();
      if (!v) throw new AppError(`${field} cannot be empty`, 400);
      out[field] = v;
    } else if (isCreate) {
      throw new AppError(`${field} is required`, 400);
    }
  }
  if (data.currency !== undefined) {
    const c = String(data.currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) throw new AppError('currency must be a 3-letter ISO code', 400);
    out.currency = c;
  }
  for (const field of SHARE_CLASS_RATE_FIELDS) {
    if (data[field] !== undefined) out[field] = normalizeRate(data[field], field);
  }
  for (const field of SHARE_CLASS_GATE_FIELDS) {
    if (data[field] !== undefined) out[field] = normalizeNullableRate(data[field], field);
  }
  for (const field of SHARE_CLASS_INT_FIELDS) {
    if (data[field] !== undefined) out[field] = parseNonNegativeInt(data[field], field);
  }
  for (const field of SHARE_CLASS_BOOL_FIELDS) {
    if (data[field] !== undefined) {
      if (typeof data[field] !== 'boolean') throw new AppError(`${field} must be a boolean`, 400);
      out[field] = data[field];
    }
  }
  if (data.crystallizationFrequency !== undefined) {
    if (!CRYSTALLIZATION_FREQUENCIES.includes(data.crystallizationFrequency)) {
      throw new AppError(`crystallizationFrequency must be one of ${CRYSTALLIZATION_FREQUENCIES.join(', ')}`, 400);
    }
    out.crystallizationFrequency = data.crystallizationFrequency;
  }
  if (data.status !== undefined) {
    if (!HEDGE_SHARE_CLASS_STATUSES.includes(data.status)) {
      throw new AppError(`status must be one of ${HEDGE_SHARE_CLASS_STATUSES.join(', ')}`, 400);
    }
    out.status = data.status;
  }
  if (data.metadata !== undefined) {
    if (data.metadata === null || typeof data.metadata !== 'object' || Array.isArray(data.metadata)) {
      throw new AppError('metadata must be an object', 400);
    }
    out.metadata = data.metadata;
  }
  return out;
};

// ---------------------------------------------------------------------------
// Analytics math (pure)
// ---------------------------------------------------------------------------

export interface SeriesPoint {
  navPerShare: Decimal.Value;
  frequency?: NavFrequency;
}

export interface SeriesMetrics {
  cumulativeTwr: string;
  annualizedReturn: string;
  annualizedVolatility: string;
  sharpeRatio: string;
  sortinoRatio: string;
  maxDrawdown: string;
  winRate: string;
  periodCount: number;
  periodsPerYear: number;
}

/**
 * Valuation-based performance metrics over a chronological NAV/share series.
 * Period returns r_i = nav_i / nav_{i-1} - 1; TWR = prod(1 + r_i) - 1;
 * annualized return = (1 + TWR)^(ppy / n) - 1; volatility = sample stdev(r) * sqrt(ppy);
 * downside deviation = sqrt(mean(min(r, 0)^2)) * sqrt(ppy); risk-free rate = 0.
 */
export const computeSeriesMetrics = (points: SeriesPoint[], riskFreeRate: Decimal.Value = 0): SeriesMetrics => {
  const navs = points.map((p) => dec(p.navPerShare)).filter((n) => n.gt(0));
  const frequency = points.length ? points[points.length - 1].frequency : undefined;
  const periodsPerYear = PERIODS_PER_YEAR[frequency || 'monthly'] || 12;
  const zero: SeriesMetrics = {
    cumulativeTwr: '0.000000',
    annualizedReturn: '0.000000',
    annualizedVolatility: '0.000000',
    sharpeRatio: '0.0000',
    sortinoRatio: '0.0000',
    maxDrawdown: '0.000000',
    winRate: '0.0000',
    periodCount: 0,
    periodsPerYear,
  };
  if (navs.length < 2) return zero;

  const returns: Decimal[] = [];
  for (let i = 1; i < navs.length; i++) returns.push(navs[i].div(navs[i - 1]).minus(1));
  const n = returns.length;
  const rf = dec(riskFreeRate);

  const growth = returns.reduce((acc, r) => acc.times(r.plus(1)), new Decimal(1));
  const cumulativeTwr = growth.minus(1);
  const annualizedReturn = growth.pow(new Decimal(periodsPerYear).div(n)).minus(1);

  const mean = returns.reduce((a, r) => a.plus(r), ZERO).div(n);
  const variance = n > 1
    ? returns.reduce((a, r) => a.plus(r.minus(mean).pow(2)), ZERO).div(n - 1)
    : ZERO;
  const sqrtPpy = new Decimal(periodsPerYear).sqrt();
  const annualizedVolatility = variance.sqrt().times(sqrtPpy);
  const downsideDeviation = returns
    .reduce((a, r) => (r.lt(0) ? a.plus(r.pow(2)) : a), ZERO)
    .div(n)
    .sqrt()
    .times(sqrtPpy);

  const excess = annualizedReturn.minus(rf);
  const sharpeRatio = annualizedVolatility.gt(0) ? excess.div(annualizedVolatility) : ZERO;
  const sortinoRatio = downsideDeviation.gt(0) ? excess.div(downsideDeviation) : ZERO;

  let peak = navs[0];
  let maxDrawdown = ZERO;
  for (const nav of navs) {
    if (nav.gt(peak)) peak = nav;
    const dd = peak.minus(nav).div(peak);
    if (dd.gt(maxDrawdown)) maxDrawdown = dd;
  }
  const wins = returns.filter((r) => r.gt(0)).length;

  return {
    cumulativeTwr: cumulativeTwr.toFixed(6),
    annualizedReturn: annualizedReturn.toFixed(6),
    annualizedVolatility: annualizedVolatility.toFixed(6),
    sharpeRatio: sharpeRatio.toFixed(4),
    sortinoRatio: sortinoRatio.toFixed(4),
    maxDrawdown: maxDrawdown.toFixed(6),
    winRate: new Decimal(wins).div(n).toFixed(4),
    periodCount: n,
    periodsPerYear,
  };
};

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface HedgeServiceOptions {
  /** Acting user, attributed on automated GL postings. */
  userId?: number;
}

export interface RedemptionBatchRequest {
  investorEntityId: unknown;
  requestedAmount: unknown;
  requestDate?: unknown;
  waiveLockUp?: unknown;
  waiveNotice?: unknown;
  seriesCode?: unknown;
}

export class HedgeFundService {
  private generalLedgerService = new GeneralLedgerService();

  // ----- Share classes -----

  async listShareClasses(fundId: number) {
    await ensureFund(fundId);
    return HedgeShareClass.findAll({ where: { fundId }, order: [['name', 'ASC'], ['id', 'ASC']] });
  }

  async createShareClass(fundId: number, data: Record<string, any>) {
    await ensureFund(fundId);
    const fields = buildShareClassFields(data, true);
    if (data.initialNavPerShare !== undefined) {
      const initial = requireDecimal(data.initialNavPerShare, 'initialNavPerShare');
      if (!initial.gt(0)) throw new AppError('initialNavPerShare must be greater than zero', 400);
      fields.initialNavPerShare = initial.toFixed(6);
      fields.currentNavPerShare = initial.toFixed(6);
    }
    return HedgeShareClass.create({ ...fields, fundId } as any);
  }

  async updateShareClass(id: number, data: Record<string, any>) {
    const shareClass = await HedgeShareClass.findByPk(id);
    if (!shareClass) throw new AppError('Share class not found', 404);
    await ensureFund(shareClass.fundId);
    const fields = buildShareClassFields(data, false);
    if (data.initialNavPerShare !== undefined) {
      if (dec(shareClass.totalShares).gt(0)) {
        throw new AppError('initialNavPerShare cannot change once shares have been issued', 400);
      }
      const initial = requireDecimal(data.initialNavPerShare, 'initialNavPerShare');
      if (!initial.gt(0)) throw new AppError('initialNavPerShare must be greater than zero', 400);
      fields.initialNavPerShare = initial.toFixed(6);
      fields.currentNavPerShare = initial.toFixed(6);
    }
    await shareClass.update(fields);
    return shareClass;
  }

  // ----- NAV -----

  async listNavValuations(fundId: number, shareClassId?: number) {
    await ensureFund(fundId);
    const where: WhereOptions = { fundId };
    if (shareClassId) (where as any).shareClassId = shareClassId;
    return NavValuation.findAll({ where, order: [['valuationDate', 'DESC'], ['id', 'DESC']] });
  }

  async strikeNav(fundId: number, data: Record<string, any>) {
    await ensureFund(fundId);
    const valuationDate = parseDate(data.valuationDate, 'valuationDate');
    const frequency: NavFrequency = data.frequency ?? 'monthly';
    if (!NAV_FREQUENCIES.includes(frequency)) {
      throw new AppError(`frequency must be one of ${NAV_FREQUENCIES.join(', ')}`, 400);
    }
    const status = data.status ?? 'struck';
    if (!NAV_VALUATION_STATUSES.includes(status)) {
      throw new AppError(`status must be one of ${NAV_VALUATION_STATUSES.join(', ')}`, 400);
    }
    const grossAssetValue = requireDecimal(data.grossAssetValue, 'grossAssetValue');
    const liabilities = dec(parseDecimal(data.liabilities, 'liabilities', { required: false }));
    const managementFeeAccrued = dec(parseDecimal(data.managementFeeAccrued, 'managementFeeAccrued', { required: false }));
    const performanceFeeAccrued = dec(parseDecimal(data.performanceFeeAccrued, 'performanceFeeAccrued', { required: false }));
    const explicitShares = dec(parseDecimal(data.totalShares, 'totalShares', { required: false }));
    const longExposure = parseDecimal(data.longExposure, 'longExposure', { required: false });
    const shortExposure = parseDecimal(data.shortExposure, 'shortExposure', { required: false, allowNegative: true });
    const marginRequirement = parseDecimal(data.marginRequirement, 'marginRequirement', { required: false });

    // NAV = GAV - liabilities - accrued management fee - accrued performance fee
    const netAssetValue = grossAssetValue.minus(liabilities).minus(managementFeeAccrued).minus(performanceFeeAccrued);
    if (!netAssetValue.gt(0)) throw new AppError('Net asset value must be greater than zero', 400);

    return sequelize.transaction(async (t) => {
      const shareClass = await loadShareClass(fundId, data.shareClassId, t);

      let totalShares: Decimal;
      if (explicitShares.gt(0)) {
        totalShares = explicitShares;
      } else if (dec(shareClass.totalShares).gt(0)) {
        totalShares = dec(shareClass.totalShares);
      } else {
        // Seed strike: no shares outstanding yet, issue at the class's current NAV/share.
        const seedNav = dec(shareClass.currentNavPerShare);
        if (!seedNav.gt(0)) throw new AppError('Share class has no valid NAV per share to seed from', 400);
        totalShares = netAssetValue.div(seedNav);
      }
      totalShares = totalShares.toDecimalPlaces(6);
      const navPerShare = netAssetValue.div(totalShares);

      const previous = await NavValuation.findOne({
        where: {
          shareClassId: shareClass.id,
          status: { [Op.in]: COUNTED_NAV_STATUSES },
          valuationDate: { [Op.lt]: valuationDate },
        },
        order: [['valuationDate', 'DESC'], ['id', 'DESC']],
        transaction: t,
      });
      const priorNav = previous ? dec(previous.navPerShare) : dec(shareClass.initialNavPerShare);
      // Gross NAV/share adds back the fee accruals; both returns are measured against the prior struck NAV/share.
      const grossNavPerShare = netAssetValue.plus(managementFeeAccrued).plus(performanceFeeAccrued).div(totalShares);
      const netReturnPct = priorNav.gt(0) ? navPerShare.div(priorNav).minus(1) : ZERO;
      const grossReturnPct = priorNav.gt(0) ? grossNavPerShare.div(priorNav).minus(1) : ZERO;

      const valuation = await NavValuation.create(
        {
          fundId,
          shareClassId: shareClass.id,
          valuationDate,
          frequency,
          grossAssetValue: grossAssetValue.toFixed(2),
          liabilities: liabilities.toFixed(2),
          managementFeeAccrued: managementFeeAccrued.toFixed(2),
          performanceFeeAccrued: performanceFeeAccrued.toFixed(2),
          netAssetValue: netAssetValue.toFixed(2),
          totalShares: totalShares.toFixed(6),
          navPerShare: navPerShare.toFixed(6),
          grossReturnPct: grossReturnPct.toFixed(6),
          netReturnPct: netReturnPct.toFixed(6),
          longExposure: longExposure ? longExposure.toFixed(2) : null,
          shortExposure: shortExposure ? shortExposure.toFixed(2) : null,
          marginRequirement: marginRequirement ? marginRequirement.toFixed(2) : null,
          status,
          notes: data.notes ?? null,
          metadata: data.metadata ?? {},
        },
        { transaction: t },
      );

      // A draft is a preview; only struck/finalized valuations move the class.
      if (status !== 'draft') {
        await shareClass.update(
          {
            currentNavPerShare: navPerShare.toFixed(6),
            totalShares: totalShares.toFixed(6),
            totalNav: netAssetValue.toFixed(2),
          },
          { transaction: t },
        );
      }

      return { valuation, shareClass };
    });
  }

  // ----- Orders -----

  async listOrders(fundId: number, filters: Record<string, any> = {}) {
    await ensureFund(fundId);
    const where: Record<string, any> = { fundId };
    if (filters.shareClassId) where.shareClassId = parseId(filters.shareClassId, 'shareClassId');
    if (filters.investorEntityId) where.investorEntityId = parseId(filters.investorEntityId, 'investorEntityId');
    if (filters.orderType) {
      if (!HEDGE_ORDER_TYPES.includes(filters.orderType)) throw new AppError('Invalid orderType filter', 400);
      where.orderType = filters.orderType;
    }
    if (filters.status) {
      if (!HEDGE_ORDER_STATUSES.includes(filters.status)) throw new AppError('Invalid status filter', 400);
      where.status = filters.status;
    }
    return SubscriptionRedemption.findAll({
      where,
      order: [['requestDate', 'DESC'], ['id', 'DESC']],
    });
  }

  async submitOrder(fundId: number, data: Record<string, any>, options: HedgeServiceOptions = {}) {
    await ensureFund(fundId);
    const orderType = data.orderType as HedgeOrderType;
    if (!HEDGE_ORDER_TYPES.includes(orderType)) {
      throw new AppError(`orderType must be one of ${HEDGE_ORDER_TYPES.join(', ')}`, 400);
    }
    const investorEntityId = parseId(data.investorEntityId, 'investorEntityId');
    const requestedAmount = requireDecimal(data.requestedAmount, 'requestedAmount').toDecimalPlaces(2);
    if (!requestedAmount.gt(0)) throw new AppError('requestedAmount must be greater than zero', 400);
    const requestDate = parseDate(data.requestDate, 'requestDate', new Date());
    const settlementDate = parseDate(data.settlementDate, 'settlementDate', requestDate);
    if (settlementDate < requestDate) throw new AppError('settlementDate cannot be before requestDate', 400);
    const seriesCode = data.seriesCode ? String(data.seriesCode).trim() : DEFAULT_SERIES;

    const investor = await InvestorEntity.findByPk(investorEntityId, { attributes: ['id'] });
    if (!investor) throw new AppError('Investor entity not found', 404);

    return sequelize.transaction(async (t) => {
      const shareClass = await loadShareClass(fundId, data.shareClassId, t);
      const navPerShare = dec(shareClass.currentNavPerShare);
      if (!navPerShare.gt(0)) throw new AppError('Share class has no valid NAV per share', 400);

      const position = await InvestorHighWaterMark.findOne({
        where: { fundId, shareClassId: shareClass.id, investorEntityId, seriesCode },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      const base = {
        fundId,
        shareClassId: shareClass.id,
        investorEntityId,
        orderType,
        seriesCode,
        requestDate,
        settlementDate,
        navPerShare: navPerShare.toFixed(6),
        waiveLockUp: data.waiveLockUp === true,
        notes: data.notes ?? null,
      };
      const metadata: Record<string, any> = { ...(data.metadata || {}) };

      if (orderType === 'subscription') {
        if (shareClass.status === 'closed') throw new AppError('Share class is closed to subscriptions', 400);
        if (shareClass.status === 'soft_closed' && !position) {
          throw new AppError('Share class is soft-closed to new investors', 400);
        }
        const shares = requestedAmount.div(navPerShare).toDecimalPlaces(6);
        const lockUpExpiryDate = shareClass.lockUpMonths > 0 ? addMonths(settlementDate, shareClass.lockUpMonths) : null;

        let hwm: InvestorHighWaterMark;
        if (position) {
          const existingExpiry = position.lockUpExpiryDate ? new Date(position.lockUpExpiryDate) : null;
          const newExpiry = existingExpiry && lockUpExpiryDate
            ? (existingExpiry > lockUpExpiryDate ? existingExpiry : lockUpExpiryDate)
            : (lockUpExpiryDate ?? existingExpiry);
          hwm = await position.update(
            {
              currentShares: dec(position.currentShares).plus(shares).toFixed(6),
              investedCapital: dec(position.investedCapital).plus(requestedAmount).toFixed(2),
              lockUpExpiryDate: newExpiry,
            },
            { transaction: t },
          );
        } else {
          hwm = await InvestorHighWaterMark.create(
            {
              fundId,
              shareClassId: shareClass.id,
              investorEntityId,
              seriesCode,
              subscriptionDate: settlementDate,
              lockUpExpiryDate,
              currentShares: shares.toFixed(6),
              investedCapital: requestedAmount.toFixed(2),
              highWaterMarkNav: navPerShare.toFixed(6),
            },
            { transaction: t },
          );
        }

        await shareClass.update(
          {
            totalShares: dec(shareClass.totalShares).plus(shares).toFixed(6),
            totalNav: dec(shareClass.totalNav).plus(requestedAmount).toFixed(2),
          },
          { transaction: t },
        );

        const order = await SubscriptionRedemption.create(
          {
            ...base,
            requestedAmount: requestedAmount.toFixed(2),
            approvedAmount: requestedAmount.toFixed(2),
            gatedAmount: '0.00',
            shares: shares.toFixed(6),
            status: 'settled',
            lockUpExpiryDate,
            metadata,
          },
          { transaction: t },
        );
        const journalEntry = await this.generalLedgerService.safePostOperationalEvent({
          eventType: 'hedge_subscription',
          fundId,
          amount: requestedAmount.toFixed(2),
          entryDate: settlementDate,
          reference: `HF-SUB-${order.id}`,
          description: `Hedge fund subscription into ${shareClass.code || shareClass.name} (order ${order.id})`,
          sourceId: order.id,
          investorId: investorEntityId,
          userId: options.userId,
          metadata: { shareClassId: shareClass.id, seriesCode, orderId: order.id, shares: shares.toFixed(6) },
        }, t);
        return { order, highWaterMark: hwm, shareClass, journalEntryId: journalEntry?.id ?? null };
      }

      // Redemptions and side-pocket transfers draw on an existing liquid position.
      const currentShares = position ? dec(position.currentShares) : ZERO;
      if (!position || !currentShares.gt(0)) {
        throw new AppError('Investor holds no shares in this share class', 400);
      }
      const positionValue = currentShares.times(navPerShare).toDecimalPlaces(2, Decimal.ROUND_DOWN);

      if (orderType === 'side_pocket_transfer') {
        if (!shareClass.sidePocketEligible) throw new AppError('Share class is not eligible for side pockets', 400);
        if (requestedAmount.gt(positionValue)) {
          throw new AppError(`Side pocket transfer exceeds the investor's liquid position of ${positionValue.toFixed(2)}`, 400);
        }
        const shares = requestedAmount.eq(positionValue)
          ? currentShares
          : Decimal.min(requestedAmount.div(navPerShare).toDecimalPlaces(6), currentShares);

        await position.update(
          {
            currentShares: currentShares.minus(shares).toFixed(6),
            sidePocketBalance: dec(position.sidePocketBalance).plus(requestedAmount).toFixed(2),
          },
          { transaction: t },
        );
        await shareClass.update(
          {
            totalShares: maxDecimal(dec(shareClass.totalShares).minus(shares), ZERO).toFixed(6),
            totalNav: maxDecimal(dec(shareClass.totalNav).minus(requestedAmount), ZERO).toFixed(2),
          },
          { transaction: t },
        );
        const order = await SubscriptionRedemption.create(
          {
            ...base,
            requestedAmount: requestedAmount.toFixed(2),
            approvedAmount: requestedAmount.toFixed(2),
            gatedAmount: '0.00',
            shares: shares.toFixed(6),
            status: 'settled',
            lockUpExpiryDate: position.lockUpExpiryDate ?? null,
            metadata,
          },
          { transaction: t },
        );
        return { order, highWaterMark: position, shareClass };
      }

      // ----- Redemption -----
      const lockUpExpiry = position.lockUpExpiryDate ? new Date(position.lockUpExpiryDate) : null;
      if (lockUpExpiry && settlementDate < lockUpExpiry && data.waiveLockUp !== true) {
        throw new AppError(`Shares are locked up until ${isoDate(lockUpExpiry)}`, 400);
      }
      const noticeDays = Math.floor((settlementDate.getTime() - requestDate.getTime()) / MS_PER_DAY);
      if (data.waiveNotice !== true && shareClass.noticePeriodDays > 0 && noticeDays < shareClass.noticePeriodDays) {
        throw new AppError(
          `Notice period of ${shareClass.noticePeriodDays} days is required (${noticeDays} days given)`,
          400,
        );
      }

      let effectiveRequest = requestedAmount;
      if (effectiveRequest.gt(positionValue)) {
        metadata.originalRequestedAmount = requestedAmount.toFixed(2);
        effectiveRequest = positionValue;
      }

      const caps: Decimal[] = [];
      if (shareClass.investorGatePct !== null && shareClass.investorGatePct !== undefined) {
        caps.push(positionValue.times(toDecimalRate(shareClass.investorGatePct)).toDecimalPlaces(2, Decimal.ROUND_DOWN));
      }
      if (shareClass.fundGatePct !== null && shareClass.fundGatePct !== undefined) {
        caps.push(dec(shareClass.totalNav).times(toDecimalRate(shareClass.fundGatePct)).toDecimalPlaces(2, Decimal.ROUND_DOWN));
      }
      const minGateCap = caps.length ? Decimal.min(...caps) : null;

      let approvedAmount = effectiveRequest;
      let gatedAmount = ZERO;
      let status: 'settled' | 'gated' = 'settled';
      if (minGateCap && minGateCap.lt(effectiveRequest)) {
        approvedAmount = minGateCap;
        gatedAmount = effectiveRequest.minus(approvedAmount);
        status = 'gated';
        metadata.gateCaps = caps.map((c) => c.toFixed(2));
      }

      const shares = approvedAmount.eq(positionValue)
        ? currentShares
        : Decimal.min(approvedAmount.div(navPerShare).toDecimalPlaces(6), currentShares);
      const remainingShares = currentShares.minus(shares);
      // Invested capital is reduced pro rata to the shares redeemed.
      const remainingCapital = dec(position.investedCapital).times(remainingShares).div(currentShares);

      await position.update(
        {
          currentShares: remainingShares.toFixed(6),
          investedCapital: remainingCapital.toFixed(2),
        },
        { transaction: t },
      );
      await shareClass.update(
        {
          totalShares: maxDecimal(dec(shareClass.totalShares).minus(shares), ZERO).toFixed(6),
          totalNav: maxDecimal(dec(shareClass.totalNav).minus(approvedAmount), ZERO).toFixed(2),
        },
        { transaction: t },
      );

      const order = await SubscriptionRedemption.create(
        {
          ...base,
          requestedAmount: effectiveRequest.toFixed(2),
          approvedAmount: approvedAmount.toFixed(2),
          gatedAmount: gatedAmount.toFixed(2),
          shares: shares.toFixed(6),
          status,
          lockUpExpiryDate: position.lockUpExpiryDate ?? null,
          metadata,
        },
        { transaction: t },
      );
      let journalEntryId: number | null = null;
      if (approvedAmount.gt(0)) {
        const journalEntry = await this.generalLedgerService.safePostOperationalEvent({
          eventType: 'hedge_redemption',
          fundId,
          amount: approvedAmount.toFixed(2),
          entryDate: settlementDate,
          reference: `HF-RED-${order.id}`,
          description: `Hedge fund redemption from ${shareClass.code || shareClass.name} (order ${order.id})`,
          sourceId: order.id,
          investorId: investorEntityId,
          userId: options.userId,
          metadata: { shareClassId: shareClass.id, seriesCode, orderId: order.id, shares: shares.toFixed(6), status },
        }, t);
        journalEntryId = journalEntry?.id ?? null;
      }
      return { order, highWaterMark: position, shareClass, journalEntryId };
    });
  }

  /**
   * Processes every redemption request for one dealing date as a single batch, so the fund-level
   * gate is applied period-wide rather than first-come-first-served.
   *
   * Per request: lock-up / notice checks, cap at position value, then the investor-level gate
   * (investorAllowable). If the sum of investorAllowable exceeds the fund gate
   * (class NAV * fundGatePct), every request is scaled by fundGateCap / totalAllowable and floored
   * to cents, so total approved never exceeds the cap.
   */
  async processRedemptionBatch(
    fundId: number,
    data: { shareClassId: unknown; settlementDate: unknown; requestDate?: unknown; requests: unknown },
    options: HedgeServiceOptions = {},
  ) {
    await ensureFund(fundId);
    const settlementDate = parseDate(data.settlementDate, 'settlementDate');
    const batchRequestDate = parseDate(data.requestDate, 'requestDate', settlementDate);
    if (!Array.isArray(data.requests) || data.requests.length === 0) {
      throw new AppError('requests must be a non-empty array', 400);
    }

    const seen = new Set<string>();
    const requests = (data.requests as RedemptionBatchRequest[]).map((raw, index) => {
      if (!raw || typeof raw !== 'object') throw new AppError(`requests[${index}] must be an object`, 400);
      const investorEntityId = parseId(raw.investorEntityId, `requests[${index}].investorEntityId`);
      const requestedAmount = requireDecimal(raw.requestedAmount, `requests[${index}].requestedAmount`).toDecimalPlaces(2);
      if (!requestedAmount.gt(0)) throw new AppError(`requests[${index}].requestedAmount must be greater than zero`, 400);
      const requestDate = parseDate(raw.requestDate, `requests[${index}].requestDate`, batchRequestDate);
      if (settlementDate < requestDate) {
        throw new AppError(`requests[${index}]: settlementDate cannot be before requestDate`, 400);
      }
      const seriesCode = raw.seriesCode ? String(raw.seriesCode).trim() : DEFAULT_SERIES;
      const key = `${investorEntityId}:${seriesCode}`;
      if (seen.has(key)) {
        throw new AppError(`Duplicate request for investor ${investorEntityId} series ${seriesCode} in batch`, 400);
      }
      seen.add(key);
      return {
        index,
        investorEntityId,
        requestedAmount,
        requestDate,
        seriesCode,
        waiveLockUp: raw.waiveLockUp === true,
        waiveNotice: raw.waiveNotice === true,
      };
    });

    return sequelize.transaction(async (t) => {
      const shareClass = await loadShareClass(fundId, data.shareClassId, t);
      const navPerShare = dec(shareClass.currentNavPerShare);
      if (!navPerShare.gt(0)) throw new AppError('Share class has no valid NAV per share', 400);
      const classTotalNav = navPerShare.times(dec(shareClass.totalShares)).toDecimalPlaces(2, Decimal.ROUND_DOWN);
      const investorGateRate = shareClass.investorGatePct !== null && shareClass.investorGatePct !== undefined
        ? toDecimalRate(shareClass.investorGatePct)
        : null;

      // Pass 1: validate every request and compute its investor-level allowable amount.
      const evaluated = [];
      for (const req of requests) {
        const position = await InvestorHighWaterMark.findOne({
          where: { fundId, shareClassId: shareClass.id, investorEntityId: req.investorEntityId, seriesCode: req.seriesCode },
          transaction: t,
          lock: t.LOCK.UPDATE,
        });
        const currentShares = position ? dec(position.currentShares) : ZERO;
        if (!position || !currentShares.gt(0)) {
          throw new AppError(
            `requests[${req.index}]: investor ${req.investorEntityId} holds no shares in series ${req.seriesCode}`,
            400,
          );
        }
        const lockUpExpiry = position.lockUpExpiryDate ? new Date(position.lockUpExpiryDate) : null;
        if (lockUpExpiry && settlementDate < lockUpExpiry && !req.waiveLockUp) {
          throw new AppError(
            `requests[${req.index}]: shares of investor ${req.investorEntityId} are locked up until ${isoDate(lockUpExpiry)}`,
            400,
          );
        }
        const noticeDays = Math.floor((settlementDate.getTime() - req.requestDate.getTime()) / MS_PER_DAY);
        if (!req.waiveNotice && shareClass.noticePeriodDays > 0 && noticeDays < shareClass.noticePeriodDays) {
          throw new AppError(
            `requests[${req.index}]: notice period of ${shareClass.noticePeriodDays} days is required (${noticeDays} days given)`,
            400,
          );
        }

        const positionValue = currentShares.times(navPerShare).toDecimalPlaces(2, Decimal.ROUND_DOWN);
        const effectiveRequest = Decimal.min(req.requestedAmount, positionValue);
        const investorGateCap = investorGateRate
          ? positionValue.times(investorGateRate).toDecimalPlaces(2, Decimal.ROUND_DOWN)
          : null;
        const investorAllowable = investorGateCap ? Decimal.min(effectiveRequest, investorGateCap) : effectiveRequest;
        evaluated.push({ req, position, currentShares, positionValue, effectiveRequest, investorGateCap, investorAllowable });
      }

      // Pass 2: apply the fund-level gate pro rata across the whole period.
      const totalAllowable = evaluated.reduce((acc, e) => acc.plus(e.investorAllowable), ZERO);
      const fundGateCap = shareClass.fundGatePct !== null && shareClass.fundGatePct !== undefined
        ? classTotalNav.times(toDecimalRate(shareClass.fundGatePct)).toDecimalPlaces(2, Decimal.ROUND_DOWN)
        : null;
      const fundGateApplied = fundGateCap !== null && totalAllowable.gt(fundGateCap);
      const scale = fundGateApplied ? (fundGateCap as Decimal).div(totalAllowable) : new Decimal(1);

      let totalRequested = ZERO;
      let totalApproved = ZERO;
      let totalGated = ZERO;
      let totalSharesRedeemed = ZERO;
      const orders: SubscriptionRedemption[] = [];

      for (const e of evaluated) {
        const { req, position, currentShares, positionValue, effectiveRequest } = e;
        // Strict floor on every prorated amount keeps the batch total at or under the fund gate cap.
        const approvedAmount = fundGateApplied
          ? e.investorAllowable.times(scale).toDecimalPlaces(2, Decimal.ROUND_DOWN)
          : e.investorAllowable;
        const gatedAmount = effectiveRequest.minus(approvedAmount);
        const status: 'settled' | 'gated' = gatedAmount.gt(0) ? 'gated' : 'settled';

        const shares = approvedAmount.eq(positionValue)
          ? currentShares
          : Decimal.min(approvedAmount.div(navPerShare).toDecimalPlaces(6), currentShares);
        const remainingShares = currentShares.minus(shares);
        const remainingCapital = dec(position.investedCapital).times(remainingShares).div(currentShares);

        if (shares.gt(0)) {
          await position.update(
            { currentShares: remainingShares.toFixed(6), investedCapital: remainingCapital.toFixed(2) },
            { transaction: t },
          );
        }

        const metadata: Record<string, any> = {
          batch: true,
          fundGateApplied,
          investorAllowable: e.investorAllowable.toFixed(2),
          ...(e.investorGateCap ? { investorGateCap: e.investorGateCap.toFixed(2) } : {}),
          ...(fundGateApplied ? { fundGateCap: (fundGateCap as Decimal).toFixed(2), prorationFactor: scale.toFixed(10) } : {}),
          ...(req.requestedAmount.gt(effectiveRequest) ? { originalRequestedAmount: req.requestedAmount.toFixed(2) } : {}),
        };

        const order = await SubscriptionRedemption.create(
          {
            fundId,
            shareClassId: shareClass.id,
            investorEntityId: req.investorEntityId,
            orderType: 'redemption',
            seriesCode: req.seriesCode,
            requestDate: req.requestDate,
            settlementDate,
            navPerShare: navPerShare.toFixed(6),
            waiveLockUp: req.waiveLockUp,
            notes: null,
            requestedAmount: effectiveRequest.toFixed(2),
            approvedAmount: approvedAmount.toFixed(2),
            gatedAmount: gatedAmount.toFixed(2),
            shares: shares.toFixed(6),
            status,
            lockUpExpiryDate: position.lockUpExpiryDate ?? null,
            metadata,
          },
          { transaction: t },
        );
        orders.push(order);

        totalRequested = totalRequested.plus(effectiveRequest);
        totalApproved = totalApproved.plus(approvedAmount);
        totalGated = totalGated.plus(gatedAmount);
        totalSharesRedeemed = totalSharesRedeemed.plus(shares);
      }

      await shareClass.update(
        {
          totalShares: maxDecimal(dec(shareClass.totalShares).minus(totalSharesRedeemed), ZERO).toFixed(6),
          totalNav: maxDecimal(dec(shareClass.totalNav).minus(totalApproved), ZERO).toFixed(2),
        },
        { transaction: t },
      );

      let journalEntryId: number | null = null;
      if (totalApproved.gt(0)) {
        const journalEntry = await this.generalLedgerService.safePostOperationalEvent({
          eventType: 'hedge_redemption',
          fundId,
          amount: totalApproved.toFixed(2),
          entryDate: settlementDate,
          reference: `HF-REDBATCH-${shareClass.id}-${isoDate(settlementDate)}`,
          description: `Hedge fund redemption batch for ${shareClass.code || shareClass.name} on ${isoDate(settlementDate)}`,
          sourceId: `batch:${shareClass.id}:${isoDate(settlementDate)}:${orders[0]?.id ?? ''}`,
          userId: options.userId,
          metadata: {
            shareClassId: shareClass.id,
            orderIds: orders.map((o) => o.id),
            fundGateApplied,
            fundGateCap: fundGateCap ? fundGateCap.toFixed(2) : null,
          },
        }, t);
        journalEntryId = journalEntry?.id ?? null;
      }

      return {
        fundGateApplied,
        fundGateCap: fundGateCap ? fundGateCap.toFixed(2) : null,
        totalRequested: totalRequested.toFixed(2),
        totalApproved: totalApproved.toFixed(2),
        totalGated: totalGated.toFixed(2),
        classTotalNav: classTotalNav.toFixed(2),
        navPerShare: navPerShare.toFixed(6),
        journalEntryId,
        orders,
      };
    });
  }

  // ----- Series roll-up -----

  /**
   * Consolidates every non-MAIN series in a share class into each investor's MAIN series once the
   * series is at or above its high-water mark (no unrecovered loss to protect). Shares move 1:1
   * because all series in a class are priced at the class NAV per share. Series still below their
   * HWM are skipped and reported.
   */
  async rollUpSeries(fundId: number, data: { shareClassId: unknown; asOfDate?: unknown; navPerShare?: unknown }) {
    await ensureFund(fundId);
    const asOfDate = parseDate(data.asOfDate, 'asOfDate', new Date());
    const overrideNav = parseDecimal(data.navPerShare, 'navPerShare', { required: false });
    if (overrideNav && !overrideNav.gt(0)) throw new AppError('navPerShare must be greater than zero', 400);

    return sequelize.transaction(async (t) => {
      const shareClass = await loadShareClass(fundId, data.shareClassId, t);
      const nav = overrideNav ?? dec(shareClass.currentNavPerShare);
      if (!nav.gt(0)) throw new AppError('Share class has no valid NAV per share', 400);

      const seriesRows = await InvestorHighWaterMark.findAll({
        where: {
          fundId,
          shareClassId: shareClass.id,
          seriesCode: { [Op.ne]: DEFAULT_SERIES },
          currentShares: { [Op.gt]: 0 },
        },
        order: [['investorEntityId', 'ASC'], ['id', 'ASC']],
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      let rolledUpCount = 0;
      let skippedCount = 0;
      const details: Record<string, any>[] = [];

      for (const series of seriesRows) {
        const shares = dec(series.currentShares);
        const seriesHwm = dec(series.highWaterMarkNav);
        if (nav.lt(seriesHwm)) {
          skippedCount += 1;
          details.push({
            highWaterMarkId: series.id,
            investorEntityId: series.investorEntityId,
            seriesCode: series.seriesCode,
            status: 'skipped',
            reason: `NAV per share ${nav.toFixed(6)} is below the series high-water mark ${seriesHwm.toFixed(6)}`,
            shares: shares.toFixed(6),
            highWaterMarkNav: seriesHwm.toFixed(6),
          });
          continue;
        }

        const dollarValue = shares.times(nav).toDecimalPlaces(2);
        const investedCapital = dec(series.investedCapital);
        const sidePocket = dec(series.sidePocketBalance);
        const lossCarryforward = dec(series.lossCarryforward);

        let main = await InvestorHighWaterMark.findOne({
          where: { fundId, shareClassId: shareClass.id, investorEntityId: series.investorEntityId, seriesCode: DEFAULT_SERIES },
          transaction: t,
          lock: t.LOCK.UPDATE,
        });
        const createdMain = !main;
        const mainHwmBefore = main ? dec(main.highWaterMarkNav) : null;

        if (main) {
          const mainExpiry = main.lockUpExpiryDate ? new Date(main.lockUpExpiryDate) : null;
          const seriesExpiry = series.lockUpExpiryDate ? new Date(series.lockUpExpiryDate) : null;
          const lockUpExpiryDate = mainExpiry && seriesExpiry
            ? (mainExpiry > seriesExpiry ? mainExpiry : seriesExpiry)
            : (mainExpiry ?? seriesExpiry);
          // The MAIN series keeps its own HWM; an empty MAIN row adopts the incoming series' HWM.
          const mainEmpty = !dec(main.currentShares).gt(0);
          main = await main.update(
            {
              currentShares: dec(main.currentShares).plus(shares).toFixed(6),
              investedCapital: dec(main.investedCapital).plus(investedCapital).toFixed(2),
              sidePocketBalance: dec(main.sidePocketBalance).plus(sidePocket).toFixed(2),
              lossCarryforward: dec(main.lossCarryforward).plus(lossCarryforward).toFixed(2),
              lockUpExpiryDate,
              ...(mainEmpty ? { highWaterMarkNav: seriesHwm.toFixed(6) } : {}),
            },
            { transaction: t },
          );
        } else {
          main = await InvestorHighWaterMark.create(
            {
              fundId,
              shareClassId: shareClass.id,
              investorEntityId: series.investorEntityId,
              seriesCode: DEFAULT_SERIES,
              subscriptionDate: series.subscriptionDate,
              lockUpExpiryDate: series.lockUpExpiryDate ?? null,
              currentShares: shares.toFixed(6),
              investedCapital: investedCapital.toFixed(2),
              highWaterMarkNav: seriesHwm.toFixed(6),
              lastCrystallizedNav: series.lastCrystallizedNav ?? null,
              lossCarryforward: lossCarryforward.toFixed(2),
              sidePocketBalance: sidePocket.toFixed(2),
              metadata: { createdByRollUp: true, rolledUpAt: isoDate(asOfDate) },
            },
            { transaction: t },
          );
        }

        await series.update(
          {
            currentShares: '0.000000',
            investedCapital: '0.00',
            sidePocketBalance: '0.00',
            lossCarryforward: '0.00',
            metadata: {
              ...(series.metadata || {}),
              rolledUpTo: DEFAULT_SERIES,
              rolledUpAt: isoDate(asOfDate),
              rolledUpShares: shares.toFixed(6),
              rolledUpNavPerShare: nav.toFixed(6),
              rolledUpIntoHighWaterMarkId: main.id,
            },
          },
          { transaction: t },
        );

        rolledUpCount += 1;
        details.push({
          highWaterMarkId: series.id,
          investorEntityId: series.investorEntityId,
          seriesCode: series.seriesCode,
          status: 'rolled_up',
          shares: shares.toFixed(6),
          dollarValue: dollarValue.toFixed(2),
          investedCapital: investedCapital.toFixed(2),
          sidePocketBalance: sidePocket.toFixed(2),
          seriesHighWaterMark: seriesHwm.toFixed(6),
          targetHighWaterMarkId: main.id,
          targetCreated: createdMain,
          targetHighWaterMarkBefore: mainHwmBefore ? mainHwmBefore.toFixed(6) : null,
          targetHighWaterMarkAfter: dec(main.highWaterMarkNav).toFixed(6),
          targetSharesAfter: dec(main.currentShares).toFixed(6),
        });
      }

      return {
        shareClassId: shareClass.id,
        targetSeries: DEFAULT_SERIES,
        asOfDate: isoDate(asOfDate),
        navPerShare: nav.toFixed(6),
        rolledUpCount,
        skippedCount,
        details,
      };
    });
  }

  // ----- High-water marks & crystallization -----

  async listHighWaterMarks(fundId: number, shareClassId?: number) {
    await ensureFund(fundId);
    const where: Record<string, any> = { fundId };
    if (shareClassId) where.shareClassId = shareClassId;
    return InvestorHighWaterMark.findAll({
      where,
      order: [['shareClassId', 'ASC'], ['investorEntityId', 'ASC'], ['seriesCode', 'ASC']],
    });
  }

  /**
   * Crystallizes performance fees per investor position.
   * effectiveHwm = reference NAV * (1 + hurdle). With high-water marks enabled the reference is the
   * investor's HWM; when disabled it is the last crystallized NAV, and losses below it carry forward.
   * grossGain = (nav - effectiveHwm) * shares; taxableGain = max(0, grossGain - lossCarryforward);
   * fee = taxableGain * performanceFeeRate, settled by cancelling fee / nav shares.
   */
  async crystallizePerformanceFees(
    fundId: number,
    data: { shareClassId: unknown; crystallizationDate?: unknown; navPerShare?: unknown },
    options: HedgeServiceOptions = {},
  ) {
    await ensureFund(fundId);
    const crystallizationDate = parseDate(data.crystallizationDate, 'crystallizationDate', new Date());
    const overrideNav = parseDecimal(data.navPerShare, 'navPerShare', { required: false });
    if (overrideNav && !overrideNav.gt(0)) throw new AppError('navPerShare must be greater than zero', 400);

    return sequelize.transaction(async (t) => {
      const shareClass = await loadShareClass(fundId, data.shareClassId, t);
      const nav = overrideNav ?? dec(shareClass.currentNavPerShare);
      if (!nav.gt(0)) throw new AppError('Share class has no valid NAV per share', 400);
      const hurdle = toDecimalRate(shareClass.hurdleRate);
      const feeRate = toDecimalRate(shareClass.performanceFeeRate);

      const positions = await InvestorHighWaterMark.findAll({
        where: { fundId, shareClassId: shareClass.id, currentShares: { [Op.gt]: 0 } },
        order: [['id', 'ASC']],
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      let totalFee = ZERO;
      let totalFeeShares = ZERO;
      const records: Record<string, any>[] = [];

      for (const hwm of positions) {
        const shares = dec(hwm.currentShares);
        const reference = shareClass.highWaterMarkEnabled
          ? dec(hwm.highWaterMarkNav)
          : dec(hwm.lastCrystallizedNav ?? hwm.highWaterMarkNav);
        const effectiveHwm = reference.times(hurdle.plus(1));
        const lossCarryforward = dec(hwm.lossCarryforward);
        const record: Record<string, any> = {
          highWaterMarkId: hwm.id,
          investorEntityId: hwm.investorEntityId,
          seriesCode: hwm.seriesCode,
          shares: shares.toFixed(6),
          navPerShare: nav.toFixed(6),
          previousHighWaterMark: dec(hwm.highWaterMarkNav).toFixed(6),
          effectiveHighWaterMark: effectiveHwm.toFixed(6),
          grossGain: '0.00',
          lossOffset: '0.00',
          taxableGain: '0.00',
          fee: '0.00',
          feeShares: '0.000000',
          crystallized: false,
        };

        if (nav.gt(effectiveHwm)) {
          const grossGain = nav.minus(effectiveHwm).times(shares);
          const taxableGain = maxDecimal(grossGain.minus(lossCarryforward), ZERO);
          const remainingLoss = maxDecimal(lossCarryforward.minus(grossGain), ZERO);
          const fee = taxableGain.times(feeRate).toDecimalPlaces(2);
          const feeShares = Decimal.min(fee.div(nav).toDecimalPlaces(6), shares);

          await hwm.update(
            {
              currentShares: shares.minus(feeShares).toFixed(6),
              highWaterMarkNav: nav.toFixed(6),
              lastCrystallizedNav: nav.toFixed(6),
              lossCarryforward: remainingLoss.toFixed(2),
              crystallizedPerformanceFee: dec(hwm.crystallizedPerformanceFee).plus(fee).toFixed(2),
              lastCrystallizationDate: crystallizationDate,
            },
            { transaction: t },
          );
          totalFee = totalFee.plus(fee);
          totalFeeShares = totalFeeShares.plus(feeShares);
          Object.assign(record, {
            grossGain: grossGain.toFixed(2),
            lossOffset: Decimal.min(grossGain, lossCarryforward).toFixed(2),
            taxableGain: taxableGain.toFixed(2),
            fee: fee.toFixed(2),
            feeShares: feeShares.toFixed(6),
            remainingShares: shares.minus(feeShares).toFixed(6),
            newHighWaterMark: nav.toFixed(6),
            remainingLossCarryforward: remainingLoss.toFixed(2),
            crystallized: true,
          });
        } else if (!shareClass.highWaterMarkEnabled) {
          // No HWM: the reference resets each crystallization and the shortfall carries forward as a loss.
          const loss = maxDecimal(reference.minus(nav), ZERO).times(shares);
          const newLoss = lossCarryforward.plus(loss);
          await hwm.update(
            {
              lastCrystallizedNav: nav.toFixed(6),
              lossCarryforward: newLoss.toFixed(2),
              lastCrystallizationDate: crystallizationDate,
            },
            { transaction: t },
          );
          record.remainingLossCarryforward = newLoss.toFixed(2);
        }
        records.push(record);
      }

      if (totalFee.gt(0)) {
        await shareClass.update(
          {
            totalShares: maxDecimal(dec(shareClass.totalShares).minus(totalFeeShares), ZERO).toFixed(6),
            totalNav: maxDecimal(dec(shareClass.totalNav).minus(totalFee), ZERO).toFixed(2),
          },
          { transaction: t },
        );
      }

      let journalEntryId: number | null = null;
      if (totalFee.gt(0)) {
        const journalEntry = await this.generalLedgerService.safePostOperationalEvent({
          eventType: 'hedge_performance_fee',
          fundId,
          amount: totalFee.toFixed(2),
          entryDate: crystallizationDate,
          reference: `HF-PERF-${shareClass.id}-${isoDate(crystallizationDate)}`,
          description: `Performance fee crystallization for ${shareClass.code || shareClass.name} on ${isoDate(crystallizationDate)}`,
          sourceId: shareClass.id,
          userId: options.userId,
          metadata: { shareClassId: shareClass.id, navPerShare: nav.toFixed(6), totalFeeShares: totalFeeShares.toFixed(6) },
        }, t);
        journalEntryId = journalEntry?.id ?? null;
      }

      return {
        shareClassId: shareClass.id,
        crystallizationDate: isoDate(crystallizationDate),
        journalEntryId,
        navPerShare: nav.toFixed(6),
        totalCrystallizedFee: totalFee.toFixed(2),
        totalFeeShares: totalFeeShares.toFixed(6),
        records,
      };
    });
  }

  // ----- Analytics -----

  private async shareClassAnalytics(shareClass: HedgeShareClass) {
    const valuations = await NavValuation.findAll({
      where: { shareClassId: shareClass.id, status: { [Op.in]: COUNTED_NAV_STATUSES } },
      order: [['valuationDate', 'ASC'], ['id', 'ASC']],
    });
    const metrics = computeSeriesMetrics(
      valuations.map((v) => ({ navPerShare: v.navPerShare, frequency: v.frequency })),
    );
    const latest = valuations[valuations.length - 1];
    const latestNav = latest ? dec(latest.netAssetValue) : ZERO;
    const longExp = latest ? dec(latest.longExposure) : ZERO;
    const shortExp = latest ? dec(latest.shortExposure).abs() : ZERO;
    const margin = latest ? dec(latest.marginRequirement) : ZERO;
    const grossExposure = longExp.plus(shortExp);
    const netExposure = longExp.minus(shortExp);

    return {
      shareClassId: shareClass.id,
      shareClassName: shareClass.name,
      ...metrics,
      grossExposure: grossExposure.toFixed(2),
      netExposure: netExposure.toFixed(2),
      grossExposurePct: latestNav.gt(0) ? grossExposure.div(latestNav).toFixed(6) : '0.000000',
      netExposurePct: latestNav.gt(0) ? netExposure.div(latestNav).toFixed(6) : '0.000000',
      marginUtilization: latestNav.gt(0) ? margin.div(latestNav).toFixed(6) : '0.000000',
      latestNavPerShare: latest ? dec(latest.navPerShare).toFixed(6) : dec(shareClass.currentNavPerShare).toFixed(6),
      latestValuationDate: latest ? isoDate(latest.valuationDate) : null,
      totalNav: dec(shareClass.totalNav).toFixed(2),
      valuationCount: valuations.length,
    };
  }

  /**
   * Valuation-based analytics. With a shareClassId, metrics are for that class. Without one,
   * returns series can't be blended across classes, so the headline metrics come from the
   * largest class by NAV, totalNav is fund-wide, and every class is listed in byShareClass.
   */
  async getFundAnalytics(fundId: number, shareClassId?: number) {
    await ensureFund(fundId);
    if (shareClassId) {
      const shareClass = await loadShareClass(fundId, shareClassId);
      return this.shareClassAnalytics(shareClass);
    }

    const classes = await HedgeShareClass.findAll({ where: { fundId }, order: [['id', 'ASC']] });
    const byShareClass = [];
    for (const sc of classes) byShareClass.push(await this.shareClassAnalytics(sc));

    const fundTotalNav = classes.reduce((acc, sc) => acc.plus(dec(sc.totalNav)), ZERO);
    const primary = byShareClass.reduce<(typeof byShareClass)[number] | null>(
      (best, cur) => (!best || dec(cur.totalNav).gt(dec(best.totalNav)) ? cur : best),
      null,
    );
    const headline = primary ?? {
      ...computeSeriesMetrics([]),
      shareClassId: null,
      shareClassName: null,
      grossExposure: '0.00',
      netExposure: '0.00',
      grossExposurePct: '0.000000',
      netExposurePct: '0.000000',
      marginUtilization: '0.000000',
      latestNavPerShare: '0.000000',
      latestValuationDate: null,
      valuationCount: 0,
    };

    return {
      ...headline,
      primaryShareClassId: headline.shareClassId,
      totalNav: fundTotalNav.toFixed(2),
      shareClassCount: classes.length,
      byShareClass,
    };
  }
}

const hedgeFundService = new HedgeFundService();
export default hedgeFundService;
