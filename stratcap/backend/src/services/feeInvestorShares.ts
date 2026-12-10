import { Decimal } from 'decimal.js';
import { Op, Transaction as DbTransaction } from 'sequelize';
import Commitment from '../models/Commitment';
import CapitalActivity from '../models/CapitalActivity';
import CapitalAllocation from '../models/CapitalAllocation';
import FeeCalculation from '../models/FeeCalculation';
import FeeCharge from '../models/FeeCharge';
import Fund from '../models/Fund';
import InvestorClass from '../models/InvestorClass';
import InvestorEntity from '../models/InvestorEntity';
import { AppError } from '../middleware/errorHandler';
import {
  CommitmentFeeOverrides,
  EffectiveFeeRate,
  FeeAdjustment,
  FeeBasisType,
  FeeSegment,
  RateSource,
  daysInclusive,
  effectiveFeeRate,
  isoDay,
  segmentFee,
  splitToCents,
} from './feeTerms';

/**
 * Each investor's share of a management fee, kept as one FeeCharge row per commitment.
 *
 * An investor is charged by its part of the basis: its commitment when the fee is on committed
 * capital, its paid-in capital when the fee is on invested capital, NAV or a custom amount.
 * Effective rates follow: commitment side letter > investor class (when differing from fund) > fund.
 * The fund's net fee is shared out to the cent, so the rows always add up to the fee.
 */

export interface Weight {
  commitment: Commitment;
  weight: Decimal;
  kind: 'commitment' | 'paid_in';
}

export interface InvestorSegmentFee {
  commitment: Commitment;
  weight: Decimal;
  totalWeight: Decimal;
  kind: 'commitment' | 'paid_in';
  commitmentBasis: Decimal;
  standardFee: Decimal;
  actualFee: Decimal;
  effective: EffectiveFeeRate;
}

export interface SegmentInvestorCalculation {
  hasOverrides: boolean;
  standardTotal: Decimal;
  actualTotal: Decimal;
  items: InvestorSegmentFee[];
}

const SOURCE_RANK: Record<RateSource, number> = {
  fund: 0,
  investor_class: 1,
  side_letter: 2,
};

const higherSource = (a: RateSource, b: RateSource): RateSource =>
  SOURCE_RANK[b] > SOURCE_RANK[a] ? b : a;

const endOfDay = (day: string) => new Date(`${day}T23:59:59.999Z`);

/** What each commitment counts for in the basis on a date. */
export async function investorWeights(
  fundId: number,
  basisType: FeeBasisType | string,
  asOf: string,
  transaction?: DbTransaction,
): Promise<Weight[]> {
  const commitments = await Commitment.findAll({
    where: { fundId, commitmentDate: { [Op.lte]: endOfDay(asOf) }, status: { [Op.in]: ['active', 'suspended'] } },
    include: [
      { model: InvestorEntity, as: 'investorEntity' },
      { model: InvestorClass, as: 'investorClass' },
    ],
    order: [['id', 'ASC']],
    transaction,
  });
  const byCommitment = (): Weight[] =>
    commitments.map((commitment) => ({ commitment, weight: new Decimal(commitment.commitmentAmount), kind: 'commitment' }));
  if (basisType === 'commitments' || commitments.length === 0) return byCommitment();

  // Paid-in capital through the date, from the same calls the fund's cash flows count.
  const paid = await CapitalAllocation.findAll({
    where: { commitmentId: { [Op.in]: commitments.map((c) => c.id) } },
    include: [{
      model: CapitalActivity,
      as: 'capitalActivity',
      attributes: [],
      required: true,
      where: { eventType: 'capital_call', status: { [Op.in]: ['approved', 'completed'] }, eventDate: { [Op.lte]: endOfDay(asOf) } },
    }],
    transaction,
  });
  const paidIn = new Map<number, Decimal>();
  for (const allocation of paid) {
    paidIn.set(allocation.commitmentId, (paidIn.get(allocation.commitmentId) ?? new Decimal(0)).plus(allocation.paidAmount || 0));
  }
  const total = [...paidIn.values()].reduce((sum, value) => sum.plus(value), new Decimal(0));
  // Before any capital is paid in there is nothing to share by, so commitments stand in.
  if (total.isZero()) return byCommitment();
  return commitments.map((commitment) => ({ commitment, weight: paidIn.get(commitment.id) ?? new Decimal(0), kind: 'paid_in' }));
}

/**
 * Evaluates a fee segment across all eligible commitments using each commitment's effective rate.
 * When no commitment differs from the fund's standard rate, `hasOverrides` is false and `actualTotal`
 * equals `standardTotal` identically.
 */
export async function computeSegmentInvestorFees(
  fund: Fund,
  segment: FeeSegment,
  basisAmount: Decimal,
  transaction?: DbTransaction,
): Promise<SegmentInvestorCalculation> {
  const standardTotal = segmentFee(basisAmount, segment.rate, segment.days);
  const weights = await investorWeights(fund.id, segment.basisType, segment.endDate, transaction);
  const totalWeight = weights.reduce((sum, row) => sum.plus(row.weight), new Decimal(0));
  if (weights.length === 0 || totalWeight.isZero()) {
    return { hasOverrides: false, standardTotal, actualTotal: standardTotal, items: [] };
  }

  const items: InvestorSegmentFee[] = [];
  let hasOverrides = false;
  for (const { commitment, weight, kind } of weights) {
    const effective = effectiveFeeRate(
      fund,
      commitment.investorClass,
      commitment.feeOverrides as CommitmentFeeOverrides | undefined,
      segment.phase,
    );
    if (weight.gt(0) && effective.differsFromFund) {
      hasOverrides = true;
    }
    const commitmentBasis = basisAmount.times(weight).dividedBy(totalWeight);
    const standardFee = segmentFee(commitmentBasis, segment.rate, segment.days);
    const actualFee = segmentFee(commitmentBasis, effective.effectiveRate, segment.days);
    items.push({
      commitment,
      weight,
      totalWeight,
      kind,
      commitmentBasis,
      standardFee,
      actualFee,
      effective,
    });
  }

  const actualTotal = hasOverrides
    ? items.reduce((sum, item) => sum.plus(item.actualFee), new Decimal(0))
    : standardTotal;

  return { hasOverrides, standardTotal, actualTotal, items };
}

interface StoredSegment {
  phase?: 'investment_period' | 'post_investment_period';
  startDate?: string;
  endDate: string;
  days?: number;
  basisType: string;
  rate?: string;
  basisAmount?: string;
  fee: string;
}

/**
 * Replaces the fee's investor rows with a fresh split of its net amount. Only for a fee that is
 * not billed yet: once a row sits on a capital call it is not recomputed.
 */
export async function rebuildFeeCharges(calculation: FeeCalculation, transaction?: DbTransaction): Promise<FeeCharge[]> {
  if (calculation.feeType !== 'management') return [];
  const existing = await FeeCharge.findAll({ where: { feeCalculationId: calculation.id }, transaction });
  if (existing.some((charge) => charge.capitalAllocationId)) {
    throw new AppError(`Fee calculation ${calculation.id} is billed in a capital call; its investor amounts are fixed`, 409);
  }

  const fund = await Fund.findByPk(calculation.fundId, { transaction });
  const fallbackDays = daysInclusive(isoDay(calculation.periodStartDate), isoDay(calculation.periodEndDate));
  const segments: StoredSegment[] = calculation.metadata?.segments?.length
    ? calculation.metadata.segments
    : [{
        phase: 'investment_period',
        startDate: isoDay(calculation.periodStartDate),
        endDate: isoDay(calculation.periodEndDate),
        days: fallbackDays,
        basisType: calculation.basis,
        rate: calculation.feeRate,
        basisAmount: calculation.basisAmount,
        fee: new Decimal(calculation.grossFeeAmount).toString(),
      }];

  interface InvestorAccumulator {
    commitment: Commitment;
    gross: Decimal;
    standardGross: Decimal;
    weightedRateNum: Decimal;
    weightedRateDen: Decimal;
    source: RateSource;
    adjustments: FeeAdjustment[];
    adjustmentKeys: Set<string>;
    basis: Array<Record<string, string>>;
  }

  const rows = new Map<number, InvestorAccumulator>();
  let anyOverrides = Boolean(calculation.metadata?.hasOverrides);

  for (const segment of segments) {
    const weights = await investorWeights(calculation.fundId, segment.basisType, segment.endDate, transaction);
    const total = weights.reduce((sum, row) => sum.plus(row.weight), new Decimal(0));
    if (total.isZero()) continue;

    const phase: FeeSegment['phase'] = segment.phase ?? 'investment_period';
    const segDays = segment.days ?? fallbackDays;
    const segBasis = new Decimal(segment.basisAmount ?? calculation.basisAmount);
    const segFundRate = segment.rate ?? fund?.managementFeeRate ?? calculation.feeRate;

    const evaluated = weights.map((w) => ({
      ...w,
      effective: fund
        ? effectiveFeeRate(
            fund,
            w.commitment.investorClass,
            w.commitment.feeOverrides as CommitmentFeeOverrides | undefined,
            phase,
          )
        : null,
    }));
    const segmentHasOverrides = anyOverrides || evaluated.some((e) => e.weight.gt(0) && Boolean(e.effective?.differsFromFund));
    if (segmentHasOverrides) anyOverrides = true;

    for (const { commitment, weight, kind, effective } of evaluated) {
      const row: InvestorAccumulator = rows.get(commitment.id) ?? {
        commitment,
        gross: new Decimal(0),
        standardGross: new Decimal(0),
        weightedRateNum: new Decimal(0),
        weightedRateDen: new Decimal(0),
        source: 'fund',
        adjustments: [],
        adjustmentKeys: new Set<string>(),
        basis: [],
      };

      const commitmentBasis = segBasis.times(weight).dividedBy(total);
      const effRate = effective ? effective.effectiveRate : new Decimal(segFundRate);
      if (segmentHasOverrides && effective) {
        row.standardGross = row.standardGross.plus(segmentFee(commitmentBasis, segFundRate, segDays));
        row.gross = row.gross.plus(segmentFee(commitmentBasis, effRate, segDays));
        row.source = higherSource(row.source, effective.source);
        for (const adj of effective.adjustments) {
          const key = `${adj.kind}:${adj.label}`;
          if (!row.adjustmentKeys.has(key)) {
            row.adjustmentKeys.add(key);
            row.adjustments.push(adj);
          }
        }
      } else {
        const shareFee = new Decimal(segment.fee).times(weight).dividedBy(total);
        row.standardGross = row.standardGross.plus(shareFee);
        row.gross = row.gross.plus(shareFee);
      }

      const rateWeight = commitmentBasis.times(segDays);
      row.weightedRateNum = row.weightedRateNum.plus(effRate.times(rateWeight));
      row.weightedRateDen = row.weightedRateDen.plus(rateWeight);
      row.basis.push({
        phase,
        asOf: segment.endDate,
        basisType: segment.basisType,
        sharedBy: kind,
        weight: weight.toFixed(2),
        totalWeight: total.toFixed(2),
        share: weight.dividedBy(total).toFixed(8),
        effectiveRate: effRate.toDecimalPlaces(6).toString(),
      });
      rows.set(commitment.id, row);
    }
  }

  const list = [...rows.values()];
  const grossTotal = list.reduce((sum, row) => sum.plus(row.gross), new Decimal(0));
  const net = new Decimal(calculation.netFeeAmount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  await FeeCharge.destroy({ where: { feeCalculationId: calculation.id }, transaction });

  // Record fully waived investors in calculation metadata so the UI can show them without creating $0 billable rows.
  const waivedInvestors = list
    .filter((row) => row.gross.isZero() && row.standardGross.gt(0))
    .map((row) => ({
      commitmentId: row.commitment.id,
      investorEntityId: row.commitment.investorEntityId,
      investorName: row.commitment.investorEntity?.name || `Investor ${row.commitment.investorEntityId}`,
      standardAmount: row.standardGross.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
      effectiveRate: '0',
      source: row.source,
      adjustments: row.adjustments,
    }));

  if (waivedInvestors.length > 0 || calculation.metadata?.waivedInvestors?.length) {
    await calculation.update(
      {
        metadata: {
          ...(calculation.metadata || {}),
          waivedInvestors,
        },
      },
      { transaction },
    );
  }

  if (list.length === 0 || grossTotal.isZero() || net.isZero()) return [];

  // Offsets and waivers lower every investor's share in proportion.
  const shares = splitToCents(net, list.map((row) => row.gross));
  const charges: FeeCharge[] = [];
  for (const [index, row] of list.entries()) {
    if (shares[index].isZero()) continue;
    const effectiveRate = row.weightedRateDen.gt(0)
      ? row.weightedRateNum.dividedBy(row.weightedRateDen).toDecimalPlaces(6).toString()
      : new Decimal(calculation.feeRate).toDecimalPlaces(6).toString();
    const standardAmount = anyOverrides
      ? row.standardGross.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)
      : shares[index].toFixed(2);
    charges.push(await FeeCharge.create({
      feeCalculationId: calculation.id,
      investorEntityId: row.commitment.investorEntityId,
      commitmentId: row.commitment.id,
      chargeDate: calculation.periodEndDate,
      feeType: 'management',
      chargeAmount: shares[index].toFixed(2),
      paidAmount: '0',
      remainingAmount: shares[index].toFixed(2),
      status: 'pending',
      description: `Share of management fee ${calculation.id}`,
      metadata: {
        shareOfFee: row.gross.dividedBy(grossTotal).toFixed(8),
        standardAmount,
        effectiveRate,
        source: row.source,
        basis: row.basis,
        adjustments: row.adjustments,
      },
    }, { transaction }));
  }
  return charges;
}

/** The fee's investor rows, rebuilt first when they no longer add up to its net amount. */
export async function ensureFeeCharges(calculation: FeeCalculation, transaction?: DbTransaction): Promise<FeeCharge[]> {
  const charges = await FeeCharge.findAll({ where: { feeCalculationId: calculation.id }, order: [['id', 'ASC']], transaction });
  const total = charges.reduce((sum, charge) => sum.plus(charge.chargeAmount), new Decimal(0));
  const net = new Decimal(calculation.netFeeAmount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  if (total.equals(net) || charges.some((charge) => charge.capitalAllocationId)) return charges;
  return rebuildFeeCharges(calculation, transaction);
}
