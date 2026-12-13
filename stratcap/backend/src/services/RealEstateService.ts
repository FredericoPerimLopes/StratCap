import { Op, Transaction } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';
import { AppError } from '../middleware/errorHandler';
import Fund from '../models/Fund';
import Investment from '../models/Investment';
import RealEstateProperty, {
  PROPERTY_STATUSES,
  PROPERTY_TYPES,
  RealEstatePropertyAttributes,
} from '../models/RealEstateProperty';
import PropertyDebt, { DEBT_STATUSES, DrawScheduleEntry, LOAN_TYPES, RATE_TYPES } from '../models/PropertyDebt';
import CapitalActivity from '../models/CapitalActivity';
import Commitment from '../models/Commitment';
import DistributionAllocation from '../models/DistributionAllocation';
import { toDecimalRate } from './PreferredReturnService';
import { GeneralLedgerService } from './GeneralLedgerService';

// ---- Types ---------------------------------------------------------------

export type RealEstateFeeType = 'acquisition' | 'asset_management' | 'development' | 'disposition';
export const REAL_ESTATE_FEE_TYPES: RealEstateFeeType[] = ['acquisition', 'asset_management', 'development', 'disposition'];

export interface CovenantBreach {
  debtId: number;
  propertyId: number;
  propertyName: string;
  lender: string;
  covenant: 'min_dscr' | 'max_ltv';
  threshold: string;
  actual: string;
}

export interface PropertyDebtMetrics {
  totalDebt: string;
  totalAnnualDebtService: string;
  ltv: string | null;
  dscr: string | null;
  debtYield: string | null;
  covenantBreaches: CovenantBreach[];
}

export interface DrawInput {
  drawAmount: unknown;
  drawDate?: unknown;
  description?: unknown;
  capexCategory?: unknown;
}

export type RealEstateDistributionCategory =
  | 'operating_income'
  | 'refinancing_proceeds'
  | 'return_of_capital'
  | 'disposition_gain';
export const REAL_ESTATE_DISTRIBUTION_CATEGORIES: RealEstateDistributionCategory[] = [
  'operating_income',
  'refinancing_proceeds',
  'return_of_capital',
  'disposition_gain',
];

export interface RealEstateDistributionInput {
  eventNumber: unknown;
  eventDate: unknown;
  description?: unknown;
  distributionCategory: unknown;
  totalDistributionAmount: unknown;
  propertyId?: unknown;
  notes?: unknown;
  createdBy?: unknown;
}

export interface RealEstateFeeInput {
  fundId?: unknown;
  propertyId?: unknown;
  feeType: unknown;
  basisAmount?: unknown;
  /** Which property figure to use when basisAmount is omitted (see calculateRealEstateFee). */
  basis?: unknown;
  rate?: unknown;
  equityPercentage?: unknown;
  periodMonths?: unknown;
}

export interface PromoteTierInput {
  name?: unknown;
  type?: unknown;
  hurdleIrr?: unknown;
  emHurdle?: unknown;
  lpSplit?: unknown;
  gpSplit?: unknown;
  catchUpPct?: unknown;
  targetGpShare?: unknown;
}

export interface PromoteWaterfallInput {
  fundId?: unknown;
  totalProceeds: unknown;
  investedEquity: unknown;
  holdingPeriodYears?: unknown;
  hurdleIrr?: unknown;
  catchUpPct?: unknown;
  lpSplitAfterHurdle?: unknown;
  gpPromoteAfterHurdle?: unknown;
  tiers?: unknown;
}

type TierType = 'return_of_capital' | 'preferred_return' | 'catch_up' | 'promote';

interface NormalizedTier {
  name: string;
  type: TierType;
  hurdleIrr: Decimal | null;
  emHurdle: Decimal | null;
  lpSplit: Decimal;
  gpSplit: Decimal;
  catchUpPct: Decimal | null;
  targetGpShare: Decimal | null;
}

// ---- Constants -----------------------------------------------------------

/** Debt that still sits on the property; paid-off and defaulted loans are excluded from metrics. */
const OUTSTANDING_DEBT_STATUSES = ['active', 'drawn'] as const;

/**
 * Which DistributionAllocation bucket each category lands in. `gain` on the allocation row holds
 * preferred return + capital gains (same convention as DistributionService); the named bucket is
 * recorded in waterfallCalculations.
 */
const DISTRIBUTION_BUCKETS: Record<RealEstateDistributionCategory, 'preferredReturn' | 'returnOfCapital' | 'capitalGains'> = {
  operating_income: 'preferredReturn',
  refinancing_proceeds: 'returnOfCapital',
  return_of_capital: 'returnOfCapital',
  disposition_gain: 'capitalGains',
};

const DEFAULT_FEE_RATES: Record<RealEstateFeeType, string> = {
  acquisition: '0.01',
  asset_management: '0.01',
  development: '0.04',
  disposition: '0.005',
};

const DEFAULT_HURDLE_IRR = new Decimal('0.08');
const DEFAULT_GP_PROMOTE = new Decimal('0.20');

/** Largest value each DECIMAL(p, s) ratio column can hold. */
const COLUMN_MAX = {
  rate86: new Decimal('99.999999'),
  dscr104: new Decimal('999999.9999'),
};

const PROPERTY_FIELDS = [
  'investmentId', 'name', 'code', 'spvEntityName', 'propertyType', 'address', 'city', 'state', 'country',
  'acquisitionDate', 'status', 'squareFootage', 'unitCount', 'occupancyRate', 'ownershipPercentage',
  'purchasePrice', 'capexBudget', 'capexSpent', 'currentValuation', 'grossPotentialRent', 'operatingExpenses',
  'annualNoi', 'jvStructure', 'promoteTerms', 'metadata',
] as const;

// ---- Parsing helpers -----------------------------------------------------

const isBlank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

const has = (data: Record<string, any>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(data, key) && data[key] !== undefined;

const toDecimal = (value: unknown, field: string, opts: { allowNegative?: boolean } = {}): Decimal => {
  if (isBlank(value)) throw new AppError(`${field} is required`, 400);
  if (typeof value !== 'number' && typeof value !== 'string' && !(value instanceof Decimal)) {
    throw new AppError(`${field} must be a number`, 400);
  }
  let d: Decimal;
  try {
    d = new Decimal(typeof value === 'string' ? value.trim() : value);
  } catch {
    throw new AppError(`${field} must be a number`, 400);
  }
  if (!d.isFinite()) throw new AppError(`${field} must be a finite number`, 400);
  if (!opts.allowNegative && d.lt(0)) throw new AppError(`${field} cannot be negative`, 400);
  return d;
};

const toMoney = (value: unknown, field: string): Decimal => toDecimal(value, field).toDecimalPlaces(2);

/** A rate given as a fraction (0.065) or percent (6.5), normalized to a fraction in [0, max]. */
const toRate = (value: unknown, field: string, opts: { max?: number; positive?: boolean } = {}): Decimal => {
  const rate = toDecimalRate(toDecimal(value, field));
  const max = opts.max ?? 1;
  if (rate.gt(max)) throw new AppError(`${field} must be at most ${max * 100}%`, 400);
  if (opts.positive && rate.lte(0)) throw new AppError(`${field} must be greater than 0`, 400);
  return rate;
};

const toPositiveInt = (value: unknown, field: string): number => {
  const n = Number(value);
  if (isBlank(value) || !Number.isInteger(n) || n <= 0) {
    throw new AppError(`${field} must be a positive integer`, 400);
  }
  return n;
};

const toNonNegativeInt = (value: unknown, field: string): number => {
  const n = Number(value);
  if (isBlank(value) || !Number.isInteger(n) || n < 0) {
    throw new AppError(`${field} must be a non-negative integer`, 400);
  }
  return n;
};

const toDate = (value: unknown, field: string): Date => {
  if (isBlank(value)) throw new AppError(`${field} is required`, 400);
  const d = value instanceof Date ? value : new Date(value as any);
  if (isNaN(d.getTime())) throw new AppError(`${field} must be a valid date`, 400);
  return d;
};

const toText = (value: unknown, field: string, required = false): string | null => {
  if (isBlank(value)) {
    if (required) throw new AppError(`${field} is required`, 400);
    return null;
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new AppError(`${field} must be text`, 400);
  }
  return String(value).trim();
};

const toEnum = <T extends string>(value: unknown, field: string, allowed: readonly T[]): T => {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new AppError(`Invalid ${field}. Allowed: ${allowed.join(', ')}`, 400);
  }
  return value as T;
};

const toObject = (value: unknown, field: string): Record<string, any> => {
  if (value === null || value === undefined) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new AppError(`${field} must be an object`, 400);
  return value as Record<string, any>;
};

const dec = (value: Decimal.Value | null | undefined): Decimal => {
  if (value === null || value === undefined || value === '') return new Decimal(0);
  try {
    const d = new Decimal(value);
    return d.isFinite() ? d : new Decimal(0);
  } catch {
    return new Decimal(0);
  }
};

const clamp = (value: Decimal, max: Decimal): Decimal => (value.gt(max) ? max : value);

const ratioOrNull = (num: Decimal, den: Decimal): Decimal | null => (den.gt(0) ? num.div(den) : null);

// ---- Pure math -----------------------------------------------------------

/**
 * Annual debt service. Amortizing loans (amortizationMonths > 0, no IO period) use the
 * level-payment annuity on the current balance: P * r / (1 - (1 + r)^-n) * 12 with r = rate / 12.
 * Everything else is interest-only: balance * rate.
 */
export const computeAnnualDebtService = (
  balance: Decimal.Value,
  annualRate: Decimal.Value,
  amortizationMonths?: number | null,
  ioPeriodMonths?: number | null
): Decimal => {
  const principal = dec(balance);
  const rate = toDecimalRate(annualRate);
  if (principal.lte(0)) return new Decimal(0);
  const n = amortizationMonths ?? 0;
  if (n > 0 && (ioPeriodMonths ?? 0) === 0) {
    const r = rate.div(12);
    if (r.isZero()) return principal.div(n).times(12).toDecimalPlaces(2);
    const monthly = principal.times(r).div(new Decimal(1).minus(r.plus(1).pow(-n)));
    return monthly.times(12).toDecimalPlaces(2);
  }
  return principal.times(rate).toDecimalPlaces(2);
};

/** NOI = max(0, GPR - OpEx). */
export const computeNoi = (grossPotentialRent: Decimal.Value, operatingExpenses: Decimal.Value): Decimal =>
  Decimal.max(0, dec(grossPotentialRent).minus(dec(operatingExpenses))).toDecimalPlaces(2);

/** Cap rate = NOI / valuation, 0 when there is no valuation. */
export const computeCapRate = (annualNoi: Decimal.Value, currentValuation: Decimal.Value): Decimal => {
  const value = dec(currentValuation);
  return value.gt(0) ? clamp(dec(annualNoi).div(value), COLUMN_MAX.rate86) : new Decimal(0);
};

/** LTV, DSCR, debt yield and covenant checks for one property and its outstanding debt. */
export const computeDebtMetrics = (
  property: Pick<RealEstatePropertyAttributes, 'id' | 'name' | 'currentValuation' | 'annualNoi'>,
  debts: Array<Pick<PropertyDebt, 'id' | 'lender' | 'status' | 'currentBalance' | 'annualDebtService' | 'minDscrCovenant' | 'maxLtvCovenant'>>
): PropertyDebtMetrics & { ltvDecimal: Decimal | null; dscrDecimal: Decimal | null; debtYieldDecimal: Decimal | null } => {
  const outstanding = debts.filter((d) => (OUTSTANDING_DEBT_STATUSES as readonly string[]).includes(d.status));
  const totalDebt = outstanding.reduce((sum, d) => sum.plus(dec(d.currentBalance)), new Decimal(0));
  const totalDebtService = outstanding.reduce((sum, d) => sum.plus(dec(d.annualDebtService)), new Decimal(0));
  const noi = dec(property.annualNoi);
  const value = dec(property.currentValuation);

  const ltv = ratioOrNull(totalDebt, value);
  const dscr = ratioOrNull(noi, totalDebtService);
  const debtYield = ratioOrNull(noi, totalDebt);

  const covenantBreaches: CovenantBreach[] = [];
  for (const debt of outstanding) {
    if (debt.minDscrCovenant !== null && debt.minDscrCovenant !== undefined && dscr !== null) {
      const min = dec(debt.minDscrCovenant);
      if (dscr.lt(min)) {
        covenantBreaches.push({
          debtId: debt.id,
          propertyId: property.id,
          propertyName: property.name,
          lender: debt.lender,
          covenant: 'min_dscr',
          threshold: min.toFixed(4),
          actual: dscr.toFixed(4),
        });
      }
    }
    if (debt.maxLtvCovenant !== null && debt.maxLtvCovenant !== undefined && ltv !== null) {
      const max = toDecimalRate(debt.maxLtvCovenant);
      if (ltv.gt(max)) {
        covenantBreaches.push({
          debtId: debt.id,
          propertyId: property.id,
          propertyName: property.name,
          lender: debt.lender,
          covenant: 'max_ltv',
          threshold: max.toFixed(4),
          actual: ltv.toFixed(4),
        });
      }
    }
  }

  return {
    totalDebt: totalDebt.toFixed(2),
    totalAnnualDebtService: totalDebtService.toFixed(2),
    ltv: ltv ? clamp(ltv, COLUMN_MAX.rate86).toFixed(6) : null,
    dscr: dscr ? clamp(dscr, COLUMN_MAX.dscr104).toFixed(4) : null,
    debtYield: debtYield ? clamp(debtYield, COLUMN_MAX.rate86).toFixed(6) : null,
    covenantBreaches,
    ltvDecimal: ltv,
    dscrDecimal: dscr,
    debtYieldDecimal: debtYield,
  };
};

/** LP distribution level a hurdle requires: invested * max((1 + irr)^years, emHurdle). */
const hurdleAmount = (tier: NormalizedTier, invested: Decimal, years: Decimal | null): Decimal | null => {
  const targets: Decimal[] = [];
  if (tier.hurdleIrr) {
    if (!years) throw new AppError('holdingPeriodYears is required when a tier uses an IRR hurdle', 400);
    targets.push(invested.times(tier.hurdleIrr.plus(1).pow(years)));
  }
  if (tier.emHurdle) targets.push(invested.times(tier.emHurdle));
  return targets.length ? Decimal.max(...targets) : null;
};

// ---- Service -------------------------------------------------------------

class RealEstateService {
  private generalLedgerService = new GeneralLedgerService();

  // ---------- Properties ----------

  async listProperties(fundId?: number | string | null, options: { fundIds?: number[] | null } = {}) {
    const where: any = {};
    if (!isBlank(fundId)) where.fundId = toPositiveInt(fundId, 'fundId');
    if (options.fundIds) {
      where.fundId = where.fundId !== undefined
        ? (options.fundIds.includes(where.fundId) ? where.fundId : -1)
        : { [Op.in]: options.fundIds };
    }
    return RealEstateProperty.findAll({
      where,
      include: [
        { model: Fund, as: 'fund', attributes: ['id', 'name', 'code', 'fundFamilyId', 'assetClass'] },
        { model: PropertyDebt, as: 'debts' },
      ],
      order: [['name', 'ASC'], ['id', 'ASC']],
    });
  }

  async getPropertyById(id: number | string, transaction?: Transaction) {
    const propertyId = toPositiveInt(id, 'propertyId');
    const property = await RealEstateProperty.findByPk(propertyId, {
      include: [
        { model: Fund, as: 'fund', attributes: ['id', 'name', 'code', 'fundFamilyId', 'assetClass'] },
        { model: Investment, as: 'investment', attributes: ['id', 'name', 'code'] },
        { model: PropertyDebt, as: 'debts' },
      ],
      transaction,
    });
    if (!property) throw new AppError('Property not found', 404);
    return property;
  }

  async createProperty(data: Record<string, any>) {
    const body = toObject(data, 'body');
    const fundId = toPositiveInt(body.fundId, 'fundId');
    const fund = await Fund.findByPk(fundId, { attributes: ['id'] });
    if (!fund) throw new AppError('Fund not found', 404);

    const attrs = await this.normalizePropertyInput(body, fundId);
    if (attrs.name === undefined) throw new AppError('name is required', 400);
    if (attrs.code === undefined) throw new AppError('code is required', 400);
    if (attrs.propertyType === undefined) throw new AppError('propertyType is required', 400);
    if (attrs.purchasePrice === undefined) throw new AppError('purchasePrice is required', 400);
    if (attrs.currentValuation === undefined) attrs.currentValuation = attrs.purchasePrice;

    this.applyDerivedIncome(attrs, body, null);

    return sequelize.transaction(async (transaction) => {
      const created = await RealEstateProperty.create({ ...(attrs as any), fundId }, { transaction });
      await this.recalculatePropertyMetrics(created.id, transaction);
      return this.getPropertyById(created.id, transaction);
    });
  }

  async updateProperty(id: number | string, data: Record<string, any>) {
    const body = toObject(data, 'body');
    const propertyId = toPositiveInt(id, 'propertyId');
    return sequelize.transaction(async (transaction) => {
      const property = await RealEstateProperty.findByPk(propertyId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!property) throw new AppError('Property not found', 404);
      if (has(body, 'fundId') && Number(body.fundId) !== property.fundId) {
        throw new AppError('fundId cannot be changed on an existing property', 400);
      }

      const attrs = await this.normalizePropertyInput(body, property.fundId);
      this.applyDerivedIncome(attrs, body, property);
      property.set(attrs as any);
      await property.save({ transaction });
      await this.recalculatePropertyMetrics(property.id, transaction);
      return this.getPropertyById(property.id, transaction);
    });
  }

  async deleteProperty(id: number | string) {
    const propertyId = toPositiveInt(id, 'propertyId');
    return sequelize.transaction(async (transaction) => {
      const property = await RealEstateProperty.findByPk(propertyId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!property) throw new AppError('Property not found', 404);
      const outstanding = await PropertyDebt.count({
        where: { propertyId, status: { [Op.in]: [...OUTSTANDING_DEBT_STATUSES, 'defaulted'] } },
        transaction,
      });
      if (outstanding > 0) {
        throw new AppError('Cannot delete a property with outstanding debt; pay off or remove its loans first', 400);
      }
      await PropertyDebt.destroy({ where: { propertyId }, transaction });
      await property.destroy({ transaction });
      return { id: propertyId, deleted: true };
    });
  }

  /**
   * Recomputes LTV, DSCR and debt yield from the property's active/drawn debt, saves them,
   * and returns the metrics with any covenant breaches.
   */
  async recalculatePropertyMetrics(propertyId: number | string, transaction?: Transaction) {
    const pid = toPositiveInt(propertyId, 'propertyId');
    const property = await RealEstateProperty.findByPk(pid, {
      transaction,
      ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}),
    });
    if (!property) throw new AppError('Property not found', 404);
    const debts = await PropertyDebt.findAll({ where: { propertyId: pid }, transaction });
    const metrics = computeDebtMetrics(property, debts);

    property.set({
      ltv: metrics.ltv,
      dscr: metrics.dscr,
      debtYield: metrics.debtYield,
      capRate: computeCapRate(property.annualNoi, property.currentValuation).toFixed(6),
    });
    await property.save({ transaction });

    return {
      propertyId: pid,
      totalDebt: metrics.totalDebt,
      totalAnnualDebtService: metrics.totalAnnualDebtService,
      annualNoi: dec(property.annualNoi).toFixed(2),
      currentValuation: dec(property.currentValuation).toFixed(2),
      ltv: metrics.ltv,
      dscr: metrics.dscr,
      debtYield: metrics.debtYield,
      covenantBreaches: metrics.covenantBreaches,
      property,
    };
  }

  // ---------- Debt ----------

  async listDebtByProperty(propertyId: number | string) {
    const pid = toPositiveInt(propertyId, 'propertyId');
    const property = await RealEstateProperty.findByPk(pid, { attributes: ['id'] });
    if (!property) throw new AppError('Property not found', 404);
    return PropertyDebt.findAll({ where: { propertyId: pid }, order: [['originationDate', 'ASC'], ['id', 'ASC']] });
  }

  async createPropertyDebt(propertyId: number | string, data: Record<string, any>) {
    const body = toObject(data, 'body');
    const pid = toPositiveInt(propertyId, 'propertyId');

    const lender = toText(body.lender, 'lender', true) as string;
    const loanType = toEnum(body.loanType, 'loanType', LOAN_TYPES);
    const rateType = isBlank(body.rateType) ? 'fixed' : toEnum(body.rateType, 'rateType', RATE_TYPES);
    const interestRate = toRate(body.interestRate, 'interestRate');
    const spread = isBlank(body.spread) ? null : toRate(body.spread, 'spread');
    const originationDate = toDate(body.originationDate, 'originationDate');
    const maturityDate = toDate(body.maturityDate, 'maturityDate');
    if (maturityDate.getTime() <= originationDate.getTime()) {
      throw new AppError('maturityDate must be after originationDate', 400);
    }
    const originalPrincipal = toMoney(body.originalPrincipal, 'originalPrincipal');
    const currentBalance = isBlank(body.currentBalance) ? originalPrincipal : toMoney(body.currentBalance, 'currentBalance');
    const committedAmount = isBlank(body.committedAmount)
      ? Decimal.max(originalPrincipal, currentBalance)
      : toMoney(body.committedAmount, 'committedAmount');
    if (currentBalance.gt(committedAmount)) {
      throw new AppError('currentBalance cannot exceed committedAmount', 400);
    }
    const amortizationMonths = isBlank(body.amortizationMonths) ? null : toNonNegativeInt(body.amortizationMonths, 'amortizationMonths');
    const ioPeriodMonths = isBlank(body.ioPeriodMonths) ? 0 : toNonNegativeInt(body.ioPeriodMonths, 'ioPeriodMonths');
    const minDscrCovenant = isBlank(body.minDscrCovenant) ? null : toDecimal(body.minDscrCovenant, 'minDscrCovenant');
    if (minDscrCovenant && minDscrCovenant.gt('9999.9999')) throw new AppError('minDscrCovenant is too large', 400);
    const maxLtvCovenant = isBlank(body.maxLtvCovenant) ? null : toRate(body.maxLtvCovenant, 'maxLtvCovenant', { positive: true });
    const status = isBlank(body.status) ? 'active' : toEnum(body.status, 'status', DEBT_STATUSES);
    const metadata = toObject(body.metadata, 'metadata');

    const explicitService = !isBlank(body.annualDebtService);
    const annualDebtService = explicitService
      ? toMoney(body.annualDebtService, 'annualDebtService')
      : computeAnnualDebtService(currentBalance, interestRate, amortizationMonths, ioPeriodMonths);

    return sequelize.transaction(async (transaction) => {
      const property = await RealEstateProperty.findByPk(pid, { transaction, lock: transaction.LOCK.UPDATE });
      if (!property) throw new AppError('Property not found', 404);

      const debt = await PropertyDebt.create(
        {
          propertyId: pid,
          fundId: property.fundId,
          lender,
          loanNumber: toText(body.loanNumber, 'loanNumber'),
          loanType,
          rateType,
          interestRate: interestRate.toFixed(6),
          spread: spread ? spread.toFixed(6) : null,
          originationDate,
          maturityDate,
          originalPrincipal: originalPrincipal.toFixed(2),
          currentBalance: currentBalance.toFixed(2),
          committedAmount: committedAmount.toFixed(2),
          amortizationMonths,
          ioPeriodMonths,
          annualDebtService: annualDebtService.toFixed(2),
          minDscrCovenant: minDscrCovenant ? minDscrCovenant.toFixed(4) : null,
          maxLtvCovenant: maxLtvCovenant ? maxLtvCovenant.toFixed(6) : null,
          status,
          drawSchedule: [],
          metadata: { ...metadata, debtServiceMethod: this.debtServiceMethod(explicitService, amortizationMonths, ioPeriodMonths) },
        },
        { transaction }
      );

      const metrics = await this.recalculatePropertyMetrics(pid, transaction);
      return { debt, property: metrics.property, metrics: this.stripProperty(metrics), covenantBreaches: metrics.covenantBreaches };
    });
  }

  /**
   * Funds a draw on a loan (typically construction): checks the commitment, raises the balance,
   * logs the draw, adds construction draws to the property's capex spent, and re-tests covenants.
   */
  async drawConstructionDebt(debtId: number | string, input: DrawInput, options: { userId?: number } = {}) {
    const id = toPositiveInt(debtId, 'debtId');
    const body = toObject(input, 'body');
    const drawAmount = toMoney(body.drawAmount, 'drawAmount');
    if (drawAmount.lte(0)) throw new AppError('drawAmount must be greater than 0', 400);
    const drawDate = isBlank(body.drawDate) ? new Date() : toDate(body.drawDate, 'drawDate');
    const description = toText(body.description, 'description');
    const capexCategory = toText(body.capexCategory, 'capexCategory');

    return sequelize.transaction(async (transaction) => {
      const debt = await PropertyDebt.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!debt) throw new AppError('Debt not found', 404);
      if (!(OUTSTANDING_DEBT_STATUSES as readonly string[]).includes(debt.status)) {
        throw new AppError(`Cannot draw on a loan with status '${debt.status}'`, 400);
      }

      const committed = dec(debt.committedAmount);
      const newBalance = dec(debt.currentBalance).plus(drawAmount);
      if (newBalance.gt(committed)) {
        const available = Decimal.max(0, committed.minus(dec(debt.currentBalance)));
        throw new AppError(
          `Draw of ${drawAmount.toFixed(2)} exceeds the remaining commitment of ${available.toFixed(2)}`,
          400
        );
      }

      const entry: DrawScheduleEntry = {
        date: drawDate.toISOString(),
        amount: drawAmount.toFixed(2),
        description,
        capexCategory,
        balanceAfter: newBalance.toFixed(2),
      };
      const explicitService = debt.metadata?.debtServiceMethod === 'explicit';
      debt.set({
        currentBalance: newBalance.toFixed(2),
        drawSchedule: [...(Array.isArray(debt.drawSchedule) ? debt.drawSchedule : []), entry],
        status: newBalance.eq(committed) ? 'drawn' : debt.status,
        ...(explicitService
          ? {}
          : {
              annualDebtService: computeAnnualDebtService(
                newBalance, debt.interestRate, debt.amortizationMonths, debt.ioPeriodMonths
              ).toFixed(2),
            }),
      });
      debt.changed('drawSchedule', true);
      await debt.save({ transaction });

      if (debt.loanType === 'construction') {
        const property = await RealEstateProperty.findByPk(debt.propertyId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!property) throw new AppError('Property not found', 404);
        property.set({ capexSpent: dec(property.capexSpent).plus(drawAmount).toFixed(2) });
        await property.save({ transaction });
      }

      const journalEntry = await this.generalLedgerService.safePostOperationalEvent({
        eventType: 'property_debt_draw',
        fundId: debt.fundId,
        amount: drawAmount.toFixed(2),
        entryDate: drawDate,
        reference: `PROPDEBT-${debt.id}`,
        description: `Property debt draw on loan ${debt.id} (${debt.lender ?? 'lender'})`,
        sourceId: debt.id,
        userId: options.userId,
        metadata: { propertyId: debt.propertyId, debtId: debt.id, loanType: debt.loanType, capexCategory },
      }, transaction);

      const metrics = await this.recalculatePropertyMetrics(debt.propertyId, transaction);
      return {
        debt,
        property: metrics.property,
        metrics: this.stripProperty(metrics),
        covenantBreaches: metrics.covenantBreaches,
        journalEntryId: journalEntry?.id ?? null,
      };
    });
  }

  // ---------- Distributions ----------

  /**
   * Records a completed real estate distribution (operating income, refinancing proceeds,
   * return of capital or disposition gain), allocates it pro rata by commitment across the fund's
   * active commitments, and posts the Dr Distributions / Cr Cash GL entry in the same transaction.
   */
  async createRealEstateDistribution(fundId: number | string, input: RealEstateDistributionInput) {
    const fid = toPositiveInt(fundId, 'fundId');
    const body = toObject(input, 'body');
    const distributionCategory = toEnum(body.distributionCategory, 'distributionCategory', REAL_ESTATE_DISTRIBUTION_CATEGORIES);
    const eventNumber = toText(body.eventNumber, 'eventNumber', true) as string;
    const eventDate = toDate(body.eventDate, 'eventDate');
    const totalAmount = toMoney(body.totalDistributionAmount, 'totalDistributionAmount');
    if (totalAmount.lte(0)) throw new AppError('totalDistributionAmount must be greater than 0', 400);
    const propertyId = isBlank(body.propertyId) ? null : toPositiveInt(body.propertyId, 'propertyId');
    const notes = toText(body.notes, 'notes');
    const createdBy = isBlank(body.createdBy) ? undefined : toPositiveInt(body.createdBy, 'createdBy');
    const description = toText(body.description, 'description')
      ?? `Real estate distribution (${distributionCategory.replace(/_/g, ' ')})`;
    const bucket = DISTRIBUTION_BUCKETS[distributionCategory];

    return sequelize.transaction(async (transaction) => {
      const fund = await Fund.findByPk(fid, { attributes: ['id', 'currency'], transaction });
      if (!fund) throw new AppError('Fund not found', 404);

      if (propertyId !== null) {
        const property = await RealEstateProperty.findByPk(propertyId, { attributes: ['id', 'fundId'], transaction });
        if (!property || property.fundId !== fid) throw new AppError('Property not found in this fund', 404);
      }

      const duplicate = await CapitalActivity.findOne({ where: { fundId: fid, eventNumber }, attributes: ['id'], transaction });
      if (duplicate) throw new AppError(`Event number '${eventNumber}' already exists for this fund`, 409);

      const commitments = await Commitment.findAll({
        where: { fundId: fid, status: 'active' },
        order: [['id', 'ASC']],
        transaction,
      });
      const totalCommitted = commitments.reduce((sum, c) => sum.plus(dec(c.commitmentAmount)), new Decimal(0));
      if (commitments.length === 0 || totalCommitted.lte(0)) {
        throw new AppError('Fund has no active commitments to allocate the distribution to', 400);
      }

      const capitalActivity = await CapitalActivity.create({
        fundId: fid,
        eventType: 'distribution',
        eventNumber,
        eventDate,
        description: description.slice(0, 255),
        status: 'completed',
        totalAmount: totalAmount.toFixed(2),
        baseAmount: totalAmount.toFixed(2),
        currency: fund.currency || 'USD',
        purpose: distributionCategory,
        calculations: { distributionCategory, propertyId },
        completedAt: new Date(),
        notes: notes ?? undefined,
        metadata: { distributionCategory, source: 'real_estate', createdBy: createdBy ?? null },
      } as any, { transaction });

      // Pro rata by commitment, floored to cents; the rounding remainder goes to the largest commitment.
      const shares = commitments.map((c) => {
        const pct = dec(c.commitmentAmount).div(totalCommitted);
        return { commitment: c, pct, amount: totalAmount.times(pct).toDecimalPlaces(2, Decimal.ROUND_DOWN) };
      });
      const allocated = shares.reduce((sum, s) => sum.plus(s.amount), new Decimal(0));
      const remainder = totalAmount.minus(allocated);
      if (remainder.gt(0)) {
        const largest = shares.reduce((a, b) => (dec(b.commitment.commitmentAmount).gt(dec(a.commitment.commitmentAmount)) ? b : a));
        largest.amount = largest.amount.plus(remainder);
      }

      const allocations: DistributionAllocation[] = [];
      for (const { commitment, pct, amount } of shares) {
        const isRoc = bucket === 'returnOfCapital';
        const allocation = await DistributionAllocation.create({
          capitalActivityId: capitalActivity.id,
          commitmentId: commitment.id,
          fundId: fid,
          investorEntityId: commitment.investorEntityId,
          investorClassId: commitment.investorClassId,
          totalDistribution: amount.toFixed(2),
          returnOfCapital: isRoc ? amount.toFixed(2) : '0.00',
          gain: isRoc ? '0.00' : amount.toFixed(2),
          carriedInterest: '0.00',
          managementFees: '0.00',
          otherFees: '0.00',
          expenses: '0.00',
          netDistribution: amount.toFixed(2),
          percentageOfTotal: pct.toDecimalPlaces(6).toFixed(6),
          distributionDate: eventDate,
          paymentDate: eventDate,
          status: 'paid',
          waterfallCalculations: {
            distributionCategory,
            bucket,
            returnOfCapital: isRoc ? amount.toFixed(2) : '0',
            preferredReturn: bucket === 'preferredReturn' ? amount.toFixed(2) : '0',
            capitalGains: bucket === 'capitalGains' ? amount.toFixed(2) : '0',
            other: '0',
          },
          metadata: { distributionCategory, propertyId },
        }, { transaction });
        allocations.push(allocation);
      }

      const journalEntry = await this.generalLedgerService.safePostOperationalEvent({
        eventType: 're_distribution',
        fundId: fid,
        amount: totalAmount.toFixed(2),
        entryDate: eventDate,
        reference: eventNumber,
        description: `${description} (${eventNumber})`,
        sourceId: capitalActivity.id,
        userId: createdBy,
        metadata: { capitalActivityId: capitalActivity.id, distributionCategory, propertyId },
      }, transaction);

      return {
        capitalActivity,
        allocations,
        distributionCategory,
        journalEntryId: journalEntry?.id ?? null,
      };
    });
  }

  // ---------- Fund rollup ----------

  /** Ownership-weighted rollup of every non-exited property in the fund. */
  async getFundRealEstateSummary(fundId: number | string) {
    const fid = toPositiveInt(fundId, 'fundId');
    const fund = await Fund.findByPk(fid, { attributes: ['id', 'name', 'code', 'assetClass', 'currency'] });
    if (!fund) throw new AppError('Fund not found', 404);

    const properties = await RealEstateProperty.findAll({
      where: { fundId: fid, status: { [Op.ne]: 'exited' } },
      include: [{ model: PropertyDebt, as: 'debts' }],
      order: [['name', 'ASC'], ['id', 'ASC']],
    });

    let gav = new Decimal(0);
    let debt = new Decimal(0);
    let debtService = new Decimal(0);
    let noi = new Decimal(0);
    let occupancyWeighted = new Decimal(0);
    let occupancyWeight = new Decimal(0);
    const covenantBreaches: CovenantBreach[] = [];

    const rows = properties.map((property) => {
      const debts: PropertyDebt[] = (property as any).debts || [];
      const metrics = computeDebtMetrics(property, debts);
      const own = toDecimalRate(property.ownershipPercentage ?? 1);
      const value = dec(property.currentValuation).times(own);
      const share = {
        gav: value,
        debt: dec(metrics.totalDebt).times(own),
        debtService: dec(metrics.totalAnnualDebtService).times(own),
        noi: dec(property.annualNoi).times(own),
      };
      gav = gav.plus(share.gav);
      debt = debt.plus(share.debt);
      debtService = debtService.plus(share.debtService);
      noi = noi.plus(share.noi);
      if (property.occupancyRate !== null && property.occupancyRate !== undefined && value.gt(0)) {
        occupancyWeighted = occupancyWeighted.plus(toDecimalRate(property.occupancyRate).times(value));
        occupancyWeight = occupancyWeight.plus(value);
      }
      covenantBreaches.push(...metrics.covenantBreaches);

      return {
        id: property.id,
        name: property.name,
        code: property.code,
        propertyType: property.propertyType,
        status: property.status,
        ownershipPercentage: own.toFixed(4),
        currentValuation: dec(property.currentValuation).toFixed(2),
        annualNoi: dec(property.annualNoi).toFixed(2),
        totalDebt: metrics.totalDebt,
        annualDebtService: metrics.totalAnnualDebtService,
        capRate: computeCapRate(property.annualNoi, property.currentValuation).toFixed(4),
        ltv: metrics.ltvDecimal ? metrics.ltvDecimal.toFixed(4) : null,
        dscr: metrics.dscrDecimal ? metrics.dscrDecimal.toFixed(4) : null,
        debtYield: metrics.debtYieldDecimal ? metrics.debtYieldDecimal.toFixed(4) : null,
        occupancyRate: property.occupancyRate ?? null,
        ownedGrossAssetValue: share.gav.toFixed(2),
        ownedDebt: share.debt.toFixed(2),
        ownedNetEquity: share.gav.minus(share.debt).toFixed(2),
        ownedAnnualNoi: share.noi.toFixed(2),
        covenantBreaches: metrics.covenantBreaches,
      };
    });

    const weightedCapRate = ratioOrNull(noi, gav);
    const portfolioLtv = ratioOrNull(debt, gav);
    const portfolioDscr = ratioOrNull(noi, debtService);
    const weightedOccupancy = ratioOrNull(occupancyWeighted, occupancyWeight);

    return {
      fundId: fid,
      fundName: fund.name,
      currency: fund.currency,
      propertyCount: properties.length,
      totalGrossAssetValue: gav.toFixed(2),
      totalDebt: debt.toFixed(2),
      netEquityValue: gav.minus(debt).toFixed(2),
      totalAnnualNoi: noi.toFixed(2),
      totalAnnualDebtService: debtService.toFixed(2),
      weightedCapRate: weightedCapRate ? weightedCapRate.toFixed(4) : '0.0000',
      portfolioLtv: portfolioLtv ? portfolioLtv.toFixed(4) : '0.0000',
      portfolioDscr: portfolioDscr ? portfolioDscr.toFixed(4) : null,
      weightedOccupancy: weightedOccupancy ? weightedOccupancy.toFixed(4) : null,
      covenantBreaches,
      properties: rows,
    };
  }

  // ---------- Fees ----------

  /**
   * Real estate fees:
   *   acquisition       rate * purchase price (basis 'purchase_price') or price + capex budget ('gross_cost')
   *   asset_management  rate * GAV ('gav', default) or equity ('equity') * periodMonths / 12
   *   development       rate * capex budget ('capex_budget', default) or capex spent ('capex_spent')
   *   disposition       rate * current valuation, or basisAmount as the sale price
   * When the basis comes from property data the fund's share is equityPercentage, else the
   * property's ownershipPercentage; with an explicit basisAmount the share is equityPercentage or 100%.
   * A fundId without a propertyId sums the basis across the fund's non-exited properties.
   */
  async calculateRealEstateFee(input: RealEstateFeeInput) {
    const body = toObject(input, 'body');
    const feeType = toEnum(body.feeType, 'feeType', REAL_ESTATE_FEE_TYPES);
    const fundId = isBlank(body.fundId) ? null : toPositiveInt(body.fundId, 'fundId');
    const propertyId = isBlank(body.propertyId) ? null : toPositiveInt(body.propertyId, 'propertyId');
    const explicitBasis = isBlank(body.basisAmount) ? null : toMoney(body.basisAmount, 'basisAmount');
    const equityPercentage = isBlank(body.equityPercentage)
      ? null
      : toRate(body.equityPercentage, 'equityPercentage', { positive: true });
    const periodMonths = feeType === 'asset_management'
      ? (isBlank(body.periodMonths) ? 12 : toPositiveInt(body.periodMonths, 'periodMonths'))
      : null;

    const basisKinds: Record<RealEstateFeeType, string[]> = {
      acquisition: ['purchase_price', 'gross_cost'],
      asset_management: ['gav', 'equity'],
      development: ['capex_budget', 'capex_spent'],
      disposition: ['current_valuation'],
    };
    const basisKind = isBlank(body.basis) ? basisKinds[feeType][0] : toEnum(body.basis, 'basis', basisKinds[feeType]);

    let property: RealEstateProperty | null = null;
    let fund: Fund | null = null;
    if (propertyId) {
      property = await RealEstateProperty.findByPk(propertyId, { include: [{ model: PropertyDebt, as: 'debts' }] });
      if (!property) throw new AppError('Property not found', 404);
      if (fundId && property.fundId !== fundId) throw new AppError('Property does not belong to this fund', 400);
    }
    const effectiveFundId = fundId ?? property?.fundId ?? null;
    if (effectiveFundId) {
      fund = await Fund.findByPk(effectiveFundId, { attributes: ['id', 'settings'] });
      if (!fund) throw new AppError('Fund not found', 404);
    }
    if (!property && !fund && !explicitBasis) {
      throw new AppError('Provide basisAmount, propertyId or fundId', 400);
    }

    // Rate: explicit, then property promote terms, then fund settings, then the market default.
    let rate: Decimal;
    let rateSource: string;
    const propertyRate = property?.promoteTerms?.fees?.[feeType];
    const fundRate = (fund?.settings as any)?.realEstateFees?.[feeType];
    if (!isBlank(body.rate)) {
      rate = toRate(body.rate, 'rate');
      rateSource = 'request';
    } else if (!isBlank(propertyRate)) {
      rate = toRate(propertyRate, `property promoteTerms.fees.${feeType}`);
      rateSource = 'property';
    } else if (!isBlank(fundRate)) {
      rate = toRate(fundRate, `fund settings.realEstateFees.${feeType}`);
      rateSource = 'fund';
    } else {
      rate = new Decimal(DEFAULT_FEE_RATES[feeType]);
      rateSource = 'default';
    }

    const propertyBasis = (p: RealEstateProperty): Decimal => {
      switch (basisKind) {
        case 'purchase_price': return dec(p.purchasePrice);
        case 'gross_cost': return dec(p.purchasePrice).plus(dec(p.capexBudget));
        case 'gav': return dec(p.currentValuation);
        case 'equity': {
          const debt = computeDebtMetrics(p, ((p as any).debts || []) as PropertyDebt[]).totalDebt;
          return Decimal.max(0, dec(p.currentValuation).minus(dec(debt)));
        }
        case 'capex_budget': return dec(p.capexBudget);
        case 'capex_spent': return dec(p.capexSpent);
        default: return dec(p.currentValuation);
      }
    };

    let grossBasis: Decimal;
    let share: Decimal;
    let ownedBasis: Decimal;
    let basisSource: string;
    if (explicitBasis) {
      grossBasis = explicitBasis;
      share = equityPercentage ?? new Decimal(1);
      ownedBasis = grossBasis.times(share);
      basisSource = 'request';
    } else if (property) {
      grossBasis = propertyBasis(property);
      share = equityPercentage ?? toDecimalRate(property.ownershipPercentage ?? 1);
      ownedBasis = grossBasis.times(share);
      basisSource = 'property';
    } else {
      const properties = await RealEstateProperty.findAll({
        where: { fundId: effectiveFundId!, status: { [Op.ne]: 'exited' } },
        include: [{ model: PropertyDebt, as: 'debts' }],
      });
      grossBasis = new Decimal(0);
      ownedBasis = new Decimal(0);
      for (const p of properties) {
        const b = propertyBasis(p);
        grossBasis = grossBasis.plus(b);
        ownedBasis = ownedBasis.plus(b.times(equityPercentage ?? toDecimalRate(p.ownershipPercentage ?? 1)));
      }
      share = grossBasis.gt(0) ? ownedBasis.div(grossBasis) : (equityPercentage ?? new Decimal(1));
      basisSource = 'fund_portfolio';
    }

    const periodFactor = periodMonths ? new Decimal(periodMonths).div(12) : new Decimal(1);
    const feeAmount = ownedBasis.times(rate).times(periodFactor);

    return {
      feeType,
      fundId: effectiveFundId,
      propertyId: property?.id ?? null,
      basis: basisKind,
      basisSource,
      grossBasisAmount: grossBasis.toFixed(2),
      equityPercentage: share.toFixed(4),
      basisAmount: ownedBasis.toFixed(2),
      rate: rate.toFixed(6),
      rateSource,
      periodMonths,
      feeAmount: feeAmount.toFixed(2),
      formula: periodMonths
        ? 'grossBasisAmount * equityPercentage * rate * periodMonths / 12'
        : 'grossBasisAmount * equityPercentage * rate',
    };
  }

  // ---------- Promote waterfall ----------

  /**
   * Real estate promote waterfall. Hurdles are measured on cumulative LP distributions:
   * a tier pays out at its LP/GP split until LP distributions reach
   * investedEquity * max((1 + hurdleIrr)^holdingPeriodYears, emHurdle). A catch-up tier pays the
   * GP catchUpPct until the GP holds targetGpShare of all profit distributed so far. The last
   * tier takes whatever is left, whatever its hurdle.
   *
   * Default tiers: 1 return of capital (100/0), 2 preferred return to hurdleIrr (100/0),
   * 3 GP catch-up at catchUpPct to gpPromoteAfterHurdle, 4 promote split lpSplit/gpSplit.
   */
  async calculatePromoteWaterfall(input: PromoteWaterfallInput) {
    const body = toObject(input, 'body');
    const totalProceeds = toMoney(body.totalProceeds, 'totalProceeds');
    const investedEquity = toMoney(body.investedEquity, 'investedEquity');
    if (investedEquity.lte(0)) throw new AppError('investedEquity must be greater than 0', 400);
    const years = isBlank(body.holdingPeriodYears) ? null : toDecimal(body.holdingPeriodYears, 'holdingPeriodYears');
    if (years && years.lte(0)) throw new AppError('holdingPeriodYears must be greater than 0', 400);

    let fund: Fund | null = null;
    if (!isBlank(body.fundId)) {
      fund = await Fund.findByPk(toPositiveInt(body.fundId, 'fundId'), {
        attributes: ['id', 'preferredReturnRate', 'carriedInterestRate'],
      });
      if (!fund) throw new AppError('Fund not found', 404);
    }

    const tiers = isBlank(body.tiers)
      ? this.defaultPromoteTiers(body, fund)
      : this.normalizeCustomTiers(body.tiers);

    let remaining = totalProceeds;
    let lpCum = new Decimal(0);
    let gpCum = new Decimal(0);
    let gpPromote = new Decimal(0);
    const results = tiers.map((tier, index) => {
      const isLast = index === tiers.length - 1;
      const target = hurdleAmount(tier, investedEquity, years);
      let amount = new Decimal(0);

      if (remaining.gt(0)) {
        if (tier.type === 'catch_up') {
          const c = tier.catchUpPct ?? new Decimal(1);
          const t = tier.targetGpShare ?? DEFAULT_GP_PROMOTE;
          if (isLast || c.gt(t)) {
            // GP + c*x = t * (LP + GP + x - invested)  =>  x = (t*(LP + GP - invested) - GP) / (c - t)
            const needed = isLast
              ? remaining
              : Decimal.max(0, t.times(lpCum.plus(gpCum).minus(investedEquity)).minus(gpCum).div(c.minus(t)));
            amount = Decimal.min(remaining, needed);
          } else if (c.gt(0)) {
            // The GP can never reach its target share at this rate: everything left is paid at the catch-up split.
            amount = remaining;
          }
        } else if (isLast || target === null) {
          amount = remaining;
        } else {
          const gap = Decimal.max(0, target.minus(lpCum));
          amount = tier.lpSplit.gt(0) ? Decimal.min(remaining, gap.div(tier.lpSplit)) : new Decimal(0);
        }
      }

      const lpAmount = amount.times(tier.lpSplit);
      const gpAmount = amount.minus(lpAmount);
      remaining = remaining.minus(amount);
      lpCum = lpCum.plus(lpAmount);
      gpCum = gpCum.plus(gpAmount);
      if (tier.type !== 'return_of_capital') gpPromote = gpPromote.plus(gpAmount);

      return {
        tier: index + 1,
        name: tier.name,
        type: tier.type,
        hurdleIrr: tier.hurdleIrr ? tier.hurdleIrr.toFixed(4) : null,
        emHurdle: tier.emHurdle ? tier.emHurdle.toFixed(4) : null,
        hurdleAmount: target && !isLast ? target.toFixed(2) : null,
        lpSplit: tier.lpSplit.toFixed(4),
        gpSplit: tier.gpSplit.toFixed(4),
        catchUpPct: tier.catchUpPct ? tier.catchUpPct.toFixed(4) : null,
        targetGpShare: tier.targetGpShare ? tier.targetGpShare.toFixed(4) : null,
        amount: amount.toFixed(2),
        lpAmount: lpAmount.toFixed(2),
        gpAmount: gpAmount.toFixed(2),
        lpCumulative: lpCum.toFixed(2),
        gpCumulative: gpCum.toFixed(2),
      };
    });

    const netProfit = totalProceeds.minus(investedEquity);
    const lpMultiple = lpCum.div(investedEquity);
    const lpIrr = years && lpCum.gt(0) ? lpMultiple.pow(new Decimal(1).div(years)).minus(1) : null;

    return {
      fundId: fund?.id ?? null,
      totalProceeds: totalProceeds.toFixed(2),
      investedEquity: investedEquity.toFixed(2),
      holdingPeriodYears: years ? years.toFixed(4) : null,
      netProfit: netProfit.toFixed(2),
      realizedMultiple: totalProceeds.div(investedEquity).toFixed(4),
      tiers: results,
      lpTotal: lpCum.toFixed(2),
      gpTotal: gpCum.toFixed(2),
      gpPromoteTotal: gpPromote.toFixed(2),
      lpMultiple: lpMultiple.toFixed(4),
      lpIrr: lpIrr ? lpIrr.toFixed(4) : null,
      gpShareOfProfit: netProfit.gt(0) ? gpCum.div(netProfit).toFixed(4) : '0.0000',
    };
  }

  // ---------- Internals ----------

  private defaultPromoteTiers(body: Record<string, any>, fund: Fund | null): NormalizedTier[] {
    const hurdleIrr = !isBlank(body.hurdleIrr)
      ? toRate(body.hurdleIrr, 'hurdleIrr')
      : fund && dec(fund.preferredReturnRate).gt(0) ? toDecimalRate(fund.preferredReturnRate) : DEFAULT_HURDLE_IRR;

    const lpGiven = !isBlank(body.lpSplitAfterHurdle) ? toRate(body.lpSplitAfterHurdle, 'lpSplitAfterHurdle') : null;
    const gpGiven = !isBlank(body.gpPromoteAfterHurdle) ? toRate(body.gpPromoteAfterHurdle, 'gpPromoteAfterHurdle') : null;
    let gpSplit: Decimal;
    if (gpGiven) gpSplit = gpGiven;
    else if (lpGiven) gpSplit = new Decimal(1).minus(lpGiven);
    else if (fund && dec(fund.carriedInterestRate).gt(0)) gpSplit = toDecimalRate(fund.carriedInterestRate);
    else gpSplit = DEFAULT_GP_PROMOTE;
    const lpSplit = lpGiven ?? new Decimal(1).minus(gpSplit);
    if (!lpSplit.plus(gpSplit).eq(1)) {
      throw new AppError('lpSplitAfterHurdle and gpPromoteAfterHurdle must add up to 100%', 400);
    }
    const catchUpPct = isBlank(body.catchUpPct) ? new Decimal(0) : toRate(body.catchUpPct, 'catchUpPct');

    return [
      { name: 'Return of Capital', type: 'return_of_capital', hurdleIrr: null, emHurdle: new Decimal(1), lpSplit: new Decimal(1), gpSplit: new Decimal(0), catchUpPct: null, targetGpShare: null },
      { name: 'Preferred Return', type: 'preferred_return', hurdleIrr, emHurdle: null, lpSplit: new Decimal(1), gpSplit: new Decimal(0), catchUpPct: null, targetGpShare: null },
      { name: 'GP Catch-Up', type: 'catch_up', hurdleIrr: null, emHurdle: null, lpSplit: new Decimal(1).minus(catchUpPct), gpSplit: catchUpPct, catchUpPct, targetGpShare: gpSplit },
      { name: 'Promote Split', type: 'promote', hurdleIrr: null, emHurdle: null, lpSplit, gpSplit, catchUpPct: null, targetGpShare: null },
    ];
  }

  private normalizeCustomTiers(raw: unknown): NormalizedTier[] {
    if (!Array.isArray(raw) || raw.length === 0) throw new AppError('tiers must be a non-empty array', 400);
    if (raw.length > 20) throw new AppError('tiers may have at most 20 entries', 400);
    const types: TierType[] = ['return_of_capital', 'preferred_return', 'catch_up', 'promote'];

    return raw.map((item: PromoteTierInput, i) => {
      const label = `tiers[${i}]`;
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new AppError(`${label} must be an object`, 400);
      const hurdleIrr = isBlank(item.hurdleIrr) ? null : toRate(item.hurdleIrr, `${label}.hurdleIrr`, { max: 10 });
      const emHurdle = isBlank(item.emHurdle) ? null : toDecimal(item.emHurdle, `${label}.emHurdle`);
      if (emHurdle && emHurdle.lte(0)) throw new AppError(`${label}.emHurdle must be greater than 0`, 400);
      const catchUpPct = isBlank(item.catchUpPct) ? null : toRate(item.catchUpPct, `${label}.catchUpPct`);
      const type: TierType = isBlank(item.type)
        ? (catchUpPct ? 'catch_up' : 'promote')
        : toEnum(item.type, `${label}.type`, types);

      let lpSplit: Decimal;
      let gpSplit: Decimal;
      if (type === 'catch_up') {
        const c = catchUpPct ?? new Decimal(1);
        gpSplit = c;
        lpSplit = new Decimal(1).minus(c);
      } else {
        const lp = isBlank(item.lpSplit) ? null : toRate(item.lpSplit, `${label}.lpSplit`);
        const gp = isBlank(item.gpSplit) ? null : toRate(item.gpSplit, `${label}.gpSplit`);
        if (!lp && !gp) {
          if (type === 'return_of_capital' || type === 'preferred_return') {
            lpSplit = new Decimal(1);
            gpSplit = new Decimal(0);
          } else {
            throw new AppError(`${label} needs lpSplit or gpSplit`, 400);
          }
        } else {
          lpSplit = lp ?? new Decimal(1).minus(gp!);
          gpSplit = gp ?? new Decimal(1).minus(lp!);
        }
        if (!lpSplit.plus(gpSplit).eq(1)) throw new AppError(`${label} lpSplit and gpSplit must add up to 100%`, 400);
      }

      const targetGpShare = isBlank(item.targetGpShare) ? null : toRate(item.targetGpShare, `${label}.targetGpShare`);
      return {
        name: toText(item.name, `${label}.name`) ?? `Tier ${i + 1}`,
        type,
        hurdleIrr,
        emHurdle: type === 'return_of_capital' && !hurdleIrr && !emHurdle ? new Decimal(1) : emHurdle,
        lpSplit,
        gpSplit,
        catchUpPct: type === 'catch_up' ? (catchUpPct ?? new Decimal(1)) : null,
        targetGpShare: type === 'catch_up' ? (targetGpShare ?? this.nextPromoteGpSplit(raw, i)) : null,
      };
    });
  }

  /** A catch-up without an explicit target catches the GP up to the next tier's GP split. */
  private nextPromoteGpSplit(raw: PromoteTierInput[], index: number): Decimal {
    for (let j = index + 1; j < raw.length; j++) {
      const next = raw[j];
      if (next && !isBlank(next.gpSplit)) return toRate(next.gpSplit, `tiers[${j}].gpSplit`);
      if (next && !isBlank(next.lpSplit)) return new Decimal(1).minus(toRate(next.lpSplit, `tiers[${j}].lpSplit`));
    }
    return DEFAULT_GP_PROMOTE;
  }

  private debtServiceMethod(explicit: boolean, amortizationMonths: number | null, ioPeriodMonths: number): string {
    if (explicit) return 'explicit';
    return amortizationMonths && amortizationMonths > 0 && ioPeriodMonths === 0 ? 'amortizing' : 'interest_only';
  }

  private stripProperty<T extends { property: unknown }>(metrics: T): Omit<T, 'property'> {
    const copy = { ...metrics };
    delete (copy as { property?: unknown }).property;
    return copy;
  }

  /** Validates and normalizes the property fields present in the request body. */
  private async normalizePropertyInput(
    body: Record<string, any>,
    fundId: number
  ): Promise<Partial<RealEstatePropertyAttributes>> {
    const attrs: Partial<RealEstatePropertyAttributes> = {};
    for (const key of PROPERTY_FIELDS) {
      if (!has(body, key)) continue;
      const value = body[key];
      switch (key) {
        case 'name':
        case 'code':
          attrs[key] = toText(value, key, true) as string;
          break;
        case 'spvEntityName':
        case 'address':
        case 'city':
        case 'state':
          attrs[key] = toText(value, key);
          break;
        case 'country':
          attrs.country = (toText(value, key) ?? 'US').toUpperCase();
          break;
        case 'propertyType':
          attrs.propertyType = toEnum(value, key, PROPERTY_TYPES);
          break;
        case 'status':
          attrs.status = toEnum(value, key, PROPERTY_STATUSES);
          break;
        case 'acquisitionDate':
          attrs.acquisitionDate = isBlank(value) ? null : toDate(value, key);
          break;
        case 'investmentId': {
          if (isBlank(value)) {
            attrs.investmentId = null;
            break;
          }
          const investmentId = toPositiveInt(value, key);
          const investment = await Investment.findByPk(investmentId, { attributes: ['id', 'fundId'] });
          if (!investment) throw new AppError('Investment not found', 404);
          if (investment.fundId !== fundId) throw new AppError('Investment does not belong to this fund', 400);
          attrs.investmentId = investmentId;
          break;
        }
        case 'unitCount':
          attrs.unitCount = isBlank(value) ? null : toNonNegativeInt(value, key);
          break;
        case 'squareFootage':
          attrs.squareFootage = isBlank(value) ? null : toMoney(value, key).toFixed(2);
          break;
        case 'occupancyRate':
          attrs.occupancyRate = isBlank(value) ? null : toRate(value, key).toFixed(4);
          break;
        case 'ownershipPercentage':
          attrs.ownershipPercentage = isBlank(value) ? '1.0000' : toRate(value, key, { positive: true }).toFixed(4);
          break;
        case 'purchasePrice':
        case 'currentValuation':
          attrs[key] = toMoney(value, key).toFixed(2);
          break;
        case 'capexBudget':
        case 'capexSpent':
        case 'grossPotentialRent':
        case 'operatingExpenses':
        case 'annualNoi':
          attrs[key] = isBlank(value) ? '0.00' : toMoney(value, key).toFixed(2);
          break;
        case 'jvStructure':
        case 'promoteTerms':
        case 'metadata':
          attrs[key] = toObject(value, key);
          break;
      }
    }
    return attrs;
  }

  /** NOI from GPR - OpEx when either is given, else an explicit annualNoi; cap rate always follows. */
  private applyDerivedIncome(
    attrs: Partial<RealEstatePropertyAttributes>,
    body: Record<string, any>,
    existing: RealEstateProperty | null
  ): void {
    const incomeGiven = has(body, 'grossPotentialRent') || has(body, 'operatingExpenses');
    if (incomeGiven) {
      const gpr = attrs.grossPotentialRent ?? existing?.grossPotentialRent ?? '0';
      const opex = attrs.operatingExpenses ?? existing?.operatingExpenses ?? '0';
      attrs.annualNoi = computeNoi(gpr, opex).toFixed(2);
    }
    const noi = attrs.annualNoi ?? existing?.annualNoi ?? '0';
    const value = attrs.currentValuation ?? existing?.currentValuation ?? '0';
    attrs.capRate = computeCapRate(noi, value).toFixed(6);
  }
}

export const realEstateService = new RealEstateService();
export { RealEstateService };
export default realEstateService;
