import { Transaction } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';
import Fund from '../models/Fund';
import PrivateCreditLoan, {
  DAY_COUNT_CONVENTIONS,
  FACILITY_TYPES,
  LOAN_STATUSES,
  PAYMENT_FREQUENCIES,
  PrivateCreditCovenants,
  RATE_TYPES,
  CreditRateType,
  DayCountConvention,
  PaymentFrequency,
} from '../models/PrivateCreditLoan';
import { GeneralLedgerService } from './GeneralLedgerService';
import { AppError } from '../middleware/errorHandler';

export interface InterestAccrualInput {
  fundedPrincipal: string | number | Decimal;
  pikAccrued?: string | number | Decimal;
  rateType: CreditRateType;
  baseRate: string | number | Decimal;
  spread: string | number | Decimal;
  pikRate?: string | number | Decimal;
  floorRate?: string | number | Decimal;
  dayCountConvention: DayCountConvention;
  startDate: string | Date;
  endDate: string | Date;
}

export interface InterestAccrualResult {
  effectiveBaseRate: string;
  allInCashRate: string;
  pikRate: string;
  totalAllInRate: string;
  days: number;
  dayCountFraction: string;
  accrualBase: string;
  cashInterest: string;
  pikInterest: string;
  totalInterest: string;
}

export interface AmortizationScheduleInput {
  principal: string | number | Decimal;
  annualRate: string | number | Decimal;
  termMonths: number;
  ioMonths?: number;
  paymentFrequency?: PaymentFrequency;
  startDate?: string | Date;
}

export interface AmortizationPeriodRow {
  period: number;
  paymentDate: string;
  beginningBalance: string;
  scheduledPrincipal: string;
  interest: string;
  totalPayment: string;
  endingBalance: string;
  isInterestOnly: boolean;
}

export interface CovenantBreach {
  covenant: string;
  limit: number;
  actual: number;
  message: string;
}

const dec = (val: unknown, fallback = '0'): Decimal => {
  if (val === undefined || val === null || val === '') return new Decimal(fallback);
  try {
    const d = new Decimal(val as any);
    if (!d.isFinite()) throw new Error('NaN');
    return d;
  } catch {
    throw new AppError(`Invalid numeric value "${val}"`, 400);
  }
};

function countDays30360(start: Date, end: Date): number {
  const y1 = start.getUTCFullYear();
  const m1 = start.getUTCMonth() + 1;
  const d1 = Math.min(start.getUTCDate(), 30);
  const y2 = end.getUTCFullYear();
  const m2 = end.getUTCMonth() + 1;
  const d2 = Math.min(end.getUTCDate(), 30);
  return (y2 - y1) * 360 + (m2 - m1) * 30 + (d2 - d1);
}

/**
 * Compute cash and PIK interest accrual for a private credit loan with rate floor and day-count convention.
 */
export function computeInterestAccrual(input: InterestAccrualInput): InterestAccrualResult {
  const start = new Date(input.startDate);
  const end = new Date(input.endDate);
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start) {
    throw new AppError('endDate must be after startDate', 400);
  }

  const principal = dec(input.fundedPrincipal);
  const pikAccrued = dec(input.pikAccrued);
  const accrualBase = principal.plus(pikAccrued);
  if (principal.lt(0) || pikAccrued.lt(0)) {
    throw new AppError('Principal and PIK accrued must be non-negative', 400);
  }

  const baseRate = dec(input.baseRate);
  const floorRate = dec(input.floorRate);
  const spread = dec(input.spread);
  const pikRate = dec(input.pikRate);

  const effectiveBase = input.rateType === 'floating' ? Decimal.max(baseRate, floorRate) : baseRate;
  const allInCashRate = effectiveBase.plus(spread);
  const totalAllInRate = allInCashRate.plus(pikRate);

  let days: number;
  let basisDenominator: number;
  if (input.dayCountConvention === '30/360') {
    days = Math.max(0, countDays30360(start, end));
    basisDenominator = 360;
  } else {
    days = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
    basisDenominator = input.dayCountConvention === 'ACT/365' ? 365 : 360;
  }

  const fraction = new Decimal(days).div(basisDenominator);
  const cashInterest = accrualBase.times(allInCashRate).times(fraction).toDecimalPlaces(2);
  const pikInterest = accrualBase.times(pikRate).times(fraction).toDecimalPlaces(2);
  const totalInterest = cashInterest.plus(pikInterest);

  return {
    effectiveBaseRate: effectiveBase.toFixed(4),
    allInCashRate: allInCashRate.toFixed(4),
    pikRate: pikRate.toFixed(4),
    totalAllInRate: totalAllInRate.toFixed(4),
    days,
    dayCountFraction: fraction.toFixed(8),
    accrualBase: accrualBase.toFixed(2),
    cashInterest: cashInterest.toFixed(2),
    pikInterest: pikInterest.toFixed(2),
    totalInterest: totalInterest.toFixed(2),
  };
}

/**
 * Generate a level-payment amortization schedule supporting an initial interest-only (IO) window.
 */
export function generateAmortizationSchedule(input: AmortizationScheduleInput): AmortizationPeriodRow[] {
  const principal = dec(input.principal);
  const annualRate = dec(input.annualRate);
  if (principal.lte(0)) throw new AppError('principal must be greater than zero', 400);
  if (annualRate.lt(0)) throw new AppError('annualRate cannot be negative', 400);

  const monthsPerPeriodMap: Record<PaymentFrequency, number> = {
    monthly: 1,
    quarterly: 3,
    semi_annual: 6,
    annual: 12,
  };
  const freq: PaymentFrequency = input.paymentFrequency || 'quarterly';
  const monthsPerPeriod = monthsPerPeriodMap[freq] || 3;
  const totalPeriods = Math.max(1, Math.round(input.termMonths / monthsPerPeriod));
  const ioPeriods = Math.max(0, Math.min(totalPeriods - 1, Math.floor((input.ioMonths || 0) / monthsPerPeriod)));
  const amortPeriods = totalPeriods - ioPeriods;

  const periodRate = annualRate.times(monthsPerPeriod).div(12);
  const startDate = input.startDate ? new Date(input.startDate) : new Date();

  let levelPayment: Decimal;
  if (periodRate.eq(0)) {
    levelPayment = principal.div(amortPeriods);
  } else {
    const factor = periodRate.plus(1).pow(amortPeriods);
    levelPayment = principal.times(periodRate).times(factor).div(factor.minus(1));
  }

  let balance = principal;
  const rows: AmortizationPeriodRow[] = [];

  for (let p = 1; p <= totalPeriods; p++) {
    const date = new Date(startDate);
    date.setUTCMonth(date.getUTCMonth() + p * monthsPerPeriod);

    const beginningBalance = balance;
    const interest = beginningBalance.times(periodRate).toDecimalPlaces(2);
    const isIo = p <= ioPeriods;

    let scheduledPrincipal: Decimal;
    if (isIo) {
      scheduledPrincipal = new Decimal(0);
    } else if (p === totalPeriods) {
      scheduledPrincipal = beginningBalance;
    } else {
      scheduledPrincipal = Decimal.min(beginningBalance, Decimal.max(0, levelPayment.minus(interest)).toDecimalPlaces(2));
    }

    const totalPayment = interest.plus(scheduledPrincipal);
    const endingBalance = Decimal.max(0, beginningBalance.minus(scheduledPrincipal)).toDecimalPlaces(2);
    balance = endingBalance;

    rows.push({
      period: p,
      paymentDate: date.toISOString().split('T')[0],
      beginningBalance: beginningBalance.toFixed(2),
      scheduledPrincipal: scheduledPrincipal.toFixed(2),
      interest: interest.toFixed(2),
      totalPayment: totalPayment.toFixed(2),
      endingBalance: endingBalance.toFixed(2),
      isInterestOnly: isIo,
    });
  }

  return rows;
}

/**
 * Check financial maintenance covenants on a private credit facility.
 */
export function evaluateCovenants(
  covenants?: PrivateCreditCovenants | null,
  ltvRatio?: string | number | null
): { compliant: boolean; breaches: CovenantBreach[] } {
  const breaches: CovenantBreach[] = [];
  if (covenants) {
    if (covenants.minDscr !== undefined && covenants.actualDscr !== undefined && covenants.actualDscr < covenants.minDscr) {
      breaches.push({
        covenant: 'minDscr',
        limit: covenants.minDscr,
        actual: covenants.actualDscr,
        message: `DSCR ${covenants.actualDscr.toFixed(2)}x below minimum ${covenants.minDscr.toFixed(2)}x`,
      });
    }
    if (
      covenants.maxLeverage !== undefined &&
      covenants.actualLeverage !== undefined &&
      covenants.actualLeverage > covenants.maxLeverage
    ) {
      breaches.push({
        covenant: 'maxLeverage',
        limit: covenants.maxLeverage,
        actual: covenants.actualLeverage,
        message: `Leverage ${covenants.actualLeverage.toFixed(2)}x exceeds max ${covenants.maxLeverage.toFixed(2)}x`,
      });
    }
    if (
      covenants.minInterestCoverage !== undefined &&
      covenants.actualInterestCoverage !== undefined &&
      covenants.actualInterestCoverage < covenants.minInterestCoverage
    ) {
      breaches.push({
        covenant: 'minInterestCoverage',
        limit: covenants.minInterestCoverage,
        actual: covenants.actualInterestCoverage,
        message: `Interest coverage ${covenants.actualInterestCoverage.toFixed(2)}x below minimum ${covenants.minInterestCoverage.toFixed(2)}x`,
      });
    }
    if (covenants.maxLtv !== undefined && ltvRatio !== undefined && ltvRatio !== null) {
      const actualLtv = Number(ltvRatio);
      if (Number.isFinite(actualLtv) && actualLtv > covenants.maxLtv) {
        breaches.push({
          covenant: 'maxLtv',
          limit: covenants.maxLtv,
          actual: actualLtv,
          message: `LTV ${(actualLtv * 100).toFixed(1)}% exceeds max ${(covenants.maxLtv * 100).toFixed(1)}%`,
        });
      }
    }
  }
  return { compliant: breaches.length === 0, breaches };
}

class PrivateCreditService {
  private glService = new GeneralLedgerService();

  private enrichLoan(loan: PrivateCreditLoan) {
    const plain = loan.toJSON() as any;
    const commitment = new Decimal(loan.commitmentAmount || 0);
    const funded = new Decimal(loan.fundedPrincipal || 0);
    const pik = new Decimal(loan.pikAccrued || 0);
    const base = new Decimal(loan.baseRate || 0);
    const floor = new Decimal(loan.floorRate || 0);
    const effectiveBase = loan.rateType === 'floating' ? Decimal.max(base, floor) : base;
    const allInRate = effectiveBase.plus(new Decimal(loan.spread || 0)).plus(new Decimal(loan.pikRate || 0));
    const covenantStatus = evaluateCovenants(loan.covenants, loan.ltvRatio);
    return {
      ...plain,
      unfundedCommitment: Decimal.max(0, commitment.minus(funded)).toFixed(2),
      totalCarryingPrincipal: funded.plus(pik).toFixed(2),
      allInRate: allInRate.toFixed(4),
      covenantStatus,
    };
  }

  async createLoan(payload: Record<string, any>) {
    const fundId = Number(payload.fundId);
    if (!Number.isInteger(fundId) || fundId <= 0) {
      throw new AppError('Valid fundId is required', 400);
    }
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    if (!payload.loanCode || !payload.borrowerName || !payload.originationDate || !payload.maturityDate) {
      throw new AppError('loanCode, borrowerName, originationDate, and maturityDate are required', 400);
    }

    const facilityType = payload.facilityType || 'senior_secured';
    if (!(FACILITY_TYPES as readonly string[]).includes(facilityType)) {
      throw new AppError(`Invalid facilityType "${facilityType}"`, 400);
    }
    const rateType = payload.rateType || 'floating';
    if (!(RATE_TYPES as readonly string[]).includes(rateType)) {
      throw new AppError(`Invalid rateType "${rateType}"`, 400);
    }
    const dayCountConvention = payload.dayCountConvention || 'ACT/360';
    if (!(DAY_COUNT_CONVENTIONS as readonly string[]).includes(dayCountConvention)) {
      throw new AppError(`Invalid dayCountConvention "${dayCountConvention}"`, 400);
    }
    const paymentFrequency = payload.paymentFrequency || 'quarterly';
    if (!(PAYMENT_FREQUENCIES as readonly string[]).includes(paymentFrequency)) {
      throw new AppError(`Invalid paymentFrequency "${paymentFrequency}"`, 400);
    }
    const status = payload.status || 'active';
    if (!(LOAN_STATUSES as readonly string[]).includes(status)) {
      throw new AppError(`Invalid status "${status}"`, 400);
    }

    const commitment = dec(payload.commitmentAmount);
    if (commitment.lte(0)) {
      throw new AppError('commitmentAmount must be greater than zero', 400);
    }
    const funded = dec(payload.fundedPrincipal ?? payload.commitmentAmount);
    if (funded.lt(0) || funded.gt(commitment)) {
      throw new AppError('fundedPrincipal must be between 0 and commitmentAmount', 400);
    }

    const existing = await PrivateCreditLoan.findOne({
      where: { fundId, loanCode: String(payload.loanCode).trim() },
    });
    if (existing) {
      throw new AppError(`Loan code "${payload.loanCode}" already exists for this fund`, 409);
    }

    const created = await PrivateCreditLoan.create({
      fundId,
      loanCode: String(payload.loanCode).trim(),
      borrowerName: String(payload.borrowerName).trim(),
      facilityType,
      currency: String(payload.currency || fund.currency || 'USD').trim().toUpperCase(),
      commitmentAmount: commitment.toFixed(2),
      fundedPrincipal: funded.toFixed(2),
      pikAccrued: dec(payload.pikAccrued).toFixed(2),
      rateType,
      baseRate: dec(payload.baseRate).toFixed(4),
      spread: dec(payload.spread).toFixed(4),
      pikRate: dec(payload.pikRate).toFixed(4),
      floorRate: dec(payload.floorRate).toFixed(4),
      dayCountConvention,
      originationDate: payload.originationDate,
      maturityDate: payload.maturityDate,
      paymentFrequency,
      ltvRatio: payload.ltvRatio !== undefined && payload.ltvRatio !== null && payload.ltvRatio !== ''
        ? dec(payload.ltvRatio).toFixed(4)
        : null,
      covenants: payload.covenants || null,
      status,
      lastAccrualDate: payload.lastAccrualDate || null,
      notes: payload.notes || null,
    });

    return this.enrichLoan(created);
  }

  async listLoans(filters?: { fundId?: number; status?: string }) {
    const where: Record<string, any> = {};
    if (filters?.fundId) where.fundId = filters.fundId;
    if (filters?.status) where.status = filters.status;
    const rows = await PrivateCreditLoan.findAll({
      where,
      include: [{ model: Fund, as: 'fund', attributes: ['id', 'name', 'code', 'currency'] }],
      order: [['id', 'ASC']],
    });
    return rows.map((r) => this.enrichLoan(r));
  }

  async getLoanById(id: number, transaction?: Transaction) {
    const loan = await PrivateCreditLoan.findByPk(id, {
      include: [{ model: Fund, as: 'fund', attributes: ['id', 'name', 'code', 'currency'] }],
      transaction,
    });
    if (!loan) {
      throw new AppError('Private credit loan not found', 404);
    }
    return this.enrichLoan(loan);
  }

  async updateLoan(id: number, updates: Record<string, any>) {
    const loan = await PrivateCreditLoan.findByPk(id);
    if (!loan) {
      throw new AppError('Private credit loan not found', 404);
    }

    const patch: Record<string, any> = {};
    if (updates.borrowerName !== undefined) patch.borrowerName = String(updates.borrowerName).trim();
    if (updates.status !== undefined) {
      if (!(LOAN_STATUSES as readonly string[]).includes(updates.status)) {
        throw new AppError(`Invalid status "${updates.status}"`, 400);
      }
      patch.status = updates.status;
    }
    if (updates.baseRate !== undefined) patch.baseRate = dec(updates.baseRate).toFixed(4);
    if (updates.spread !== undefined) patch.spread = dec(updates.spread).toFixed(4);
    if (updates.pikRate !== undefined) patch.pikRate = dec(updates.pikRate).toFixed(4);
    if (updates.floorRate !== undefined) patch.floorRate = dec(updates.floorRate).toFixed(4);
    if (updates.fundedPrincipal !== undefined) patch.fundedPrincipal = dec(updates.fundedPrincipal).toFixed(2);
    if (updates.ltvRatio !== undefined) {
      patch.ltvRatio = updates.ltvRatio === null || updates.ltvRatio === '' ? null : dec(updates.ltvRatio).toFixed(4);
    }
    if (updates.covenants !== undefined) patch.covenants = updates.covenants;
    if (updates.notes !== undefined) patch.notes = updates.notes;

    await loan.update(patch);
    return this.getLoanById(id);
  }

  async recordAccrual(
    id: number,
    input: { startDate?: string; endDate: string; userId?: number }
  ) {
    const result = await sequelize.transaction(async (transaction) => {
      const loan = await PrivateCreditLoan.findByPk(id, { transaction });
      if (!loan) {
        throw new AppError('Private credit loan not found', 404);
      }
      const startDate = input.startDate || loan.lastAccrualDate || loan.originationDate;
      const accrual = computeInterestAccrual({
        fundedPrincipal: loan.fundedPrincipal,
        pikAccrued: loan.pikAccrued,
        rateType: loan.rateType,
        baseRate: loan.baseRate,
        spread: loan.spread,
        pikRate: loan.pikRate,
        floorRate: loan.floorRate,
        dayCountConvention: loan.dayCountConvention,
        startDate,
        endDate: input.endDate,
      });

      const newPik = new Decimal(loan.pikAccrued || 0).plus(accrual.pikInterest);
      await loan.update(
        {
          pikAccrued: newPik.toFixed(2),
          lastAccrualDate: new Date(input.endDate).toISOString().split('T')[0],
        },
        { transaction }
      );

      let journalEntryId: number | null = null;
      if (new Decimal(accrual.totalInterest).gt(0)) {
        const entry = await this.glService.safePostOperationalEvent(
          {
            eventType: 'credit_interest_accrual',
            fundId: loan.fundId,
            amount: accrual.totalInterest,
            currency: loan.currency,
            entryDate: new Date(input.endDate),
            reference: `${loan.loanCode}-ACCR-${new Date(input.endDate).toISOString().split('T')[0]}`,
            description: `Interest accrual on ${loan.loanCode} (${loan.borrowerName})`,
            userId: input.userId,
            sourceId: String(loan.id),
            breakdown: accrual,
          },
          transaction
        );
        journalEntryId = entry?.id ?? null;
      }

      return { loan: this.enrichLoan(loan), accrual, journalEntryId };
    });

    return result;
  }

  async recordRepayment(
    id: number,
    input: { principalAmount?: string | number; interestAmount?: string | number; paymentDate: string; userId?: number }
  ) {
    const principalPaid = dec(input.principalAmount ?? 0);
    const interestPaid = dec(input.interestAmount ?? 0);
    if (principalPaid.lt(0) || interestPaid.lt(0) || principalPaid.plus(interestPaid).lte(0)) {
      throw new AppError('Repayment principalAmount or interestAmount must be positive', 400);
    }

    return sequelize.transaction(async (transaction) => {
      const loan = await PrivateCreditLoan.findByPk(id, { transaction });
      if (!loan) {
        throw new AppError('Private credit loan not found', 404);
      }
      const funded = new Decimal(loan.fundedPrincipal || 0);
      const pik = new Decimal(loan.pikAccrued || 0);
      if (principalPaid.gt(funded.plus(pik))) {
        throw new AppError('Repayment exceeds carrying loan balance', 400);
      }

      const pikPaid = Decimal.min(pik, principalPaid);
      const fundedPaid = principalPaid.minus(pikPaid);
      const nextPik = pik.minus(pikPaid).toDecimalPlaces(2);
      const nextFunded = funded.minus(fundedPaid).toDecimalPlaces(2);
      const nextStatus = nextFunded.eq(0) && nextPik.eq(0) ? 'repaid' : loan.status;

      await loan.update(
        {
          fundedPrincipal: nextFunded.toFixed(2),
          pikAccrued: nextPik.toFixed(2),
          status: nextStatus,
        },
        { transaction }
      );

      const totalCash = principalPaid.plus(interestPaid).toDecimalPlaces(2);
      const entry = await this.glService.safePostOperationalEvent(
        {
          eventType: 'credit_principal_payment',
          fundId: loan.fundId,
          amount: totalCash.toFixed(2),
          currency: loan.currency,
          entryDate: new Date(input.paymentDate),
          reference: `${loan.loanCode}-REPAY-${new Date(input.paymentDate).toISOString().split('T')[0]}`,
          description: `Loan repayment on ${loan.loanCode} (${loan.borrowerName})`,
          userId: input.userId,
          sourceId: String(loan.id),
          breakdown: {
            principalPaid: principalPaid.toFixed(2),
            interestPaid: interestPaid.toFixed(2),
          },
        },
        transaction
      );

      return {
        loan: this.enrichLoan(loan),
        repayment: {
          principalPaid: principalPaid.toFixed(2),
          interestPaid: interestPaid.toFixed(2),
          totalCash: totalCash.toFixed(2),
          paymentDate: input.paymentDate,
        },
        journalEntryId: entry?.id ?? null,
      };
    });
  }

  async getLoanSchedule(id: number, ioMonths = 0) {
    const loan = await PrivateCreditLoan.findByPk(id);
    if (!loan) {
      throw new AppError('Private credit loan not found', 404);
    }
    const orig = new Date(loan.originationDate);
    const mat = new Date(loan.maturityDate);
    const termMonths = Math.max(
      1,
      (mat.getUTCFullYear() - orig.getUTCFullYear()) * 12 + (mat.getUTCMonth() - orig.getUTCMonth())
    );
    const base = new Decimal(loan.baseRate || 0);
    const floor = new Decimal(loan.floorRate || 0);
    const cashRate = (loan.rateType === 'floating' ? Decimal.max(base, floor) : base).plus(new Decimal(loan.spread || 0));

    return {
      loanId: loan.id,
      loanCode: loan.loanCode,
      annualCashRate: cashRate.toFixed(4),
      schedule: generateAmortizationSchedule({
        principal: new Decimal(loan.fundedPrincipal || 0).plus(loan.pikAccrued || 0),
        annualRate: cashRate,
        termMonths,
        ioMonths,
        paymentFrequency: loan.paymentFrequency,
        startDate: loan.originationDate,
      }),
    };
  }

  async getFundPortfolioSummary(fundId: number) {
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }
    const loans = await PrivateCreditLoan.findAll({ where: { fundId } });

    let totalCommitment = new Decimal(0);
    let totalFunded = new Decimal(0);
    let totalPik = new Decimal(0);
    let weightedRateNumerator = new Decimal(0);
    let totalCarrying = new Decimal(0);
    const breaches: Array<{ loanId: number; loanCode: string; borrowerName: string; breaches: CovenantBreach[] }> = [];

    for (const loan of loans) {
      const c = new Decimal(loan.commitmentAmount || 0);
      const f = new Decimal(loan.fundedPrincipal || 0);
      const p = new Decimal(loan.pikAccrued || 0);
      const carrying = f.plus(p);
      const effBase =
        loan.rateType === 'floating'
          ? Decimal.max(new Decimal(loan.baseRate || 0), new Decimal(loan.floorRate || 0))
          : new Decimal(loan.baseRate || 0);
      const allIn = effBase.plus(new Decimal(loan.spread || 0)).plus(new Decimal(loan.pikRate || 0));

      totalCommitment = totalCommitment.plus(c);
      totalFunded = totalFunded.plus(f);
      totalPik = totalPik.plus(p);
      totalCarrying = totalCarrying.plus(carrying);
      weightedRateNumerator = weightedRateNumerator.plus(carrying.times(allIn));

      const cov = evaluateCovenants(loan.covenants, loan.ltvRatio);
      if (!cov.compliant) {
        breaches.push({
          loanId: loan.id,
          loanCode: loan.loanCode,
          borrowerName: loan.borrowerName,
          breaches: cov.breaches,
        });
      }
    }

    const weightedAverageAllInRate = totalCarrying.gt(0)
      ? weightedRateNumerator.div(totalCarrying).toFixed(4)
      : '0.0000';

    return {
      fundId: fund.id,
      fundName: fund.name,
      currency: fund.currency || 'USD',
      loanCount: loans.length,
      activeLoans: loans.filter((l) => l.status === 'active').length,
      totalCommitment: totalCommitment.toFixed(2),
      totalFundedPrincipal: totalFunded.toFixed(2),
      totalPikAccrued: totalPik.toFixed(2),
      totalCarryingValue: totalCarrying.toFixed(2),
      unfundedCommitment: Decimal.max(0, totalCommitment.minus(totalFunded)).toFixed(2),
      weightedAverageAllInRate,
      covenantBreaches: breaches,
    };
  }
}

export default new PrivateCreditService();
export { PrivateCreditService };
