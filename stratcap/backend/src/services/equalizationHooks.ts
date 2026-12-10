// How the true-up call and distribution of a later close differ from ordinary ones when money moves.
// The capital activity services call these, so the rules sit in one place.
import { Decimal } from 'decimal.js';
import { Op, Transaction as DbTransaction } from 'sequelize';
import sequelize from '../db/database';
import CapitalActivity from '../models/CapitalActivity';
import CapitalAllocation from '../models/CapitalAllocation';
import Commitment from '../models/Commitment';
import DistributionAllocation from '../models/DistributionAllocation';
import { AppError } from '../middleware/errorHandler';

export interface EqualizationTag {
  closingId: number;
  role: 'catch_up' | 'refund';
}

export const equalizationOf = (row: { metadata?: Record<string, any> | null }): EqualizationTag | undefined =>
  row.metadata?.equalization;

/** The equalization interest on a catch-up allocation. It is owed with the catch-up but is not capital. */
export const interestOn = (allocation: Pick<CapitalAllocation, 'fees'>): Decimal =>
  new Decimal(allocation.fees?.equalizationInterest || 0);

/**
 * The part of a payment that settles equalization interest, which leaves paid-in capital alone.
 * Interest is settled before the catch-up, so a part payment reaches capital only once the interest is covered.
 */
export function interestSettled(allocation: Pick<CapitalAllocation, 'fees'>, paidBefore: Decimal.Value, paidNow: Decimal.Value): Decimal {
  const interest = interestOn(allocation);
  return Decimal.min(paidNow, interest).minus(Decimal.min(paidBefore, interest));
}

/**
 * What paying out a true-up refund does to the commitment: the returned capital stops being
 * paid in and can be called again. Undefined for any other distribution allocation.
 */
export function refundPayout(allocation: DistributionAllocation, commitment: Commitment): Record<string, unknown> | undefined {
  if (!equalizationOf(allocation)) {
    return undefined;
  }
  const capitalCalled = new Decimal(commitment.capitalCalled).minus(allocation.returnOfCapital);
  return {
    capitalCalled: capitalCalled.toFixed(2),
    unfundedCommitment: new Decimal(commitment.commitmentAmount).minus(capitalCalled).toFixed(2),
    lastUpdated: new Date(),
  };
}

/** A finalized close stands on its two true-up activities, so neither can be taken away on its own. */
export function keepEqualization(activity: CapitalActivity, action: 'cancelled' | 'deleted'): void {
  const tag = equalizationOf(activity);
  if (tag) {
    throw new AppError(
      `${activity.eventNumber} is the equalization of a finalized close and cannot be ${action} on its own. ` +
        'Reopen the close from the fund\'s Closings tab instead.',
      400
    );
  }
}

/**
 * Capital handed back to each commitment by true-up distributions, which lowers what the
 * commitment has been called for. `issuedOnly` keeps approved or completed distributions.
 */
export async function equalizationRefunded(
  commitmentIds: number[],
  issuedOnly: boolean,
  transaction?: DbTransaction
): Promise<Map<number, Decimal>> {
  if (commitmentIds.length === 0) {
    return new Map();
  }
  const rows = (await DistributionAllocation.findAll({
    attributes: [['commitment_id', 'id'], [sequelize.fn('SUM', sequelize.col('return_of_capital')), 'total']],
    where: {
      commitmentId: { [Op.in]: commitmentIds },
      status: { [Op.ne]: 'cancelled' },
      [Op.and]: sequelize.literal(`("DistributionAllocation"."metadata"->'equalization') IS NOT NULL`),
    } as any,
    include: [{
      model: CapitalActivity,
      as: 'capitalActivity',
      attributes: [],
      required: true,
      where: { status: issuedOnly ? { [Op.in]: ['approved', 'completed'] } : { [Op.ne]: 'cancelled' } },
    }],
    group: ['DistributionAllocation.commitment_id'],
    raw: true,
    transaction,
  })) as unknown as Array<{ id: number; total: string }>;
  return new Map(rows.map((row) => [Number(row.id), new Decimal(row.total || 0)]));
}

/** SQL for an allocation's capital: its amount less any equalization interest on it. */
export const CAPITAL_OF_ALLOCATION =
  `"CapitalAllocation"."allocation_amount" - COALESCE(("CapitalAllocation"."fees"->>'equalizationInterest')::numeric, 0)`;
