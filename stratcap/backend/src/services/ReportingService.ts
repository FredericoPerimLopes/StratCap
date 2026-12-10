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
import capitalAccountService from './CapitalAccountService';
import { fundValueHeld } from './DashboardService';
import { xirr } from './scenarioEngine';

const cents = (value: Decimal.Value | null | undefined): Decimal =>
  new Decimal(value || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

const day = (value: Date | string): string => new Date(value).toISOString().slice(0, 10);

const dayNumber = (dateStr: string): number => Math.floor(Date.parse(`${dateStr}T00:00:00Z`) / 86_400_000);

const ratio = (top: Decimal, bottom: Decimal): number | null =>
  bottom.gt(0) ? Number(top.dividedBy(bottom).toFixed(4)) : null;

const parseDate = (value: string | Date | undefined, label: string): string | null => {
  if (value === undefined || value === null || value === '') return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(`Invalid ${label}`, 400);
  }
  return parsed.toISOString().slice(0, 10);
};

export const csvCell = (value: unknown): string => {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const toCsv = (headers: string[], rows: unknown[][]): string => {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
};

export class ReportingService {
  /**
   * Real fund performance report: commitments, called, paid-in, unfunded, distributed,
   * portfolio cost/unrealized/realized (via PortfolioService), estimated NAV, DPI/RVPI/TVPI/IRR,
   * plus per-investor schedule.
   */
  async getFundPerformanceReport(fundId: number, startDate?: string, endDate?: string) {
    const fund = await Fund.findByPk(fundId, {
      include: [{ model: FundFamily, as: 'fundFamily' }],
    });
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    const asOf = parseDate(endDate, 'endDate') ?? new Date().toISOString().slice(0, 10);
    const start = parseDate(startDate, 'startDate');
    if (start && start > asOf) {
      throw new AppError('startDate must be on or before endDate', 400);
    }

    const commitments = await Commitment.findAll({
      where: { fundId, status: { [Op.in]: ['active', 'suspended'] } },
      include: [
        { model: InvestorEntity, as: 'investorEntity' },
        { model: InvestorClass, as: 'investorClass' },
      ],
    });

    const totalCommitments = cents(
      commitments.reduce((sum, c) => sum.plus(c.commitmentAmount || 0), new Decimal(0)),
    );

    // Total called across approved/completed capital calls through asOf
    const calls = await CapitalActivity.findAll({
      where: {
        fundId,
        eventType: 'capital_call',
        status: { [Op.in]: ['approved', 'completed'] },
        eventDate: { [Op.lte]: new Date(`${asOf}T23:59:59.999Z`) },
      },
      include: [{ model: CapitalAllocation, as: 'capitalAllocations' }],
    });

    const nonEqCalls = calls.filter((c) => !c.metadata?.equalization);
    const totalCalled = cents(
      nonEqCalls.reduce((sum, c) => sum.plus(c.totalAmount || 0), new Decimal(0)),
    );

    const { flows, paidIn, distributed, held, cashLeft, valueHeld } = await fundValueHeld(fundId, asOf);
    const paidInCents = cents(paidIn);
    const distributedCents = cents(distributed);
    const portfolioCost = cents(held.cost);
    const portfolioUnrealized = cents(held.unrealized);
    const portfolioRealized = cents(held.realized);
    const cashCents = cents(cashLeft);
    const estimatedNav = cents(valueHeld);

    const capitalAccounts = await capitalAccountService.getFundCapitalAccounts(fundId, start ?? undefined, asOf);
    const totalUnfunded = cents(capitalAccounts.totals.unfundedCommitment);

    // Compute fund XIRR through asOf
    const xirrFlows = flows.map((f) => ({
      day: dayNumber(f.date),
      amount: (f.type === 'contribution' ? -1 : 1) * Number(f.amount),
    }));
    if (estimatedNav.gt(0)) {
      xirrFlows.push({ day: dayNumber(asOf), amount: estimatedNav.toNumber() });
    }
    xirrFlows.sort((a, b) => a.day - b.day);
    const irr = xirr(xirrFlows);

    const dpi = ratio(distributedCents, paidInCents);
    const rvpi = ratio(estimatedNav, paidInCents);
    const tvpi = ratio(distributedCents.plus(estimatedNav), paidInCents);

    const investorSchedule = capitalAccounts.statements.map((s) => ({
      investorId: s.investor.id,
      investorName: s.investor.name,
      investorType: s.investor.type,
      investorClass: s.investor.investorClass,
      commitmentAmount: s.ownership.commitmentAmount,
      ownershipPercentage: s.ownership.ownershipPercentage,
      paidIn: s.endingPosition.cumulativePaidIn,
      unfunded: s.endingPosition.unfundedCommitment,
      distributed: s.endingPosition.cumulativeDistributions,
      fees: s.endingPosition.cumulativeFees,
      endingNav: s.endingPosition.endingCapitalAccount,
      dpi: s.metrics.dpi,
      rvpi: s.metrics.rvpi,
      tvpi: s.metrics.tvpi,
      irr: s.metrics.irr,
    }));

    return {
      fund: {
        id: fund.id,
        name: fund.name,
        code: fund.code,
        vintage: fund.vintage,
        status: fund.status,
        currency: fund.currency || 'USD',
        fundFamily: (fund as any).fundFamily?.name,
      },
      reportPeriod: {
        startDate: start ?? 'inception',
        endDate: asOf,
      },
      fundMetrics: {
        totalCommitments: totalCommitments.toFixed(2),
        totalCalled: totalCalled.toFixed(2),
        paidIn: paidInCents.toFixed(2),
        unfunded: totalUnfunded.toFixed(2),
        distributed: distributedCents.toFixed(2),
        portfolioCost: portfolioCost.toFixed(2),
        portfolioUnrealized: portfolioUnrealized.toFixed(2),
        portfolioRealized: portfolioRealized.toFixed(2),
        uninvestedCash: cashCents.toFixed(2),
        estimatedNav: estimatedNav.toFixed(2),
        dpi,
        rvpi,
        tvpi,
        irr,
        calledPercentage: totalCommitments.gt(0)
          ? Number(paidInCents.dividedBy(totalCommitments).times(100).toFixed(2))
          : 0,
      },
      portfolio: held,
      investorSchedule,
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Real capital activities report: capital calls and distributions with paid & outstanding totals.
   */
  async getCapitalActivityReport(filters: {
    fundId?: number;
    startDate?: string;
    endDate?: string;
    eventType?: string;
  }) {
    const start = parseDate(filters.startDate, 'startDate');
    const end = parseDate(filters.endDate, 'endDate');
    if (start && end && start > end) {
      throw new AppError('startDate must be on or before endDate', 400);
    }

    const where: Record<string, any> = {};
    if (filters.fundId) where.fundId = filters.fundId;
    if (filters.eventType) where.eventType = filters.eventType;
    if (start && end) {
      where.eventDate = {
        [Op.between]: [new Date(`${start}T00:00:00.000Z`), new Date(`${end}T23:59:59.999Z`)],
      };
    } else if (start) {
      where.eventDate = { [Op.gte]: new Date(`${start}T00:00:00.000Z`) };
    } else if (end) {
      where.eventDate = { [Op.lte]: new Date(`${end}T23:59:59.999Z`) };
    }

    const activities = await CapitalActivity.findAll({
      where,
      include: [
        { model: Fund, as: 'fund', include: [{ model: FundFamily, as: 'fundFamily' }] },
        {
          model: CapitalAllocation,
          as: 'capitalAllocations',
          include: [{ model: InvestorEntity, as: 'investorEntity', attributes: ['id', 'name'] }],
        },
        {
          model: DistributionAllocation,
          as: 'distributionAllocations',
          include: [{ model: InvestorEntity, as: 'investorEntity', attributes: ['id', 'name'] }],
        },
      ],
      order: [['eventDate', 'DESC'], ['id', 'DESC']],
    });

    let totalRequested = new Decimal(0);
    let totalPaid = new Decimal(0);
    let totalOutstanding = new Decimal(0);
    const byEventType: Record<string, { count: number; totalAmount: string; paidAmount: string; outstandingAmount: string }> = {};

    const rows = activities.map((activity) => {
      const totalAmt = cents(activity.totalAmount);
      let paidAmt = new Decimal(0);
      let allocationCount = 0;

      if (activity.eventType === 'distribution') {
        const dists = ((activity as any).distributionAllocations || []) as DistributionAllocation[];
        allocationCount = dists.length;
        paidAmt = cents(
          dists
            .filter((d) => d.status === 'paid')
            .reduce((sum, d) => sum.plus(d.netDistribution || 0), new Decimal(0)),
        );
      } else {
        const allocs = ((activity as any).capitalAllocations || []) as CapitalAllocation[];
        allocationCount = allocs.length;
        paidAmt = cents(
          allocs.reduce((sum, a) => sum.plus(a.paidAmount || 0), new Decimal(0)),
        );
      }

      const outstandingAmt = activity.status === 'cancelled'
        ? new Decimal(0)
        : Decimal.max(cents(totalAmt.minus(paidAmt)), 0);

      if (activity.status !== 'cancelled') {
        totalRequested = totalRequested.plus(totalAmt);
        totalPaid = totalPaid.plus(paidAmt);
        totalOutstanding = totalOutstanding.plus(outstandingAmt);
      }

      if (!byEventType[activity.eventType]) {
        byEventType[activity.eventType] = {
          count: 0,
          totalAmount: '0.00',
          paidAmount: '0.00',
          outstandingAmount: '0.00',
        };
      }
      const bucket = byEventType[activity.eventType];
      bucket.count += 1;
      if (activity.status !== 'cancelled') {
        bucket.totalAmount = cents(new Decimal(bucket.totalAmount).plus(totalAmt)).toFixed(2);
        bucket.paidAmount = cents(new Decimal(bucket.paidAmount).plus(paidAmt)).toFixed(2);
        bucket.outstandingAmount = cents(new Decimal(bucket.outstandingAmount).plus(outstandingAmt)).toFixed(2);
      }

      return {
        id: activity.id,
        fundId: activity.fundId,
        fundName: (activity as any).fund?.name ?? '',
        fundCode: (activity as any).fund?.code ?? '',
        eventType: activity.eventType,
        eventNumber: activity.eventNumber,
        eventDate: day(activity.eventDate),
        dueDate: activity.dueDate ? day(activity.dueDate) : null,
        description: activity.description,
        status: activity.status,
        currency: activity.currency || 'USD',
        totalAmount: totalAmt.toFixed(2),
        paidAmount: paidAmt.toFixed(2),
        outstandingAmount: outstandingAmt.toFixed(2),
        allocationCount,
      };
    });

    return {
      filters: {
        fundId: filters.fundId ?? null,
        startDate: start,
        endDate: end,
        eventType: filters.eventType ?? null,
      },
      summary: {
        activityCount: rows.length,
        totalAmount: cents(totalRequested).toFixed(2),
        paidAmount: cents(totalPaid).toFixed(2),
        outstandingAmount: cents(totalOutstanding).toFixed(2),
        byEventType,
      },
      activities: rows,
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Real commitment schedule by fund, investor, and status.
   */
  async getCommitmentReport(filters: {
    fundId?: number;
    investorId?: number;
    status?: string;
    asOfDate?: string;
  }) {
    const asOf = parseDate(filters.asOfDate, 'asOfDate') ?? new Date().toISOString().slice(0, 10);

    const where: Record<string, any> = {};
    if (filters.fundId) where.fundId = filters.fundId;
    if (filters.investorId) where.investorEntityId = filters.investorId;
    if (filters.status) where.status = filters.status;

    const commitments = await Commitment.findAll({
      where,
      include: [
        { model: Fund, as: 'fund', include: [{ model: FundFamily, as: 'fundFamily' }] },
        { model: InvestorEntity, as: 'investorEntity' },
        { model: InvestorClass, as: 'investorClass' },
      ],
      order: [['fundId', 'ASC'], ['id', 'ASC']],
    });

    const commitmentIds = commitments.map((c) => c.id);
    const capAllocs = commitmentIds.length
      ? await CapitalAllocation.findAll({
          where: { commitmentId: { [Op.in]: commitmentIds } },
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
        })
      : [];

    const distAllocs = commitmentIds.length
      ? await DistributionAllocation.findAll({
          where: { commitmentId: { [Op.in]: commitmentIds }, status: 'paid' },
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
        })
      : [];

    const paidByCommitment = new Map<number, Decimal>();
    const calledByCommitment = new Map<number, Decimal>();
    for (const a of capAllocs) {
      const act = (a as any).capitalActivity as CapitalActivity;
      if (act.metadata?.equalization) continue;
      if (day(act.eventDate) <= asOf) {
        calledByCommitment.set(
          a.commitmentId,
          (calledByCommitment.get(a.commitmentId) ?? new Decimal(0)).plus(a.allocationAmount || 0),
        );
      }
      const pDate = day(a.paidDate ?? act.eventDate);
      if (pDate <= asOf && new Decimal(a.paidAmount || 0).gt(0)) {
        paidByCommitment.set(
          a.commitmentId,
          (paidByCommitment.get(a.commitmentId) ?? new Decimal(0)).plus(a.paidAmount || 0),
        );
      }
    }

    const distByCommitment = new Map<number, Decimal>();
    for (const d of distAllocs) {
      const act = (d as any).capitalActivity as CapitalActivity;
      if (act.metadata?.equalization) continue;
      const pDate = day(d.paymentDate ?? d.distributionDate ?? act.eventDate);
      if (pDate <= asOf) {
        distByCommitment.set(
          d.commitmentId,
          (distByCommitment.get(d.commitmentId) ?? new Decimal(0)).plus(d.netDistribution || 0),
        );
      }
    }

    // Fund total commitments map for ownership %
    const fundTotals = new Map<number, Decimal>();
    for (const c of commitments) {
      if (c.status === 'active' || c.status === 'suspended') {
        fundTotals.set(
          c.fundId,
          (fundTotals.get(c.fundId) ?? new Decimal(0)).plus(c.commitmentAmount || 0),
        );
      }
    }

    let totalCommitted = new Decimal(0);
    let totalCalled = new Decimal(0);
    let totalPaidIn = new Decimal(0);
    let totalDistributed = new Decimal(0);
    let totalUnfunded = new Decimal(0);
    const byStatus: Record<string, { count: number; amount: string }> = {};

    const rows = commitments.map((c) => {
      const amt = cents(c.commitmentAmount);
      const called = cents(calledByCommitment.get(c.id) ?? 0);
      const paidIn = cents(paidByCommitment.get(c.id) ?? 0);
      const distributed = cents(distByCommitment.get(c.id) ?? 0);
      const unfunded = Decimal.max(cents(amt.minus(paidIn)), 0);
      const fundTotal = fundTotals.get(c.fundId) ?? new Decimal(0);
      const ownershipPct = fundTotal.gt(0) ? amt.dividedBy(fundTotal).times(100).toFixed(4) : '0.0000';

      totalCommitted = totalCommitted.plus(amt);
      totalCalled = totalCalled.plus(called);
      totalPaidIn = totalPaidIn.plus(paidIn);
      totalDistributed = totalDistributed.plus(distributed);
      totalUnfunded = totalUnfunded.plus(unfunded);

      if (!byStatus[c.status]) {
        byStatus[c.status] = { count: 0, amount: '0.00' };
      }
      byStatus[c.status].count += 1;
      byStatus[c.status].amount = cents(new Decimal(byStatus[c.status].amount).plus(amt)).toFixed(2);

      return {
        id: c.id,
        fundId: c.fundId,
        fundName: (c as any).fund?.name ?? '',
        fundCode: (c as any).fund?.code ?? '',
        investorId: c.investorEntityId,
        investorName: (c as any).investorEntity?.name ?? '',
        investorType: (c as any).investorEntity?.type ?? '',
        investorClass: (c as any).investorClass?.name ?? '',
        commitmentDate: day(c.commitmentDate),
        status: c.status,
        commitmentAmount: amt.toFixed(2),
        ownershipPercentage: ownershipPct,
        capitalCalled: called.toFixed(2),
        paidIn: paidIn.toFixed(2),
        distributed: distributed.toFixed(2),
        unfundedCommitment: unfunded.toFixed(2),
        calledPercentage: amt.gt(0) ? Number(paidIn.dividedBy(amt).times(100).toFixed(2)) : 0,
      };
    });

    return {
      filters: {
        fundId: filters.fundId ?? null,
        investorId: filters.investorId ?? null,
        status: filters.status ?? null,
        asOfDate: asOf,
      },
      summary: {
        commitmentCount: rows.length,
        totalCommitments: cents(totalCommitted).toFixed(2),
        totalCalled: cents(totalCalled).toFixed(2),
        totalPaidIn: cents(totalPaidIn).toFixed(2),
        totalDistributed: cents(totalDistributed).toFixed(2),
        totalUnfunded: cents(totalUnfunded).toFixed(2),
        byStatus,
      },
      commitments: rows,
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Real fund management fee calculations and investor fee charges summary.
   */
  async getFeeSummaryReport(
    fundId: number,
    filters: { startDate?: string; endDate?: string; feeType?: string } = {},
  ) {
    const fund = await Fund.findByPk(fundId, {
      include: [{ model: FundFamily, as: 'fundFamily' }],
    });
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    const start = parseDate(filters.startDate, 'startDate');
    const end = parseDate(filters.endDate, 'endDate');
    if (start && end && start > end) {
      throw new AppError('startDate must be on or before endDate', 400);
    }

    const where: Record<string, any> = { fundId };
    if (filters.feeType) where.feeType = filters.feeType;
    if (start && end) {
      where.periodEndDate = {
        [Op.between]: [new Date(`${start}T00:00:00.000Z`), new Date(`${end}T23:59:59.999Z`)],
      };
    } else if (start) {
      where.periodEndDate = { [Op.gte]: new Date(`${start}T00:00:00.000Z`) };
    } else if (end) {
      where.periodEndDate = { [Op.lte]: new Date(`${end}T23:59:59.999Z`) };
    }

    const calculations = await FeeCalculation.findAll({
      where,
      include: [
        {
          model: FeeCharge,
          as: 'charges',
          include: [{ model: InvestorEntity, as: 'investor', attributes: ['id', 'name'] }],
        },
      ],
      order: [['periodStartDate', 'DESC'], ['id', 'DESC']],
    });

    let totalGross = new Decimal(0);
    let totalNet = new Decimal(0);
    let totalPaid = new Decimal(0);
    let totalOutstanding = new Decimal(0);
    const byStatus: Record<string, { count: number; netAmount: string }> = {};
    const investorCharges: Array<{
      chargeId: number;
      feeCalculationId: number;
      investorId: number;
      investorName: string;
      feeType: string;
      periodStartDate: string;
      periodEndDate: string;
      chargeDate: string;
      chargeAmount: string;
      paidAmount: string;
      remainingAmount: string;
      status: string;
    }> = [];

    const calcRows = calculations.map((calc) => {
      const gross = cents(calc.grossFeeAmount);
      const net = cents(calc.netFeeAmount);
      const charges = ((calc as any).charges || []) as FeeCharge[];

      const calcPaid = calc.status === 'paid'
        ? net
        : cents(charges.reduce((s, ch) => s.plus(ch.paidAmount || 0), new Decimal(0)));
      const calcOutstanding = calc.status === 'reversed'
        ? new Decimal(0)
        : Decimal.max(cents(net.minus(calcPaid)), 0);

      if (calc.status !== 'reversed') {
        totalGross = totalGross.plus(gross);
        totalNet = totalNet.plus(net);
        totalPaid = totalPaid.plus(calcPaid);
        totalOutstanding = totalOutstanding.plus(calcOutstanding);
      }

      if (!byStatus[calc.status]) {
        byStatus[calc.status] = { count: 0, netAmount: '0.00' };
      }
      byStatus[calc.status].count += 1;
      byStatus[calc.status].netAmount = cents(new Decimal(byStatus[calc.status].netAmount).plus(net)).toFixed(2);

      for (const ch of charges) {
        investorCharges.push({
          chargeId: ch.id,
          feeCalculationId: calc.id,
          investorId: ch.investorEntityId,
          investorName: (ch as any).investor?.name ?? `Investor #${ch.investorEntityId}`,
          feeType: ch.feeType,
          periodStartDate: day(calc.periodStartDate),
          periodEndDate: day(calc.periodEndDate),
          chargeDate: day(ch.chargeDate),
          chargeAmount: cents(ch.chargeAmount).toFixed(2),
          paidAmount: cents(ch.paidAmount).toFixed(2),
          remainingAmount: cents(ch.remainingAmount).toFixed(2),
          status: ch.status,
        });
      }

      return {
        id: calc.id,
        feeType: calc.feeType,
        basis: calc.basis,
        basisAmount: cents(calc.basisAmount).toFixed(2),
        feeRate: new Decimal(calc.feeRate || 0).toFixed(4),
        periodStartDate: day(calc.periodStartDate),
        periodEndDate: day(calc.periodEndDate),
        calculationDate: day(calc.calculationDate),
        grossFeeAmount: gross.toFixed(2),
        netFeeAmount: net.toFixed(2),
        paidAmount: calcPaid.toFixed(2),
        outstandingAmount: calcOutstanding.toFixed(2),
        status: calc.status,
        description: calc.description || '',
        chargeCount: charges.length,
      };
    });

    return {
      fund: {
        id: fund.id,
        name: fund.name,
        code: fund.code,
        currency: fund.currency || 'USD',
      },
      filters: {
        fundId,
        startDate: start,
        endDate: end,
        feeType: filters.feeType ?? null,
      },
      summary: {
        calculationCount: calcRows.length,
        chargeCount: investorCharges.length,
        totalGrossFees: cents(totalGross).toFixed(2),
        totalNetFees: cents(totalNet).toFixed(2),
        totalPaidFees: cents(totalPaid).toFixed(2),
        totalOutstandingFees: cents(totalOutstanding).toFixed(2),
        byStatus,
      },
      calculations: calcRows,
      investorCharges,
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Generates a real CSV string for streaming downloads.
   */
  async exportReportCsv(
    reportType: string,
    params: {
      fundId?: number;
      investorId?: number;
      startDate?: string;
      endDate?: string;
      eventType?: string;
      status?: string;
      feeType?: string;
    },
  ): Promise<{ filename: string; csv: string }> {
    const normalized = reportType.replace(/_/g, '-').toLowerCase();

    switch (normalized) {
      case 'fund-performance': {
        if (!params.fundId) {
          throw new AppError('fundId query parameter is required for fund-performance export', 400);
        }
        const report = await this.getFundPerformanceReport(params.fundId, params.startDate, params.endDate);
        const headers = [
          'Fund',
          'Investor',
          'Class',
          'Commitment',
          'Ownership %',
          'Paid-In',
          'Unfunded',
          'Distributed',
          'Fees',
          'Ending NAV',
          'DPI',
          'RVPI',
          'TVPI',
          'IRR',
        ];
        const rows: unknown[][] = report.investorSchedule.map((r) => [
          report.fund.name,
          r.investorName,
          r.investorClass,
          r.commitmentAmount,
          r.ownershipPercentage,
          r.paidIn,
          r.unfunded,
          r.distributed,
          r.fees,
          r.endingNav,
          r.dpi ?? '',
          r.rvpi ?? '',
          r.tvpi ?? '',
          r.irr !== null ? `${(r.irr * 100).toFixed(2)}%` : '',
        ]);
        rows.push([
          report.fund.name,
          'FUND TOTAL',
          '',
          report.fundMetrics.totalCommitments,
          '100.0000',
          report.fundMetrics.paidIn,
          report.fundMetrics.unfunded,
          report.fundMetrics.distributed,
          '',
          report.fundMetrics.estimatedNav,
          report.fundMetrics.dpi ?? '',
          report.fundMetrics.rvpi ?? '',
          report.fundMetrics.tvpi ?? '',
          report.fundMetrics.irr !== null ? `${(report.fundMetrics.irr * 100).toFixed(2)}%` : '',
        ]);
        return { filename: `fund-performance-${report.fund.code}.csv`, csv: toCsv(headers, rows) };
      }

      case 'capital-activities':
      case 'capital-activity': {
        const report = await this.getCapitalActivityReport({
          fundId: params.fundId,
          startDate: params.startDate,
          endDate: params.endDate,
          eventType: params.eventType,
        });
        const headers = [
          'Event Number',
          'Fund',
          'Event Type',
          'Event Date',
          'Due Date',
          'Description',
          'Status',
          'Total Amount',
          'Paid Amount',
          'Outstanding Amount',
          'Allocations',
        ];
        const rows = report.activities.map((a) => [
          a.eventNumber,
          a.fundName,
          a.eventType,
          a.eventDate,
          a.dueDate ?? '',
          a.description,
          a.status,
          a.totalAmount,
          a.paidAmount,
          a.outstandingAmount,
          a.allocationCount,
        ]);
        return { filename: 'capital-activities.csv', csv: toCsv(headers, rows) };
      }

      case 'commitments': {
        const report = await this.getCommitmentReport({
          fundId: params.fundId,
          investorId: params.investorId,
          status: params.status,
          asOfDate: params.endDate,
        });
        const headers = [
          'Fund',
          'Investor',
          'Class',
          'Commitment Date',
          'Status',
          'Commitment Amount',
          'Ownership %',
          'Capital Called',
          'Paid-In',
          'Distributed',
          'Unfunded Commitment',
          'Called %',
        ];
        const rows = report.commitments.map((c) => [
          c.fundName,
          c.investorName,
          c.investorClass,
          c.commitmentDate,
          c.status,
          c.commitmentAmount,
          c.ownershipPercentage,
          c.capitalCalled,
          c.paidIn,
          c.distributed,
          c.unfundedCommitment,
          `${c.calledPercentage}%`,
        ]);
        return { filename: 'commitments.csv', csv: toCsv(headers, rows) };
      }

      case 'fees':
      case 'fee-calculations': {
        if (!params.fundId) {
          throw new AppError('fundId query parameter is required for fees export', 400);
        }
        const report = await this.getFeeSummaryReport(params.fundId, {
          startDate: params.startDate,
          endDate: params.endDate,
          feeType: params.feeType,
        });
        const headers = [
          'Fund',
          'Fee Type',
          'Basis',
          'Period Start',
          'Period End',
          'Basis Amount',
          'Rate',
          'Gross Fee',
          'Net Fee',
          'Paid Amount',
          'Outstanding Amount',
          'Status',
          'Description',
        ];
        const rows = report.calculations.map((f) => [
          report.fund.name,
          f.feeType,
          f.basis,
          f.periodStartDate,
          f.periodEndDate,
          f.basisAmount,
          f.feeRate,
          f.grossFeeAmount,
          f.netFeeAmount,
          f.paidAmount,
          f.outstandingAmount,
          f.status,
          f.description,
        ]);
        return { filename: `fees-${report.fund.code}.csv`, csv: toCsv(headers, rows) };
      }

      case 'capital-accounts': {
        if (!params.fundId) {
          throw new AppError('fundId query parameter is required for capital-accounts export', 400);
        }
        const report = await capitalAccountService.getFundCapitalAccounts(
          params.fundId,
          params.startDate,
          params.endDate,
        );
        return {
          filename: `capital-accounts-${report.fund.code}.csv`,
          csv: capitalAccountService.formatFundStatementsCsv(report),
        };
      }

      default:
        throw new AppError(
          `Unsupported report type: ${reportType}. Supported types: fund-performance, capital-activities, commitments, fees, capital-accounts`,
          400,
        );
    }
  }

  /**
   * Investor portfolio summary across all active commitments.
   */
  async getInvestorPortfolioReport(investorId: number, asOfDate?: string) {
    const investor = await InvestorEntity.findByPk(investorId);
    if (!investor) {
      throw new AppError('Investor not found', 404);
    }

    const asOf = parseDate(asOfDate, 'asOfDate') ?? new Date().toISOString().slice(0, 10);
    const commitments = await Commitment.findAll({
      where: { investorEntityId: investorId, status: { [Op.in]: ['active', 'suspended'] } },
      include: [{ model: Fund, as: 'fund' }],
    });

    const fundIds = [...new Set(commitments.map((c) => c.fundId))];
    const statements = await Promise.all(
      fundIds.map((fundId) => capitalAccountService.getInvestorStatement(fundId, investorId, undefined, asOf)),
    );

    const sum = (fn: (s: (typeof statements)[number]) => string) =>
      cents(statements.reduce((acc, s) => acc.plus(fn(s)), new Decimal(0)));

    const totalCommitted = sum((s) => s.ownership.commitmentAmount);
    const totalPaidIn = sum((s) => s.endingPosition.cumulativePaidIn);
    const totalDistributed = sum((s) => s.endingPosition.cumulativeDistributions);
    const totalUnfunded = sum((s) => s.endingPosition.unfundedCommitment);
    const totalNav = sum((s) => s.endingPosition.endingCapitalAccount);

    return {
      investor: {
        id: investor.id,
        name: investor.name,
        legalName: investor.legalName,
        type: investor.type,
      },
      asOfDate: asOf,
      overallMetrics: {
        totalCommitments: totalCommitted.toFixed(2),
        totalPaidIn: totalPaidIn.toFixed(2),
        totalDistributed: totalDistributed.toFixed(2),
        totalUnfunded: totalUnfunded.toFixed(2),
        totalNav: totalNav.toFixed(2),
        dpi: ratio(totalDistributed, totalPaidIn),
        rvpi: ratio(totalNav, totalPaidIn),
        tvpi: ratio(totalDistributed.plus(totalNav), totalPaidIn),
      },
      positions: statements,
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Fund family consolidation report using live fund metrics.
   */
  async getFundFamilyReport(fundFamilyId: number, asOfDate?: string) {
    const family = await FundFamily.findByPk(fundFamilyId, {
      include: [{ model: Fund, as: 'funds' }],
    });
    if (!family) {
      throw new AppError('Fund family not found', 404);
    }

    const asOf = parseDate(asOfDate, 'asOfDate') ?? new Date().toISOString().slice(0, 10);
    const funds = ((family as any).funds || []) as Fund[];
    const fundReports = await Promise.all(
      funds.map((f) => this.getFundPerformanceReport(f.id, undefined, asOf)),
    );

    const sumMetric = (fn: (r: (typeof fundReports)[number]) => string) =>
      cents(fundReports.reduce((acc, r) => acc.plus(fn(r)), new Decimal(0)));

    const totalCommitments = sumMetric((r) => r.fundMetrics.totalCommitments);
    const totalCalled = sumMetric((r) => r.fundMetrics.totalCalled);
    const totalPaidIn = sumMetric((r) => r.fundMetrics.paidIn);
    const totalDistributed = sumMetric((r) => r.fundMetrics.distributed);
    const totalNav = sumMetric((r) => r.fundMetrics.estimatedNav);

    return {
      fundFamily: {
        id: family.id,
        name: family.name,
        code: family.code,
        description: family.description,
      },
      asOfDate: asOf,
      consolidatedMetrics: {
        totalCommitments: totalCommitments.toFixed(2),
        totalCalled: totalCalled.toFixed(2),
        totalPaidIn: totalPaidIn.toFixed(2),
        totalDistributed: totalDistributed.toFixed(2),
        totalNav: totalNav.toFixed(2),
        dpi: ratio(totalDistributed, totalPaidIn),
        rvpi: ratio(totalNav, totalPaidIn),
        tvpi: ratio(totalDistributed.plus(totalNav), totalPaidIn),
      },
      fundReports,
      fundCount: fundReports.length,
      generatedAt: new Date().toISOString(),
    };
  }

  /** Helper exposing portfolio as-of for controllers that need it. */
  async getPortfolioAsOf(fundId: number, asOf: string) {
    return portfolioService.portfolioAsOf(fundId, asOf);
  }
}

export default new ReportingService();
