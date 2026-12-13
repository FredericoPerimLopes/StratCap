import { Decimal } from 'decimal.js';
import { AppError } from '../../middleware/errorHandler';
import CapitalActivity from '../../models/CapitalActivity';
import DistributionAllocation from '../../models/DistributionAllocation';
import DistributionEvent from '../../models/DistributionEvent';
import Fund from '../../models/Fund';
import InvestorEntity from '../../models/InvestorEntity';
import SubscriptionRedemption from '../../models/SubscriptionRedemption';
import WaterfallCalculation from '../../models/WaterfallCalculation';
import type { PaymentSourceType } from '../../models/PaymentInstruction';
import type { Payable } from './classification';

/**
 * What each module owes LPs, as payables (one per investor per source):
 * - capital_activity: an approved distribution's DistributionAllocation rows (PE, real estate):
 *   net distribution less any tax withheld;
 * - waterfall_calculation: an approved waterfall's DistributionEvent rows: netDistribution
 *   (already after withholding);
 * - hedge_redemption: a settled/gated redemption order's approvedAmount (ad-hoc batches);
 * - ad_hoc: an explicit amount with a unique reference.
 */

export interface PayableSet {
  fundId: number;
  currency: string;
  label: string;
  payables: Payable[];
}

const cents = (d: Decimal): Decimal => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

export const sourceKeyFor = (sourceType: PaymentSourceType, sourceId: number | string, investorEntityId: number): string =>
  `${sourceType}:${sourceId}:${investorEntityId}`;

async function investorsById(ids: number[]): Promise<Map<number, InvestorEntity>> {
  const rows = await InvestorEntity.findAll({
    where: { id: [...new Set(ids)] },
    attributes: ['id', 'name', 'legalName', 'type', 'country', 'domicile'],
  });
  return new Map(rows.map((r) => [r.id, r]));
}

const investorFields = (inv: InvestorEntity | undefined, id: number) => ({
  investorName: inv?.legalName || inv?.name || `Investor ${id}`,
  investorType: inv?.type ?? null,
  investorCountry: (inv?.country && inv.country.length === 2 ? inv.country : inv?.domicile) ?? null,
});

export async function capitalActivityPayables(capitalActivityId: number): Promise<PayableSet> {
  const activity = await CapitalActivity.findByPk(capitalActivityId);
  if (!activity) throw new AppError('Capital activity not found', 404);
  if (activity.eventType !== 'distribution') throw new AppError('Capital activity is not a distribution', 400);
  if (!['approved', 'completed'].includes(activity.status)) {
    throw new AppError(`Distribution must be approved before it can be paid (status ${activity.status})`, 409);
  }
  const allocations = await DistributionAllocation.findAll({ where: { capitalActivityId }, order: [['id', 'ASC']] });
  const investors = await investorsById(allocations.map((a) => a.investorEntityId));
  // Only approved allocations are owed. Paid ones (by an earlier batch or by hand through
  // process-distribution-payments) and anything on a completed distribution are already paid.
  const completed = activity.status === 'completed';
  const byInvestor = new Map<number, { amount: Decimal; refs: number[]; blocked: string[]; paid: string[] }>();
  for (const a of allocations) {
    const entry = byInvestor.get(a.investorEntityId) ?? { amount: new Decimal(0), refs: [], blocked: [], paid: [] };
    if (a.status === 'paid' || (completed && a.status === 'approved')) {
      const when = a.paymentDate ? ` on ${new Date(a.paymentDate).toISOString().slice(0, 10)}` : '';
      entry.paid.push(`allocation ${a.id} was already paid${when}`);
    } else if (a.status === 'approved') {
      const net = new Decimal(a.netDistribution || 0).minus(new Decimal(a.taxWithholding || 0));
      entry.amount = entry.amount.plus(cents(net));
      entry.refs.push(a.id);
    } else {
      entry.blocked.push(`allocation ${a.id} is ${a.status}`);
    }
    byInvestor.set(a.investorEntityId, entry);
  }
  const label = `Distribution ${activity.eventNumber}`;
  const payables: Payable[] = [...byInvestor.entries()].map(([investorEntityId, e]) => ({
    sourceType: 'capital_activity',
    sourceId: activity.id,
    sourceKey: sourceKeyFor('capital_activity', activity.id, investorEntityId),
    investorEntityId,
    ...investorFields(investors.get(investorEntityId), investorEntityId),
    amount: e.amount.toFixed(2),
    currency: activity.currency,
    remittanceInfo: `${label}`,
    sourceRefs: { distributionAllocationIds: e.refs },
    blockedReason: e.refs.length > 0
      ? null
      : e.paid.length > 0
        ? { reason: 'already_paid', detail: `${e.paid.join('; ')} (recorded as paid outside this batch; not paid again)` }
        : { reason: 'not_payable', detail: e.blocked.join('; ') },
  }));
  return { fundId: activity.fundId, currency: activity.currency, label, payables };
}

export async function waterfallPayables(calculationId: number): Promise<PayableSet> {
  const calculation = await WaterfallCalculation.findByPk(calculationId);
  if (!calculation) throw new AppError('Waterfall calculation not found', 404);
  if (!['approved', 'distributed'].includes(calculation.status)) {
    throw new AppError(`Waterfall calculation must be approved before it can be paid (status ${calculation.status})`, 409);
  }
  const fund = await Fund.findByPk(calculation.fundId, { attributes: ['id', 'currency', 'name'] });
  const currency = fund?.currency || 'USD';
  const events = await DistributionEvent.findAll({ where: { waterfallCalculationId: calculationId }, order: [['id', 'ASC']] });
  const investors = await investorsById(events.map((e) => e.investorEntityId));
  const byInvestor = new Map<number, { amount: Decimal; refs: number[]; blocked: string[] }>();
  for (const ev of events) {
    const entry = byInvestor.get(ev.investorEntityId) ?? { amount: new Decimal(0), refs: [], blocked: [] };
    if (ev.paymentStatus === 'failed') {
      entry.blocked.push(`distribution event ${ev.id} is failed`);
    } else {
      entry.amount = entry.amount.plus(cents(new Decimal(ev.netDistribution || 0)));
      entry.refs.push(ev.id);
    }
    byInvestor.set(ev.investorEntityId, entry);
  }
  const label = `Waterfall ${calculation.id}`;
  const payables: Payable[] = [...byInvestor.entries()].map(([investorEntityId, e]) => ({
    sourceType: 'waterfall_calculation',
    sourceId: calculation.id,
    sourceKey: sourceKeyFor('waterfall_calculation', calculation.id, investorEntityId),
    investorEntityId,
    ...investorFields(investors.get(investorEntityId), investorEntityId),
    amount: e.amount.toFixed(2),
    currency,
    remittanceInfo: `${fund?.name ?? 'Fund'} distribution ${label}`,
    sourceRefs: { distributionEventIds: e.refs },
    blockedReason: e.refs.length === 0 ? { reason: 'not_payable', detail: e.blocked.join('; ') } : null,
  }));
  return { fundId: calculation.fundId, currency, label, payables };
}

export interface AdHocItem {
  sourceType?: 'hedge_redemption' | 'ad_hoc';
  sourceId?: number;
  investorEntityId?: number;
  amount?: string | number;
  reference?: string;
  remittanceInfo?: string;
}

export async function adHocPayables(fundId: number, currency: string, items: AdHocItem[]): Promise<PayableSet> {
  if (!Array.isArray(items) || items.length === 0 || items.length > 2000) throw new AppError('items must be a non-empty list (max 2000)', 400);
  const fund = await Fund.findByPk(fundId, { attributes: ['id', 'currency', 'name'] });
  if (!fund) throw new AppError('Fund not found', 404);
  const payables: Payable[] = [];
  const redemptionIds = items.filter((i) => i.sourceType === 'hedge_redemption').map((i) => Number(i.sourceId));
  const orders = redemptionIds.length
    ? await SubscriptionRedemption.findAll({ where: { id: redemptionIds } })
    : [];
  const orderMap = new Map(orders.map((o) => [o.id, o]));
  const investorIds = [
    ...orders.map((o) => o.investorEntityId),
    ...items.filter((i) => i.sourceType !== 'hedge_redemption').map((i) => Number(i.investorEntityId)),
  ].filter((n) => Number.isInteger(n) && n > 0);
  const investors = await investorsById(investorIds);

  items.forEach((item, index) => {
    const where = `items[${index}]`;
    if (item.sourceType === 'hedge_redemption') {
      const order = orderMap.get(Number(item.sourceId));
      if (!order) throw new AppError(`${where}: redemption order ${item.sourceId} not found`, 404);
      if (order.orderType !== 'redemption') throw new AppError(`${where}: order ${order.id} is not a redemption`, 400);
      if (order.fundId !== fundId) throw new AppError(`${where}: order ${order.id} belongs to another fund`, 400);
      const payable = ['settled', 'gated'].includes(order.status);
      payables.push({
        sourceType: 'hedge_redemption',
        sourceId: order.id,
        sourceKey: sourceKeyFor('hedge_redemption', order.id, order.investorEntityId),
        investorEntityId: order.investorEntityId,
        ...investorFields(investors.get(order.investorEntityId), order.investorEntityId),
        amount: cents(new Decimal(order.approvedAmount || 0)).toFixed(2),
        currency,
        remittanceInfo: item.remittanceInfo || `${fund.name} redemption ${order.id}`,
        sourceRefs: { subscriptionRedemptionId: order.id },
        blockedReason: payable ? null : { reason: 'not_payable', detail: `redemption order ${order.id} is ${order.status}` },
      });
      return;
    }
    const investorEntityId = Number(item.investorEntityId);
    if (!investors.has(investorEntityId)) throw new AppError(`${where}: investor ${item.investorEntityId} not found`, 404);
    const reference = typeof item.reference === 'string' ? item.reference.trim() : '';
    if (!/^[A-Za-z0-9._\-/]{3,60}$/.test(reference)) throw new AppError(`${where}: reference (3-60 letters/digits/._-/) is required`, 400);
    let amount: Decimal;
    try {
      amount = new Decimal(String(item.amount));
    } catch {
      throw new AppError(`${where}: amount is invalid`, 400);
    }
    if (amount.decimalPlaces() > 2) throw new AppError(`${where}: amount has fractions of a cent`, 400);
    payables.push({
      sourceType: 'ad_hoc',
      sourceId: null,
      sourceKey: sourceKeyFor('ad_hoc', reference, investorEntityId),
      investorEntityId,
      ...investorFields(investors.get(investorEntityId), investorEntityId),
      amount: amount.toFixed(2),
      currency,
      remittanceInfo: (item.remittanceInfo || reference).slice(0, 140),
      sourceRefs: { reference },
    });
  });
  const keys = new Set<string>();
  for (const p of payables) {
    if (keys.has(p.sourceKey)) throw new AppError(`The same payable (${p.sourceKey}) appears twice in the request`, 400);
    keys.add(p.sourceKey);
  }
  return { fundId, currency, label: 'Ad-hoc payments', payables };
}
