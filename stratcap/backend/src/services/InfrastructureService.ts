import { Decimal } from 'decimal.js';
import Fund from '../models/Fund';
import InfrastructureAsset, {
  INFRASTRUCTURE_SECTORS,
  INFRASTRUCTURE_STATUSES,
} from '../models/InfrastructureAsset';
import { GeneralLedgerService } from './GeneralLedgerService';
import { AppError } from '../middleware/errorHandler';

export interface AssetMetricsInput {
  acquisitionCost: string | number | Decimal;
  currentValuation: string | number | Decimal;
  ownershipPercentage?: string | number | Decimal;
  annualRevenue: string | number | Decimal;
  annualOpex: string | number | Decimal;
  annualCapex: string | number | Decimal;
  annualDebtService: string | number | Decimal;
}

export interface AssetMetricsResult {
  ebitda: string;
  ebitdaMargin: string;
  freeCashFlow: string;
  cashYieldOnCost: string;
  cashYieldOnNav: string;
  dscr: string | null;
  moic: string;
  attributableValuation: string;
  attributableEbitda: string;
  attributableFreeCashFlow: string;
}

export interface ProjectionOptions {
  horizonYears?: number;
  inflationRate?: string | number;
  discountRate?: string | number;
  terminalGrowthRate?: string | number;
  exitMultiple?: string | number;
}

export interface ProjectionYearRow {
  year: number;
  revenue: string;
  opex: string;
  ebitda: string;
  capex: string;
  debtService: string;
  freeCashFlow: string;
  discountFactor: string;
  presentValue: string;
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

/**
 * Pure Decimal infrastructure operating & valuation metrics calculator.
 */
export function computeAssetMetrics(input: AssetMetricsInput): AssetMetricsResult {
  const cost = dec(input.acquisitionCost);
  const val = dec(input.currentValuation);
  const ownership = dec(input.ownershipPercentage, '1');
  const revenue = dec(input.annualRevenue);
  const opex = dec(input.annualOpex);
  const capex = dec(input.annualCapex);
  const debtService = dec(input.annualDebtService);

  const ebitda = revenue.minus(opex);
  const ebitdaMargin = revenue.gt(0) ? ebitda.div(revenue) : new Decimal(0);
  const freeCashFlow = ebitda.minus(capex).minus(debtService);
  const cashYieldOnCost = cost.gt(0) ? freeCashFlow.div(cost) : new Decimal(0);
  const cashYieldOnNav = val.gt(0) ? freeCashFlow.div(val) : new Decimal(0);
  const dscr = debtService.gt(0) ? ebitda.div(debtService) : null;
  const moic = cost.gt(0) ? val.div(cost) : new Decimal(0);

  return {
    ebitda: ebitda.toFixed(2),
    ebitdaMargin: ebitdaMargin.toFixed(4),
    freeCashFlow: freeCashFlow.toFixed(2),
    cashYieldOnCost: cashYieldOnCost.toFixed(4),
    cashYieldOnNav: cashYieldOnNav.toFixed(4),
    dscr: dscr ? dscr.toFixed(2) : null,
    moic: moic.toFixed(4),
    attributableValuation: val.times(ownership).toDecimalPlaces(2).toFixed(2),
    attributableEbitda: ebitda.times(ownership).toDecimalPlaces(2).toFixed(2),
    attributableFreeCashFlow: freeCashFlow.times(ownership).toDecimalPlaces(2).toFixed(2),
  };
}

/**
 * Pure Decimal multi-year inflation-adjusted DCF cash-flow projection.
 */
export function projectInflationAdjustedCashFlows(
  asset: {
    annualRevenue: string | number;
    annualOpex: string | number;
    annualCapex: string | number;
    annualDebtService: string | number;
    ownershipPercentage?: string | number;
    inflationLinked?: boolean;
  },
  options: ProjectionOptions = {}
) {
  const horizonYears = Math.min(30, Math.max(1, Number(options.horizonYears ?? 10)));
  const inflation = dec(options.inflationRate ?? 0.025);
  const discountRate = dec(options.discountRate ?? 0.08);
  const terminalGrowth = dec(options.terminalGrowthRate ?? 0.02);
  if (discountRate.lte(0)) {
    throw new AppError('discountRate must be greater than zero', 400);
  }
  if (!options.exitMultiple && discountRate.lte(terminalGrowth)) {
    throw new AppError('discountRate must exceed terminalGrowthRate when exitMultiple is omitted', 400);
  }

  const baseRev = dec(asset.annualRevenue);
  const baseOpex = dec(asset.annualOpex);
  const baseCapex = dec(asset.annualCapex);
  const debtService = dec(asset.annualDebtService);
  const ownership = dec(asset.ownershipPercentage, '1');
  const revFactorPerYear = asset.inflationLinked !== false ? inflation.plus(1) : new Decimal(1);
  const opexFactorPerYear = inflation.plus(1);

  const schedule: ProjectionYearRow[] = [];
  let pvSum = new Decimal(0);
  let lastEbitda = new Decimal(0);
  let lastFcf = new Decimal(0);

  for (let yr = 1; yr <= horizonYears; yr++) {
    const rev = baseRev.times(revFactorPerYear.pow(yr)).toDecimalPlaces(2);
    const opex = baseOpex.times(opexFactorPerYear.pow(yr)).toDecimalPlaces(2);
    const ebitda = rev.minus(opex);
    const capex = baseCapex.times(opexFactorPerYear.pow(yr)).toDecimalPlaces(2);
    const fcf = ebitda.minus(capex).minus(debtService);
    const df = discountRate.plus(1).pow(yr);
    const pv = fcf.div(df).toDecimalPlaces(2);

    pvSum = pvSum.plus(pv);
    lastEbitda = ebitda;
    lastFcf = fcf;

    schedule.push({
      year: yr,
      revenue: rev.toFixed(2),
      opex: opex.toFixed(2),
      ebitda: ebitda.toFixed(2),
      capex: capex.toFixed(2),
      debtService: debtService.toFixed(2),
      freeCashFlow: fcf.toFixed(2),
      discountFactor: df.toFixed(6),
      presentValue: pv.toFixed(2),
    });
  }

  const exitMultiple = options.exitMultiple !== undefined ? dec(options.exitMultiple) : null;
  const terminalValue = exitMultiple
    ? lastEbitda.times(exitMultiple)
    : lastFcf.times(terminalGrowth.plus(1)).div(discountRate.minus(terminalGrowth));
  const terminalDf = discountRate.plus(1).pow(horizonYears);
  const pvTerminalValue = terminalValue.div(terminalDf).toDecimalPlaces(2);
  const enterpriseNpv = pvSum.plus(pvTerminalValue).toDecimalPlaces(2);

  return {
    assumptions: {
      horizonYears,
      inflationRate: inflation.toFixed(4),
      discountRate: discountRate.toFixed(4),
      terminalGrowthRate: terminalGrowth.toFixed(4),
      exitMultiple: exitMultiple ? exitMultiple.toFixed(2) : null,
      inflationLinked: asset.inflationLinked !== false,
    },
    schedule,
    pvCashFlows: pvSum.toFixed(2),
    pvTerminalValue: pvTerminalValue.toFixed(2),
    enterpriseNpv: enterpriseNpv.toFixed(2),
    attributableNpv: enterpriseNpv.times(ownership).toDecimalPlaces(2).toFixed(2),
  };
}

class InfrastructureService {
  private glService = new GeneralLedgerService();

  private enrichAsset(asset: InfrastructureAsset) {
    const plain = asset.toJSON() as any;
    return {
      ...plain,
      metrics: computeAssetMetrics({
        acquisitionCost: asset.acquisitionCost,
        currentValuation: asset.currentValuation,
        ownershipPercentage: asset.ownershipPercentage,
        annualRevenue: asset.annualRevenue,
        annualOpex: asset.annualOpex,
        annualCapex: asset.annualCapex,
        annualDebtService: asset.annualDebtService,
      }),
    };
  }

  async createAsset(payload: Record<string, any>) {
    const fundId = Number(payload.fundId);
    if (!Number.isInteger(fundId) || fundId <= 0) {
      throw new AppError('Valid fundId is required', 400);
    }
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    if (!payload.assetCode || !payload.name || !payload.acquisitionDate) {
      throw new AppError('assetCode, name, and acquisitionDate are required', 400);
    }

    const sector = payload.sector || 'renewable_energy';
    if (!(INFRASTRUCTURE_SECTORS as readonly string[]).includes(sector)) {
      throw new AppError(`Invalid sector "${sector}"`, 400);
    }
    const status = payload.status || 'operational';
    if (!(INFRASTRUCTURE_STATUSES as readonly string[]).includes(status)) {
      throw new AppError(`Invalid status "${status}"`, 400);
    }

    const cost = dec(payload.acquisitionCost);
    if (cost.lte(0)) {
      throw new AppError('acquisitionCost must be greater than zero', 400);
    }
    const valuation = dec(payload.currentValuation ?? payload.acquisitionCost);

    const existing = await InfrastructureAsset.findOne({
      where: { fundId, assetCode: String(payload.assetCode).trim() },
    });
    if (existing) {
      throw new AppError(`Asset code "${payload.assetCode}" already exists for this fund`, 409);
    }

    const created = await InfrastructureAsset.create({
      fundId,
      assetCode: String(payload.assetCode).trim(),
      name: String(payload.name).trim(),
      sector,
      country: String(payload.country || 'US').trim().toUpperCase(),
      currency: String(payload.currency || fund.currency || 'USD').trim().toUpperCase(),
      acquisitionDate: payload.acquisitionDate,
      concessionExpiryDate: payload.concessionExpiryDate || null,
      ownershipPercentage: dec(payload.ownershipPercentage ?? 1).toFixed(4),
      acquisitionCost: cost.toFixed(2),
      currentValuation: valuation.toFixed(2),
      annualRevenue: dec(payload.annualRevenue).toFixed(2),
      annualOpex: dec(payload.annualOpex).toFixed(2),
      annualCapex: dec(payload.annualCapex).toFixed(2),
      annualDebtService: dec(payload.annualDebtService).toFixed(2),
      inflationLinked: payload.inflationLinked !== false,
      inflationIndex: payload.inflationIndex || 'CPI',
      capacityMw:
        payload.capacityMw !== undefined && payload.capacityMw !== null && payload.capacityMw !== ''
          ? dec(payload.capacityMw).toFixed(2)
          : null,
      availabilityRate:
        payload.availabilityRate !== undefined && payload.availabilityRate !== null && payload.availabilityRate !== ''
          ? dec(payload.availabilityRate).toFixed(4)
          : null,
      contractedRevenuePct:
        payload.contractedRevenuePct !== undefined && payload.contractedRevenuePct !== null && payload.contractedRevenuePct !== ''
          ? dec(payload.contractedRevenuePct).toFixed(4)
          : null,
      esgMetrics: payload.esgMetrics || null,
      status,
      notes: payload.notes || null,
    });

    return this.enrichAsset(created);
  }

  async listAssets(filters?: { fundId?: number; sector?: string; status?: string }) {
    const where: Record<string, any> = {};
    if (filters?.fundId) where.fundId = filters.fundId;
    if (filters?.sector) where.sector = filters.sector;
    if (filters?.status) where.status = filters.status;
    const rows = await InfrastructureAsset.findAll({
      where,
      include: [{ model: Fund, as: 'fund', attributes: ['id', 'name', 'code', 'currency'] }],
      order: [['id', 'ASC']],
    });
    return rows.map((r) => this.enrichAsset(r));
  }

  async getAssetById(id: number) {
    const asset = await InfrastructureAsset.findByPk(id, {
      include: [{ model: Fund, as: 'fund', attributes: ['id', 'name', 'code', 'currency'] }],
    });
    if (!asset) {
      throw new AppError('Infrastructure asset not found', 404);
    }
    return this.enrichAsset(asset);
  }

  async updateAsset(id: number, updates: Record<string, any>) {
    const asset = await InfrastructureAsset.findByPk(id);
    if (!asset) {
      throw new AppError('Infrastructure asset not found', 404);
    }

    const patch: Record<string, any> = {};
    if (updates.name !== undefined) patch.name = String(updates.name).trim();
    if (updates.sector !== undefined) {
      if (!(INFRASTRUCTURE_SECTORS as readonly string[]).includes(updates.sector)) {
        throw new AppError(`Invalid sector "${updates.sector}"`, 400);
      }
      patch.sector = updates.sector;
    }
    if (updates.status !== undefined) {
      if (!(INFRASTRUCTURE_STATUSES as readonly string[]).includes(updates.status)) {
        throw new AppError(`Invalid status "${updates.status}"`, 400);
      }
      patch.status = updates.status;
    }
    for (const f of ['currentValuation', 'annualRevenue', 'annualOpex', 'annualCapex', 'annualDebtService'] as const) {
      if (updates[f] !== undefined) patch[f] = dec(updates[f]).toFixed(2);
    }
    if (updates.ownershipPercentage !== undefined) patch.ownershipPercentage = dec(updates.ownershipPercentage).toFixed(4);
    if (updates.esgMetrics !== undefined) patch.esgMetrics = updates.esgMetrics;
    if (updates.notes !== undefined) patch.notes = updates.notes;

    await asset.update(patch);
    return this.getAssetById(id);
  }

  async projectAsset(id: number, options: ProjectionOptions) {
    const asset = await InfrastructureAsset.findByPk(id);
    if (!asset) {
      throw new AppError('Infrastructure asset not found', 404);
    }
    return {
      assetId: asset.id,
      assetCode: asset.assetCode,
      name: asset.name,
      currency: asset.currency,
      ...projectInflationAdjustedCashFlows(asset, options),
    };
  }

  async recordCashFlowDistribution(
    id: number,
    input: { amount: string | number; distributionDate: string; periodLabel?: string; userId?: number }
  ) {
    const amount = dec(input.amount);
    if (amount.lte(0)) {
      throw new AppError('Cash flow amount must be greater than zero', 400);
    }
    const asset = await InfrastructureAsset.findByPk(id);
    if (!asset) {
      throw new AppError('Infrastructure asset not found', 404);
    }
    const entry = await this.glService.safePostOperationalEvent({
      eventType: 'infrastructure_cashflow',
      fundId: asset.fundId,
      amount: amount.toFixed(2),
      currency: asset.currency,
      entryDate: new Date(input.distributionDate),
      reference: `${asset.assetCode}-CF-${new Date(input.distributionDate).toISOString().split('T')[0]}`,
      description: `Infrastructure cash flow distribution from ${asset.name}${input.periodLabel ? ` (${input.periodLabel})` : ''}`,
      userId: input.userId,
      sourceId: String(asset.id),
      breakdown: { assetCode: asset.assetCode, periodLabel: input.periodLabel },
    });

    return {
      asset: this.enrichAsset(asset),
      cashFlow: {
        amount: amount.toFixed(2),
        currency: asset.currency,
        distributionDate: input.distributionDate,
        periodLabel: input.periodLabel || null,
      },
      journalEntryId: entry?.id ?? null,
    };
  }

  async getFundPortfolioSummary(fundId: number) {
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }
    const assets = await InfrastructureAsset.findAll({ where: { fundId } });

    let totalCost = new Decimal(0);
    let totalAttributableValuation = new Decimal(0);
    let totalAttributableEbitda = new Decimal(0);
    let totalAttributableFcf = new Decimal(0);
    let totalCapacityMw = new Decimal(0);
    const bySector: Record<string, { count: number; valuation: string }> = {};

    for (const asset of assets) {
      const m = computeAssetMetrics(asset);
      const ownership = new Decimal(asset.ownershipPercentage || 1);
      totalCost = totalCost.plus(new Decimal(asset.acquisitionCost || 0).times(ownership));
      totalAttributableValuation = totalAttributableValuation.plus(m.attributableValuation);
      totalAttributableEbitda = totalAttributableEbitda.plus(m.attributableEbitda);
      totalAttributableFcf = totalAttributableFcf.plus(m.attributableFreeCashFlow);
      if (asset.capacityMw) totalCapacityMw = totalCapacityMw.plus(asset.capacityMw);

      const prev = bySector[asset.sector] || { count: 0, valuation: '0.00' };
      bySector[asset.sector] = {
        count: prev.count + 1,
        valuation: new Decimal(prev.valuation).plus(m.attributableValuation).toFixed(2),
      };
    }

    const cashYieldOnCost = totalCost.gt(0) ? totalAttributableFcf.div(totalCost).toFixed(4) : '0.0000';
    const weightedMoic = totalCost.gt(0) ? totalAttributableValuation.div(totalCost).toFixed(4) : '0.0000';

    return {
      fundId: fund.id,
      fundName: fund.name,
      currency: fund.currency || 'USD',
      assetCount: assets.length,
      totalAttributableCost: totalCost.toDecimalPlaces(2).toFixed(2),
      totalAttributableValuation: totalAttributableValuation.toFixed(2),
      totalAttributableEbitda: totalAttributableEbitda.toFixed(2),
      totalAttributableFreeCashFlow: totalAttributableFcf.toFixed(2),
      cashYieldOnCost,
      weightedMoic,
      totalCapacityMw: totalCapacityMw.toFixed(2),
      bySector,
    };
  }
}

export default new InfrastructureService();
export { InfrastructureService };
