import { Decimal } from 'decimal.js';
import sequelize from '../db/database';
import CapitalActivity from '../models/CapitalActivity';
import Commitment from '../models/Commitment';
import DistributionAllocation from '../models/DistributionAllocation';
import DistributionEvent from '../models/DistributionEvent';
import Fund from '../models/Fund';
import WaterfallCalculation from '../models/WaterfallCalculation';
import { AppError } from '../middleware/errorHandler';
import { CashFlowInput } from './scenarioEngine';
import { fundCashFlows } from './fundWaterfall';

type EventType = DistributionEvent['eventType'];

/** One investor's rows of a calculation, added up by kind. */
interface InvestorShare {
  commitmentId: number;
  byType: Record<EventType, Decimal>;
  total: Decimal;
  withholding: Decimal;
}

const money = (value: Decimal) => value.toFixed(2);

const sameHistory = (a: CashFlowInput[], b: CashFlowInput[]) => {
  const key = (flows: CashFlowInput[]) => JSON.stringify(flows.map((flow) => [flow.date, flow.type, money(new Decimal(flow.amount))]));
  return key(a) === key(b);
};

/**
 * Turns an approved waterfall calculation into one draft distribution for its fund,
 * with an allocation per investor (the GP's carry on the GP's own row), and links the
 * two through WaterfallCalculation.capitalActivityId. The draft then goes through the
 * usual approve, pay and complete steps.
 *
 * How the calculation's rows fill the distribution's three breakdown fields:
 *   returnOfCapital = return_of_capital
 *   gain            = preferred_return + capital_gains (the LPs' share of profit)
 *   carriedInterest = catch_up + carried_interest (the GP's share of profit)
 * so the three add up to the total, on each allocation and on the activity.
 *
 * No amount is rounded here. The calculation already holds each investor's rows in
 * whole cents that add up to the distribution (approval refuses anything else), so
 * there is no remainder cent to place. If the rows no longer add up, the request is
 * refused rather than moving the difference onto an investor.
 */
export async function createDistributionFromCalculation(calculationId: number, userId: number) {
  if (!Number.isInteger(calculationId)) {
    throw new AppError('Waterfall calculation not found', 404);
  }

  return sequelize.transaction(async (transaction) => {
    // The lock makes two requests for the same calculation take turns, so only one creates the distribution.
    const calculation = await WaterfallCalculation.findByPk(calculationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!calculation) {
      throw new AppError(`Waterfall calculation with ID ${calculationId} not found`, 404);
    }
    if (calculation.calculationType !== 'distribution') {
      throw new AppError(`A ${calculation.calculationType} calculation cannot become a distribution. Run it as a distribution.`, 400);
    }
    if (calculation.status !== 'approved') {
      throw new AppError('Only an approved waterfall calculation can become a distribution. Approve it first.', 400);
    }
    if (calculation.capitalActivityId) {
      const linked = await CapitalActivity.findByPk(calculation.capitalActivityId, { transaction });
      if (linked && linked.status !== 'cancelled') {
        throw new AppError(
          `This calculation already has distribution ${linked.eventNumber} (${linked.status}). Cancel that one before creating another.`,
          409
        );
      }
    }

    // The tiers depend on what the fund had called and distributed when the calculation ran.
    const ranOn: CashFlowInput[] | undefined = calculation.auditTrail?.engine?.cashFlows;
    if (ranOn && !sameHistory(ranOn.slice(0, -1), await fundCashFlows(calculation.fundId, { through: calculation.calculationDate }))) {
      throw new AppError(
        "The fund's capital calls or distributions have changed since this waterfall was calculated. Run the waterfall again and approve the new result.",
        409
      );
    }

    const fund = await Fund.findByPk(calculation.fundId, { transaction });
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    const events = await DistributionEvent.findAll({
      where: { waterfallCalculationId: calculation.id },
      order: [['id', 'ASC']],
      transaction,
    });
    const shares = new Map<number, InvestorShare>();
    for (const event of events) {
      const share = shares.get(event.commitmentId) ?? {
        commitmentId: event.commitmentId,
        byType: {
          return_of_capital: new Decimal(0), preferred_return: new Decimal(0), capital_gains: new Decimal(0),
          catch_up: new Decimal(0), carried_interest: new Decimal(0),
        },
        total: new Decimal(0),
        withholding: new Decimal(0),
      };
      share.byType[event.eventType] = share.byType[event.eventType].plus(event.distributionAmount);
      share.total = share.total.plus(event.distributionAmount);
      share.withholding = share.withholding.plus(event.withholdingAmount || 0);
      shares.set(event.commitmentId, share);
    }

    const total = new Decimal(calculation.totalDistribution);
    const rows = [...shares.values()].filter((share) => share.total.gt(0));
    const allocated = rows.reduce((sum, share) => sum.plus(share.total), new Decimal(0));
    if (!rows.length || !allocated.equals(total)) {
      throw new AppError(
        `Cannot create the distribution: the calculation's investor rows add up to ${money(allocated)}, not ${money(total)}. Run the waterfall again.`,
        409
      );
    }

    const commitments = new Map(
      (await Commitment.findAll({ where: { id: rows.map((share) => share.commitmentId) }, transaction }))
        .map((commitment) => [commitment.id, commitment])
    );

    const split = (byType: Record<EventType, Decimal>) => ({
      returnOfCapital: byType.return_of_capital,
      gain: byType.preferred_return.plus(byType.capital_gains),
      carriedInterest: byType.catch_up.plus(byType.carried_interest),
    });
    const sumOf = (type: EventType) => rows.reduce((sum, share) => sum.plus(share.byType[type]), new Decimal(0));
    const fundSplit = split({
      return_of_capital: sumOf('return_of_capital'), preferred_return: sumOf('preferred_return'),
      capital_gains: sumOf('capital_gains'), catch_up: sumOf('catch_up'), carried_interest: sumOf('carried_interest'),
    });

    // The first is DIST-WF-<calculation>; one made after a cancelled one takes the next free suffix.
    const base = `DIST-WF-${calculation.id}`;
    let eventNumber = base;
    for (let n = 2; await CapitalActivity.count({ where: { fundId: fund.id, eventNumber }, transaction }); n++) {
      eventNumber = `${base}-${n}`;
    }

    const capitalActivity = await CapitalActivity.create({
      fundId: fund.id,
      eventType: 'distribution',
      eventNumber,
      eventDate: calculation.calculationDate,
      description: `Distribution from waterfall calculation #${calculation.id}`,
      status: 'draft',
      totalAmount: money(total),
      currency: fund.currency,
      calculations: {
        distributionBreakdown: {
          returnOfCapital: money(fundSplit.returnOfCapital),
          gain: money(fundSplit.gain),
          carriedInterest: money(fundSplit.carriedInterest),
          managementFees: '0.00',
          otherFees: '0.00',
          expenses: '0.00',
        },
        // The same money by waterfall tier, which the three fields above cannot show.
        waterfall: {
          calculationId: calculation.id,
          returnOfCapital: money(sumOf('return_of_capital')),
          preferredReturn: money(sumOf('preferred_return')),
          lpProfitShare: money(sumOf('capital_gains')),
          catchUp: money(sumOf('catch_up')),
          carriedInterest: money(sumOf('carried_interest')),
        },
      },
      metadata: { createdBy: userId, waterfallCalculationId: calculation.id },
    }, { transaction });

    const allocations: DistributionAllocation[] = [];
    for (const share of rows) {
      const commitment = commitments.get(share.commitmentId);
      if (!commitment) {
        throw new AppError(`Commitment ${share.commitmentId} of this calculation no longer exists. Run the waterfall again.`, 409);
      }
      const parts = split(share.byType);
      allocations.push(await DistributionAllocation.create({
        capitalActivityId: capitalActivity.id,
        commitmentId: commitment.id,
        fundId: fund.id,
        investorEntityId: commitment.investorEntityId,
        investorClassId: commitment.investorClassId,
        totalDistribution: money(share.total),
        returnOfCapital: money(parts.returnOfCapital),
        gain: money(parts.gain),
        carriedInterest: money(parts.carriedInterest),
        managementFees: '0.00',
        otherFees: '0.00',
        expenses: '0.00',
        // What the calculation withheld for this investor, so net + withholding = total.
        taxWithholding: share.withholding.gt(0) ? money(share.withholding) : undefined,
        netDistribution: money(share.total.minus(share.withholding.toDecimalPlaces(2))),
        percentageOfTotal: share.total.div(total).toFixed(6),
        distributionDate: calculation.calculationDate,
        status: 'pending',
        waterfallCalculations: {
          waterfallCalculationId: calculation.id,
          returnOfCapital: money(share.byType.return_of_capital),
          preferredReturn: money(share.byType.preferred_return),
          lpProfitShare: money(share.byType.capital_gains),
          catchUp: money(share.byType.catch_up),
          carriedInterest: money(share.byType.carried_interest),
        },
      }, { transaction }));
    }

    await calculation.update({ capitalActivityId: capitalActivity.id }, { transaction });

    return { capitalActivity, allocations, calculation };
  });
}
