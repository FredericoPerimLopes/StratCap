import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import {
  Fund,
  FundFamily,
  Commitment,
  InvestorEntity,
  InvestorClass,
  CapitalActivity,
  FeeCalculation,
  FeeCharge,
} from '../models';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import { AppError } from '../middleware/errorHandler';
import portfolioService from './PortfolioService';
import { interestSettled, equalizationOf } from './equalizationHooks';
import { commitmentPortionOfPayment } from './FeeBillingService';
import { xirr } from './scenarioEngine';

const cents = (value: Decimal.Value | null | undefined): Decimal =>
  new Decimal(value || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

const day = (value: Date | string): string => new Date(value).toISOString().slice(0, 10);

const dayNumber = (dateStr: string): number => Math.floor(Date.parse(`${dateStr}T00:00:00Z`) / 86_400_000);

const ratio = (top: Decimal, bottom: Decimal): number | null =>
  bottom.gt(0) ? Number(top.dividedBy(bottom).toFixed(4)) : null;

const parseDateParam = (value: string | Date | undefined, label: string): string | null => {
  if (value === undefined || value === null || value === '') return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(`Invalid ${label}`, 400);
  }
  return parsed.toISOString().slice(0, 10);
};

const dayBefore = (dateStr: string): string => {
  const dt = new Date(`${dateStr}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
};

const csvCell = (value: unknown): string => {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export interface ContributionItem {
  id: number;
  date: string;
  eventNumber: string;
  description: string;
  baseAmount: string;
  feeAmount: string;
  feeOutsideCommitment: string;
  totalAmount: string;
  status: string;
}

export interface FeeItem {
  id: number;
  date: string;
  feeType: string;
  periodStartDate: string;
  periodEndDate: string;
  chargeAmount: string;
  paidAmount: string;
  remainingAmount: string;
  status: string;
  description: string;
}

export interface DistributionItem {
  id: number;
  date: string;
  eventNumber: string;
  description: string;
  grossAmount: string;
  returnOfCapital: string;
  capitalGains: string;
  carriedInterest: string;
  managementFees: string;
  expenses: string;
  taxWithholding: string;
  netDistribution: string;
  status: string;
}

export interface InvestorCapitalAccountStatement {
  fund: {
    id: number;
    name: string;
    code: string;
    vintage: number;
    currency: string;
    fundFamily?: string;
  };
  investor: {
    id: number;
    name: string;
    legalName: string;
    type: string;
    email?: string;
    investorClass: string;
  };
  period: {
    startDate: string | null;
    endDate: string;
    fromInception: boolean;
  };
  ownership: {
    commitmentAmount: string;
    totalFundCommitments: string;
    ownershipPercentage: string; // e.g. "40.0000" (percent)
    ownershipShare: string;      // e.g. "0.400000" (fraction)
    valuationShare: string;      // paid-in share (or commitment share if no paid-in yet)
  };
  openingBalances: {
    asOfDate: string | null;
    paidInCapital: string;
    distributions: string;
    managementFees: string;
    capitalAccountBalance: string;
  };
  periodActivity: {
    contributionsTotal: string;
    contributionsBase: string;
    contributionsFee: string;
    managementFeesCharged: string;
    managementFeesPaid: string;
    distributionsGross: string;
    distributionsReturnOfCapital: string;
    distributionsCapitalGains: string;
    distributionsCarriedInterest: string;
    distributionsNet: string;
    netValuationChange: string;
    contributions: ContributionItem[];
    fees: FeeItem[];
    distributions: DistributionItem[];
  };
  endingPosition: {
    asOfDate: string;
    commitmentAmount: string;
    cumulativePaidIn: string;
    unfundedCommitment: string;
    cumulativeDistributions: string;
    cumulativeFees: string;
    unrealizedPortfolioShare: string;
    uninvestedCashShare: string;
    endingCapitalAccount: string;
    fundUnrealizedPortfolio: string;
    fundUninvestedCash: string;
    fundNav: string;
  };
  metrics: {
    dpi: number | null;
    rvpi: number | null;
    tvpi: number | null;
    irr: number | null;
    calledPercentage: number;
  };
  generatedAt: string;
}

export interface FundCapitalAccountsResult {
  fund: {
    id: number;
    name: string;
    code: string;
    vintage: number;
    currency: string;
    fundFamily?: string;
  };
  period: {
    startDate: string | null;
    endDate: string;
    fromInception: boolean;
  };
  totals: {
    investorCount: number;
    totalCommitments: string;
    openingPaidIn: string;
    periodContributions: string;
    periodFees: string;
    periodDistributions: string;
    cumulativePaidIn: string;
    cumulativeDistributions: string;
    unfundedCommitment: string;
    unrealizedPortfolio: string;
    uninvestedCash: string;
    endingNav: string;
    dpi: number | null;
    rvpi: number | null;
    tvpi: number | null;
  };
  statements: InvestorCapitalAccountStatement[];
  generatedAt: string;
}

interface FundContext {
  fund: Fund;
  commitments: Commitment[];
  totalFundCommitments: Decimal;
  capitalAllocations: CapitalAllocation[];
  distributionAllocations: DistributionAllocation[];
  feeCharges: FeeCharge[];
  portfolioEnd: Awaited<ReturnType<typeof portfolioService.portfolioAsOf>>;
  portfolioOpening: Awaited<ReturnType<typeof portfolioService.portfolioAsOf>> | null;
  startDate: string | null;
  endDate: string;
  openingDate: string | null;
}

export class CapitalAccountService {
  private async loadFundContext(
    fundId: number,
    startDateInput?: string | Date,
    endDateInput?: string | Date,
  ): Promise<FundContext> {
    const fund = await Fund.findByPk(fundId, {
      include: [{ model: FundFamily, as: 'fundFamily' }],
    });
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    const endDate = parseDateParam(endDateInput, 'endDate') ?? new Date().toISOString().slice(0, 10);
    const startDate = parseDateParam(startDateInput, 'startDate');
    if (startDate && startDate > endDate) {
      throw new AppError('startDate must be on or before endDate', 400);
    }
    const openingDate = startDate ? dayBefore(startDate) : null;

    const commitments = await Commitment.findAll({
      where: {
        fundId,
        status: { [Op.in]: ['active', 'suspended'] },
      },
      include: [
        { model: InvestorEntity, as: 'investorEntity' },
        { model: InvestorClass, as: 'investorClass' },
      ],
      order: [['id', 'ASC']],
    });

    const totalFundCommitments = commitments.reduce(
      (sum, c) => sum.plus(c.commitmentAmount || 0),
      new Decimal(0),
    );

    const capitalAllocations = await CapitalAllocation.findAll({
      where: { fundId },
      include: [
        {
          model: CapitalActivity,
          as: 'capitalActivity',
          required: true,
          where: {
            eventType: 'capital_call',
            status: { [Op.in]: ['approved', 'completed'] },
          },
        },
      ],
      order: [['id', 'ASC']],
    });

    const distributionAllocations = await DistributionAllocation.findAll({
      where: {
        fundId,
        status: 'paid',
      },
      include: [
        {
          model: CapitalActivity,
          as: 'capitalActivity',
          required: true,
          where: {
            eventType: 'distribution',
            status: { [Op.in]: ['approved', 'completed'] },
          },
        },
      ],
      order: [['id', 'ASC']],
    });

    const feeCharges = await FeeCharge.findAll({
      where: {
        status: { [Op.ne]: 'written_off' },
      },
      include: [
        {
          model: FeeCalculation,
          as: 'feeCalculation',
          required: true,
          where: {
            fundId,
            status: { [Op.in]: ['posted', 'billed', 'paid'] },
          },
        },
      ],
      order: [['chargeDate', 'ASC'], ['id', 'ASC']],
    });

    const portfolioEnd = await portfolioService.portfolioAsOf(fundId, endDate);
    const portfolioOpening = openingDate ? await portfolioService.portfolioAsOf(fundId, openingDate) : null;

    return {
      fund,
      commitments,
      totalFundCommitments,
      capitalAllocations,
      distributionAllocations,
      feeCharges,
      portfolioEnd,
      portfolioOpening,
      startDate,
      endDate,
      openingDate,
    };
  }

  /** Effective contribution payment amount (excluding equalization interest). */
  private paidContributionCapital(alloc: CapitalAllocation): Decimal {
    const rawPaid = cents(alloc.paidAmount);
    if (!rawPaid.gt(0)) return new Decimal(0);
    const eqInterest = interestSettled(alloc, 0, rawPaid);
    return Decimal.max(cents(rawPaid.minus(eqInterest)), 0);
  }

  /** Date on which a capital allocation payment counts on the statement. */
  private contributionDate(alloc: CapitalAllocation): string {
    const activity = (alloc as any).capitalActivity as CapitalActivity | undefined;
    return day(alloc.paidDate ?? activity?.eventDate ?? alloc.allocationDate);
  }

  /** Date on which a paid distribution allocation counts on the statement. */
  private distributionDate(alloc: DistributionAllocation): string {
    const activity = (alloc as any).capitalActivity as CapitalActivity | undefined;
    return day(alloc.paymentDate ?? alloc.distributionDate ?? activity?.eventDate ?? new Date());
  }

  private buildInvestorStatement(
    ctx: FundContext,
    investor: InvestorEntity,
    investorCommitments: Commitment[],
  ): InvestorCapitalAccountStatement {
    const {
      fund,
      totalFundCommitments,
      capitalAllocations,
      distributionAllocations,
      feeCharges,
      portfolioEnd,
      portfolioOpening,
      startDate,
      endDate,
      openingDate,
    } = ctx;

    const commitmentIds = new Set(investorCommitments.map((c) => c.id));
    const investorCommitment = investorCommitments.reduce(
      (sum, c) => sum.plus(c.commitmentAmount || 0),
      new Decimal(0),
    );
    const ownershipShare = totalFundCommitments.gt(0)
      ? investorCommitment.dividedBy(totalFundCommitments)
      : new Decimal(0);
    const ownershipPercentage = ownershipShare.times(100);

    const classNames = [...new Set(
      investorCommitments
        .map((c) => (c as any).investorClass?.name)
        .filter((name): name is string => Boolean(name)),
    )];

    // Fund-wide paid-in and distributions through endDate & openingDate (excluding equalization true-ups)
    let fundPaidInEnd = new Decimal(0);
    let fundDistEnd = new Decimal(0);
    let fundPaidInOpening = new Decimal(0);
    let fundDistOpening = new Decimal(0);

    // Investor-level accumulators
    let openingPaidIn = new Decimal(0);
    let openingCommitmentUsed = new Decimal(0);
    let openingDistributions = new Decimal(0);
    let openingFees = new Decimal(0);

    let periodContribTotal = new Decimal(0);
    let periodContribBase = new Decimal(0);
    let periodContribFee = new Decimal(0);
    let periodCommitmentUsed = new Decimal(0);

    let periodDistGross = new Decimal(0);
    let periodDistRoc = new Decimal(0);
    let periodDistGains = new Decimal(0);
    let periodDistCarry = new Decimal(0);
    let periodDistNet = new Decimal(0);

    let periodFeesCharged = new Decimal(0);
    let periodFeesPaid = new Decimal(0);

    const contributionItems: ContributionItem[] = [];
    const distributionItems: DistributionItem[] = [];
    const feeItems: FeeItem[] = [];
    const investorCashFlows: Array<{ day: number; amount: number }> = [];

    // Process capital allocations across the fund
    const sortedCapAllocs = [...capitalAllocations].sort((a, b) => {
      const da = this.contributionDate(a);
      const db = this.contributionDate(b);
      return da === db ? a.id - b.id : da < db ? -1 : 1;
    });

    for (const alloc of sortedCapAllocs) {
      const activity = (alloc as any).capitalActivity as CapitalActivity;
      const isEqualization = Boolean(equalizationOf(activity));
      const paidCapital = this.paidContributionCapital(alloc);
      if (!paidCapital.gt(0)) continue;

      const effDate = this.contributionDate(alloc);
      if (effDate > endDate) continue;

      if (!isEqualization) {
        fundPaidInEnd = fundPaidInEnd.plus(paidCapital);
        if (openingDate && effDate <= openingDate) {
          fundPaidInOpening = fundPaidInOpening.plus(paidCapital);
        }
      }

      const belongsToInvestor =
        alloc.investorEntityId === investor.id || commitmentIds.has(alloc.commitmentId);
      if (!belongsToInvestor) continue;

      // Skip equalization true-up calls on the fund cash-flow basis unless it's a catch-up
      // Wait: if an equalization catch-up exists, paidCapital excludes equalizationInterest already.
      const eqInterest = interestSettled(alloc, 0, cents(alloc.paidAmount));
      const commitmentUsed = Decimal.max(
        cents(commitmentPortionOfPayment(alloc, cents(alloc.paidAmount)).minus(eqInterest)),
        0,
      );
      const feePart = Decimal.min(cents(alloc.feeAmount), paidCapital);
      const feeOutside = Decimal.min(cents(alloc.feeOutsideCommitment), paidCapital);
      const basePart = Decimal.max(cents(paidCapital.minus(feePart)), 0);

      investorCashFlows.push({ day: dayNumber(effDate), amount: -paidCapital.toNumber() });

      if (openingDate && effDate <= openingDate) {
        openingPaidIn = openingPaidIn.plus(paidCapital);
        openingCommitmentUsed = openingCommitmentUsed.plus(commitmentUsed);
      } else {
        periodContribTotal = periodContribTotal.plus(paidCapital);
        periodContribBase = periodContribBase.plus(basePart);
        periodContribFee = periodContribFee.plus(feePart);
        periodCommitmentUsed = periodCommitmentUsed.plus(commitmentUsed);
        contributionItems.push({
          id: alloc.id,
          date: effDate,
          eventNumber: activity.eventNumber,
          description: activity.description,
          baseAmount: basePart.toFixed(2),
          feeAmount: feePart.toFixed(2),
          feeOutsideCommitment: feeOutside.toFixed(2),
          totalAmount: paidCapital.toFixed(2),
          status: alloc.status,
        });
      }
    }

    // Process paid distribution allocations across the fund
    const sortedDistAllocs = [...distributionAllocations].sort((a, b) => {
      const da = this.distributionDate(a);
      const db = this.distributionDate(b);
      return da === db ? a.id - b.id : da < db ? -1 : 1;
    });

    for (const alloc of sortedDistAllocs) {
      const activity = (alloc as any).capitalActivity as CapitalActivity;
      const isEqualization = Boolean(equalizationOf(activity));
      const effDate = this.distributionDate(alloc);
      if (effDate > endDate) continue;

      const netDist = cents(alloc.netDistribution);
      const grossDist = cents(alloc.totalDistribution);
      const roc = cents(alloc.returnOfCapital);
      const gain = cents(alloc.gain);
      const carry = cents(alloc.carriedInterest);
      const mgmtFees = cents(alloc.managementFees);
      const expenses = cents(alloc.expenses);
      const taxWithholding = cents(alloc.taxWithholding);

      if (!isEqualization) {
        fundDistEnd = fundDistEnd.plus(grossDist);
        if (openingDate && effDate <= openingDate) {
          fundDistOpening = fundDistOpening.plus(grossDist);
        }
      }

      const belongsToInvestor =
        alloc.investorEntityId === investor.id || commitmentIds.has(alloc.commitmentId);
      if (!belongsToInvestor) continue;

      if (isEqualization) {
        // True-up refund reduces paid-in capital and unfunded usage rather than counting as a profit distribution
        if (openingDate && effDate <= openingDate) {
          openingPaidIn = Decimal.max(openingPaidIn.minus(roc), 0);
          openingCommitmentUsed = Decimal.max(openingCommitmentUsed.minus(roc), 0);
        } else {
          periodCommitmentUsed = periodCommitmentUsed.minus(roc);
        }
        continue;
      }

      investorCashFlows.push({ day: dayNumber(effDate), amount: netDist.toNumber() });

      if (openingDate && effDate <= openingDate) {
        openingDistributions = openingDistributions.plus(netDist);
      } else {
        periodDistGross = periodDistGross.plus(grossDist);
        periodDistRoc = periodDistRoc.plus(roc);
        periodDistGains = periodDistGains.plus(gain);
        periodDistCarry = periodDistCarry.plus(carry);
        periodDistNet = periodDistNet.plus(netDist);

        distributionItems.push({
          id: alloc.id,
          date: effDate,
          eventNumber: activity.eventNumber,
          description: activity.description,
          grossAmount: grossDist.toFixed(2),
          returnOfCapital: roc.toFixed(2),
          capitalGains: gain.toFixed(2),
          carriedInterest: carry.toFixed(2),
          managementFees: mgmtFees.toFixed(2),
          expenses: expenses.toFixed(2),
          taxWithholding: taxWithholding.toFixed(2),
          netDistribution: netDist.toFixed(2),
          status: alloc.status,
        });
      }
    }

    // Process management fee charges for this investor in this fund
    for (const charge of feeCharges) {
      const belongsToInvestor =
        charge.investorEntityId === investor.id ||
        (charge.commitmentId != null && commitmentIds.has(charge.commitmentId));
      if (!belongsToInvestor) continue;

      const calc = (charge as any).feeCalculation as FeeCalculation;
      const effDate = day(charge.chargeDate ?? calc.periodEndDate);
      if (effDate > endDate) continue;

      const chargeAmt = cents(charge.chargeAmount);
      const paidAmt = cents(charge.paidAmount);
      const remAmt = cents(charge.remainingAmount);

      if (openingDate && effDate <= openingDate) {
        openingFees = openingFees.plus(chargeAmt);
      } else {
        periodFeesCharged = periodFeesCharged.plus(chargeAmt);
        periodFeesPaid = periodFeesPaid.plus(paidAmt);
        feeItems.push({
          id: charge.id,
          date: effDate,
          feeType: charge.feeType,
          periodStartDate: day(calc.periodStartDate),
          periodEndDate: day(calc.periodEndDate),
          chargeAmount: chargeAmt.toFixed(2),
          paidAmount: paidAmt.toFixed(2),
          remainingAmount: remAmt.toFixed(2),
          status: charge.status,
          description: charge.description || calc.description || `${charge.feeType} fee`,
        });
      }
    }

    const cumulativePaidIn = cents(openingPaidIn.plus(periodContribTotal));
    const cumulativeCommitmentUsed = Decimal.max(cents(openingCommitmentUsed.plus(periodCommitmentUsed)), 0);
    const unfundedCommitment = Decimal.max(cents(investorCommitment.minus(cumulativeCommitmentUsed)), 0);
    const cumulativeDistributions = cents(openingDistributions.plus(periodDistNet));
    const cumulativeFees = cents(openingFees.plus(periodFeesCharged));

    // Fund valuation as of endDate
    const fundUnrealizedEnd = cents(portfolioEnd.unrealized);
    const fundCashEnd = Decimal.max(
      cents(fundPaidInEnd.plus(portfolioEnd.realized).minus(portfolioEnd.cost).minus(fundDistEnd)),
      0,
    );
    const fundNavEnd = cents(fundUnrealizedEnd.plus(fundCashEnd));

    // Investor's valuation share: paid-in share of fund paid-in, or commitment share if no paid-in yet
    const valuationShare = fundPaidInEnd.gt(0)
      ? cumulativePaidIn.dividedBy(fundPaidInEnd)
      : ownershipShare;

    const unrealizedShare = cents(fundUnrealizedEnd.times(valuationShare));
    const cashShare = cents(fundCashEnd.times(valuationShare));
    const endingNav = cents(unrealizedShare.plus(cashShare));

    // Opening Capital Account balance (as of openingDate, or 0 if from inception)
    let openingNav = new Decimal(0);
    if (openingDate && portfolioOpening) {
      const fundUnrealizedOpen = cents(portfolioOpening.unrealized);
      const fundCashOpen = Decimal.max(
        cents(fundPaidInOpening.plus(portfolioOpening.realized).minus(portfolioOpening.cost).minus(fundDistOpening)),
        0,
      );
      const openShare = fundPaidInOpening.gt(0)
        ? openingPaidIn.dividedBy(fundPaidInOpening)
        : ownershipShare;
      openingNav = cents(fundUnrealizedOpen.plus(fundCashOpen).times(openShare));
    }

    // Period valuation adjustment = Ending NAV - (Opening NAV + Contributions - Distributions)
    const netValuationChange = cents(
      endingNav.minus(openingNav).minus(periodContribTotal).plus(periodDistNet),
    );

    // Investor XIRR
    if (endingNav.gt(0)) {
      investorCashFlows.push({ day: dayNumber(endDate), amount: endingNav.toNumber() });
    }
    investorCashFlows.sort((a, b) => a.day - b.day);
    const irr = xirr(investorCashFlows);

    return {
      fund: {
        id: fund.id,
        name: fund.name,
        code: fund.code,
        vintage: fund.vintage,
        currency: fund.currency || 'USD',
        fundFamily: (fund as any).fundFamily?.name,
      },
      investor: {
        id: investor.id,
        name: investor.name,
        legalName: investor.legalName,
        type: investor.type,
        email: investor.primaryEmail,
        investorClass: classNames.join(', ') || 'Standard',
      },
      period: {
        startDate,
        endDate,
        fromInception: !startDate,
      },
      ownership: {
        commitmentAmount: cents(investorCommitment).toFixed(2),
        totalFundCommitments: cents(totalFundCommitments).toFixed(2),
        ownershipPercentage: ownershipPercentage.toFixed(4),
        ownershipShare: ownershipShare.toFixed(6),
        valuationShare: valuationShare.toFixed(6),
      },
      openingBalances: {
        asOfDate: openingDate,
        paidInCapital: cents(openingPaidIn).toFixed(2),
        distributions: cents(openingDistributions).toFixed(2),
        managementFees: cents(openingFees).toFixed(2),
        capitalAccountBalance: openingNav.toFixed(2),
      },
      periodActivity: {
        contributionsTotal: cents(periodContribTotal).toFixed(2),
        contributionsBase: cents(periodContribBase).toFixed(2),
        contributionsFee: cents(periodContribFee).toFixed(2),
        managementFeesCharged: cents(periodFeesCharged).toFixed(2),
        managementFeesPaid: cents(periodFeesPaid).toFixed(2),
        distributionsGross: cents(periodDistGross).toFixed(2),
        distributionsReturnOfCapital: cents(periodDistRoc).toFixed(2),
        distributionsCapitalGains: cents(periodDistGains).toFixed(2),
        distributionsCarriedInterest: cents(periodDistCarry).toFixed(2),
        distributionsNet: cents(periodDistNet).toFixed(2),
        netValuationChange: netValuationChange.toFixed(2),
        contributions: contributionItems,
        fees: feeItems,
        distributions: distributionItems,
      },
      endingPosition: {
        asOfDate: endDate,
        commitmentAmount: cents(investorCommitment).toFixed(2),
        cumulativePaidIn: cumulativePaidIn.toFixed(2),
        unfundedCommitment: unfundedCommitment.toFixed(2),
        cumulativeDistributions: cumulativeDistributions.toFixed(2),
        cumulativeFees: cumulativeFees.toFixed(2),
        unrealizedPortfolioShare: unrealizedShare.toFixed(2),
        uninvestedCashShare: cashShare.toFixed(2),
        endingCapitalAccount: endingNav.toFixed(2),
        fundUnrealizedPortfolio: fundUnrealizedEnd.toFixed(2),
        fundUninvestedCash: fundCashEnd.toFixed(2),
        fundNav: fundNavEnd.toFixed(2),
      },
      metrics: {
        dpi: ratio(cumulativeDistributions, cumulativePaidIn),
        rvpi: ratio(endingNav, cumulativePaidIn),
        tvpi: ratio(cumulativeDistributions.plus(endingNav), cumulativePaidIn),
        irr,
        calledPercentage: investorCommitment.gt(0)
          ? Number(cumulativePaidIn.dividedBy(investorCommitment).times(100).toFixed(2))
          : 0,
      },
      generatedAt: new Date().toISOString(),
    };
  }

  async getInvestorStatement(
    fundId: number,
    investorEntityId: number,
    startDate?: string | Date,
    endDate?: string | Date,
  ): Promise<InvestorCapitalAccountStatement> {
    const investor = await InvestorEntity.findByPk(investorEntityId);
    if (!investor) {
      throw new AppError('Investor not found', 404);
    }

    const ctx = await this.loadFundContext(fundId, startDate, endDate);
    const investorCommitments = ctx.commitments.filter((c) => c.investorEntityId === investorEntityId);
    if (investorCommitments.length === 0) {
      throw new AppError('Investor has no active commitment in this fund', 404);
    }

    return this.buildInvestorStatement(ctx, investor, investorCommitments);
  }

  async getFundCapitalAccounts(
    fundId: number,
    startDate?: string | Date,
    endDate?: string | Date,
  ): Promise<FundCapitalAccountsResult> {
    const ctx = await this.loadFundContext(fundId, startDate, endDate);

    // Group active/suspended commitments by investor
    const byInvestor = new Map<number, { investor: InvestorEntity; commitments: Commitment[] }>();
    for (const commitment of ctx.commitments) {
      const inv = (commitment as any).investorEntity as InvestorEntity | undefined;
      if (!inv) continue;
      if (!byInvestor.has(inv.id)) {
        byInvestor.set(inv.id, { investor: inv, commitments: [] });
      }
      byInvestor.get(inv.id)!.commitments.push(commitment);
    }

    const statements = Array.from(byInvestor.values())
      .sort((a, b) => a.investor.name.localeCompare(b.investor.name))
      .map(({ investor, commitments }) => this.buildInvestorStatement(ctx, investor, commitments));

    const sumField = (getter: (s: InvestorCapitalAccountStatement) => string): Decimal =>
      statements.reduce((acc, s) => acc.plus(getter(s)), new Decimal(0));

    const totalCommitments = cents(sumField((s) => s.ownership.commitmentAmount));
    const openingPaidIn = cents(sumField((s) => s.openingBalances.paidInCapital));
    const periodContributions = cents(sumField((s) => s.periodActivity.contributionsTotal));
    const periodFees = cents(sumField((s) => s.periodActivity.managementFeesCharged));
    const periodDistributions = cents(sumField((s) => s.periodActivity.distributionsNet));
    const cumulativePaidIn = cents(sumField((s) => s.endingPosition.cumulativePaidIn));
    const cumulativeDistributions = cents(sumField((s) => s.endingPosition.cumulativeDistributions));
    const unfundedCommitment = cents(sumField((s) => s.endingPosition.unfundedCommitment));
    const unrealizedPortfolio = cents(sumField((s) => s.endingPosition.unrealizedPortfolioShare));
    const uninvestedCash = cents(sumField((s) => s.endingPosition.uninvestedCashShare));
    const endingNav = cents(sumField((s) => s.endingPosition.endingCapitalAccount));

    return {
      fund: {
        id: ctx.fund.id,
        name: ctx.fund.name,
        code: ctx.fund.code,
        vintage: ctx.fund.vintage,
        currency: ctx.fund.currency || 'USD',
        fundFamily: (ctx.fund as any).fundFamily?.name,
      },
      period: {
        startDate: ctx.startDate,
        endDate: ctx.endDate,
        fromInception: !ctx.startDate,
      },
      totals: {
        investorCount: statements.length,
        totalCommitments: totalCommitments.toFixed(2),
        openingPaidIn: openingPaidIn.toFixed(2),
        periodContributions: periodContributions.toFixed(2),
        periodFees: periodFees.toFixed(2),
        periodDistributions: periodDistributions.toFixed(2),
        cumulativePaidIn: cumulativePaidIn.toFixed(2),
        cumulativeDistributions: cumulativeDistributions.toFixed(2),
        unfundedCommitment: unfundedCommitment.toFixed(2),
        unrealizedPortfolio: unrealizedPortfolio.toFixed(2),
        uninvestedCash: uninvestedCash.toFixed(2),
        endingNav: endingNav.toFixed(2),
        dpi: ratio(cumulativeDistributions, cumulativePaidIn),
        rvpi: ratio(endingNav, cumulativePaidIn),
        tvpi: ratio(cumulativeDistributions.plus(endingNav), cumulativePaidIn),
      },
      statements,
      generatedAt: new Date().toISOString(),
    };
  }

  formatStatementCsv(statement: InvestorCapitalAccountStatement): string {
    const lines: string[] = [];
    const push = (row: unknown[]) => lines.push(row.map(csvCell).join(','));

    push(['Section', 'Field', 'Date', 'Reference', 'Amount', 'Details']);
    push(['Header', 'Fund', '', statement.fund.code, '', statement.fund.name]);
    push(['Header', 'Investor', '', statement.investor.investorClass, '', statement.investor.legalName]);
    push(['Header', 'Period', `${statement.period.startDate ?? 'Inception'} to ${statement.period.endDate}`, '', '', statement.fund.currency]);
    push(['Ownership', 'Commitment Amount', '', '', statement.ownership.commitmentAmount, `Total Fund: ${statement.ownership.totalFundCommitments}`]);
    push(['Ownership', 'Ownership Percentage', '', '', `${statement.ownership.ownershipPercentage}%`, `Valuation Share: ${statement.ownership.valuationShare}`]);

    push(['Opening Balances', 'Opening Paid-In Capital', statement.openingBalances.asOfDate ?? '', '', statement.openingBalances.paidInCapital, '']);
    push(['Opening Balances', 'Opening Distributions', statement.openingBalances.asOfDate ?? '', '', statement.openingBalances.distributions, '']);
    push(['Opening Balances', 'Opening Management Fees', statement.openingBalances.asOfDate ?? '', '', statement.openingBalances.managementFees, '']);
    push(['Opening Balances', 'Opening Capital Account Balance', statement.openingBalances.asOfDate ?? '', '', statement.openingBalances.capitalAccountBalance, '']);

    for (const c of statement.periodActivity.contributions) {
      push(['Contribution', c.description, c.date, c.eventNumber, c.totalAmount, `Base: ${c.baseAmount}; Fee: ${c.feeAmount}`]);
    }
    for (const f of statement.periodActivity.fees) {
      push(['Management Fee', f.description, f.date, f.feeType, f.chargeAmount, `Period: ${f.periodStartDate} to ${f.periodEndDate}; Paid: ${f.paidAmount}; Status: ${f.status}`]);
    }
    for (const d of statement.periodActivity.distributions) {
      push(['Distribution', d.description, d.date, d.eventNumber, d.netDistribution, `Gross: ${d.grossAmount}; ROC: ${d.returnOfCapital}; Gain: ${d.capitalGains}; Carry: ${d.carriedInterest}`]);
    }

    push(['Period Summary', 'Period Contributions', '', '', statement.periodActivity.contributionsTotal, '']);
    push(['Period Summary', 'Period Management Fees', '', '', statement.periodActivity.managementFeesCharged, '']);
    push(['Period Summary', 'Period Distributions (Net)', '', '', statement.periodActivity.distributionsNet, '']);
    push(['Period Summary', 'Net Valuation Change', '', '', statement.periodActivity.netValuationChange, '']);

    push(['Ending Position', 'Cumulative Paid-In', statement.endingPosition.asOfDate, '', statement.endingPosition.cumulativePaidIn, '']);
    push(['Ending Position', 'Unfunded Commitment', statement.endingPosition.asOfDate, '', statement.endingPosition.unfundedCommitment, '']);
    push(['Ending Position', 'Cumulative Distributions', statement.endingPosition.asOfDate, '', statement.endingPosition.cumulativeDistributions, '']);
    push(['Ending Position', 'Cumulative Fees', statement.endingPosition.asOfDate, '', statement.endingPosition.cumulativeFees, '']);
    push(['Ending Position', 'Unrealized Portfolio Share', statement.endingPosition.asOfDate, '', statement.endingPosition.unrealizedPortfolioShare, '']);
    push(['Ending Position', 'Uninvested Cash Share', statement.endingPosition.asOfDate, '', statement.endingPosition.uninvestedCashShare, '']);
    push(['Ending Position', 'Ending Capital Account (NAV)', statement.endingPosition.asOfDate, '', statement.endingPosition.endingCapitalAccount, '']);

    push(['Metrics', 'DPI', '', '', statement.metrics.dpi ?? '', '']);
    push(['Metrics', 'RVPI', '', '', statement.metrics.rvpi ?? '', '']);
    push(['Metrics', 'TVPI', '', '', statement.metrics.tvpi ?? '', '']);
    push(['Metrics', 'IRR', '', '', statement.metrics.irr !== null ? `${(statement.metrics.irr * 100).toFixed(2)}%` : '', '']);

    return `${lines.join('\r\n')}\r\n`;
  }

  formatFundStatementsCsv(result: FundCapitalAccountsResult): string {
    const lines: string[] = [];
    const push = (row: unknown[]) => lines.push(row.map(csvCell).join(','));

    push([
      'Fund',
      'Investor',
      'Class',
      'Commitment',
      'Ownership %',
      'Opening Paid-In',
      'Period Contributions',
      'Period Fees',
      'Period Distributions',
      'Cumulative Paid-In',
      'Cumulative Distributions',
      'Unfunded Commitment',
      'Unrealized Share',
      'Cash Share',
      'Ending NAV',
      'DPI',
      'RVPI',
      'TVPI',
    ]);

    for (const s of result.statements) {
      push([
        result.fund.name,
        s.investor.name,
        s.investor.investorClass,
        s.ownership.commitmentAmount,
        s.ownership.ownershipPercentage,
        s.openingBalances.paidInCapital,
        s.periodActivity.contributionsTotal,
        s.periodActivity.managementFeesCharged,
        s.periodActivity.distributionsNet,
        s.endingPosition.cumulativePaidIn,
        s.endingPosition.cumulativeDistributions,
        s.endingPosition.unfundedCommitment,
        s.endingPosition.unrealizedPortfolioShare,
        s.endingPosition.uninvestedCashShare,
        s.endingPosition.endingCapitalAccount,
        s.metrics.dpi ?? '',
        s.metrics.rvpi ?? '',
        s.metrics.tvpi ?? '',
      ]);
    }

    return `${lines.join('\r\n')}\r\n`;
  }
}

export default new CapitalAccountService();
