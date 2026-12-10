// Finalizing a later close, and taking it back to a draft while nothing has been built on it.
// The arithmetic is in closingEqualization.ts and the preview in closingPreview.ts.
import { Decimal } from 'decimal.js';
import { Op, Transaction as DbTransaction } from 'sequelize';
import sequelize from '../db/database';
import { CapitalActivity, Closing, ClosingLine, Commitment, EqualizationLine, Fund } from '../models';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import { AppError } from '../middleware/errorHandler';
import closingService, { closingName } from './ClosingService';
import commitmentService from './CommitmentService';
import { sumOf, work } from './closingPreview';

const add = (values: Decimal.Value[]) => values.reduce<Decimal>((sum, value) => sum.plus(value), new Decimal(0));

async function freeEventNumber(fundId: number, base: string, transaction: DbTransaction): Promise<string> {
  let eventNumber = base;
  for (let n = 2; await CapitalActivity.count({ where: { fundId, eventNumber }, transaction }); n += 1) {
    eventNumber = `${base}-${n}`;
  }
  return eventNumber;
}

/**
 * Finalizes a later close. The new commitments become active, the increases take effect, and
 * the true-up is written as two drafts that then go through approve, payment and complete
 * like any other activity:
 *   - a capital call on the investors of this close, for catch-up plus interest;
 *   - a distribution of the same total to the investors who were already in.
 * Refused while a capital call or an earlier true-up of the fund is still open, because the
 * true-up reads what every investor has paid in.
 */
export async function finalizeClosing(closingId: number, userId?: number) {
  return sequelize.transaction(async (transaction) => {
    const found = await Closing.findByPk(closingId, { transaction });
    if (!found) {
      throw new AppError('Closing not found', 404);
    }
    await Fund.findByPk(found.fundId, { transaction, lock: transaction.LOCK.UPDATE });
    await closingService.draft(closingId, transaction, 'finalized again');
    const w = await work(closingId, transaction);
    const { closing, fund } = w;
    if (w.lines.length === 0) {
      throw new AppError('This close has no commitments yet. Add a new or increased commitment before finalizing.', 400);
    }
    if (w.blockers.length) {
      throw new AppError(`This close cannot be finalized yet. ${w.blockers.join(' ')}`, 400);
    }

    const commitments = new Map<number, Commitment>();
    for (const line of w.lines) {
      const current = (await Commitment.findByPk(line.commitmentId, { transaction })) as Commitment;
      commitments.set(line.commitmentId, await commitmentService.update(
        line.commitmentId,
        line.lineType === 'new'
          ? { status: 'active' }
          : { commitmentAmount: new Decimal(current.commitmentAmount).plus(line.amount).toFixed(2) },
        transaction
      ));
    }
    for (const commitment of w.existing) {
      if (!commitments.has(commitment.id)) {
        commitments.set(commitment.id, commitment);
      }
    }

    await EqualizationLine.bulkCreate(
      w.rows.map((row) => ({
        closingId: closing.id, commitmentId: row.commitmentId, sourceActivityId: row.callId, lineType: row.kind,
        capital: row.capital.toFixed(2), interest: row.interest.toFixed(2), days: row.days,
      })),
      { transaction }
    );

    const total = w.capital.plus(w.interest);
    const closeDate = closing.closingDate;
    const tag = (role: 'catch_up' | 'refund') => ({ equalization: { closingId: closing.id, role } });
    const parts = (kind: 'catch_up' | 'refund') =>
      [...new Set(w.rows.filter((row) => row.kind === kind).map((row) => row.commitmentId))].map((commitmentId) => {
        const mine = w.rows.filter((row) => row.kind === kind && row.commitmentId === commitmentId);
        return {
          commitment: commitments.get(commitmentId)!,
          ...sumOf(mine),
          byCall: mine.map((row) => ({ capitalActivityId: row.callId, capital: row.capital.toFixed(2), interest: row.interest.toFixed(2), days: row.days })),
        };
      });

    let call: CapitalActivity | null = null;
    let distribution: CapitalActivity | null = null;
    if (total.gt(0)) {
      const breakdown = { closingId: closing.id, catchUp: w.capital.toFixed(2), interest: w.interest.toFixed(2), rate: closing.equalizationInterestRate ?? '0.0000' };
      call = await CapitalActivity.create({
        fundId: fund.id,
        eventType: 'capital_call',
        eventNumber: await freeEventNumber(fund.id, `EQ-CALL-${closing.closingNumber}`, transaction),
        eventDate: closeDate,
        dueDate: closeDate,
        description: `Equalization catch-up for close ${closing.closingNumber}`,
        status: 'draft',
        totalAmount: total.toFixed(2),
        baseAmount: w.capital.toFixed(2),
        currency: fund.currency,
        purpose: 'Later close equalization: catch-up contributions and equalization interest',
        calculations: { equalization: breakdown },
        metadata: { ...tag('catch_up'), createdBy: userId, allocationMethod: 'equalization' },
      }, { transaction });
      for (const part of parts('catch_up')) {
        const amount = part.capital.plus(part.interest);
        await CapitalAllocation.create({
          capitalActivityId: call.id,
          commitmentId: part.commitment.id,
          fundId: fund.id,
          investorEntityId: part.commitment.investorEntityId,
          investorClassId: part.commitment.investorClassId,
          allocationAmount: amount.toFixed(2),
          percentageOfCommitment: part.capital.div(part.commitment.commitmentAmount).toFixed(6),
          percentageOfTotal: amount.div(total).toFixed(6),
          allocationDate: closeDate,
          dueDate: closeDate,
          status: 'pending',
          fees: { equalizationInterest: part.interest.toFixed(2) },
          calculations: { equalization: { catchUp: part.capital.toFixed(2), interest: part.interest.toFixed(2), byCall: part.byCall } },
          metadata: tag('catch_up'),
        } as any, { transaction });
      }

      distribution = await CapitalActivity.create({
        fundId: fund.id,
        eventType: 'distribution',
        eventNumber: await freeEventNumber(fund.id, `EQ-DIST-${closing.closingNumber}`, transaction),
        eventDate: closeDate,
        description: `Equalization distribution for close ${closing.closingNumber}`,
        status: 'draft',
        totalAmount: total.toFixed(2),
        currency: fund.currency,
        purpose: 'Later close equalization: capital and interest passed on to the investors already in the fund',
        calculations: {
          equalization: breakdown,
          distributionBreakdown: {
            returnOfCapital: w.capital.toFixed(2), gain: w.interest.toFixed(2), carriedInterest: '0.00',
            managementFees: '0.00', otherFees: '0.00', expenses: '0.00',
          },
        },
        metadata: { ...tag('refund'), createdBy: userId },
      }, { transaction });
      for (const part of parts('refund')) {
        const amount = part.capital.plus(part.interest);
        await DistributionAllocation.create({
          capitalActivityId: distribution.id,
          commitmentId: part.commitment.id,
          fundId: fund.id,
          investorEntityId: part.commitment.investorEntityId,
          investorClassId: part.commitment.investorClassId,
          totalDistribution: amount.toFixed(2),
          returnOfCapital: part.capital.toFixed(2),
          gain: part.interest.toFixed(2),
          carriedInterest: '0.00',
          managementFees: '0.00',
          otherFees: '0.00',
          expenses: '0.00',
          netDistribution: amount.toFixed(2),
          percentageOfTotal: amount.div(total).toFixed(6),
          distributionDate: closeDate,
          status: 'pending',
          waterfallCalculations: { equalization: { capital: part.capital.toFixed(2), interest: part.interest.toFixed(2), byCall: part.byCall } },
          metadata: tag('refund'),
        }, { transaction });
      }
    }

    await closing.update({
      status: 'completed',
      completedAt: new Date(),
      approvedBy: userId,
      approvedAt: new Date(),
      totalCommitments: w.totalAfter.toFixed(2),
      newCommitments: add(w.lines.map((line) => line.amount)).toFixed(2),
      capitalEqualization: {
        catchUp: w.capital.toFixed(2),
        interest: w.interest.toFixed(2),
        callActivityId: call?.id ?? null,
        distributionActivityId: distribution?.id ?? null,
      },
    }, { transaction });

    return { closing, capitalCall: call, distribution };
  });
}

/**
 * Takes a finalized close back to a draft. Possible only while its two activities are still
 * drafts and no capital call has been raised since, so nothing has been built on it.
 */
export async function reopenClosing(closingId: number) {
  return sequelize.transaction(async (transaction) => {
    const found = await Closing.findByPk(closingId, { transaction });
    if (!found) {
      throw new AppError('Closing not found', 404);
    }
    await Fund.findByPk(found.fundId, { transaction, lock: transaction.LOCK.UPDATE });
    const closing = (await Closing.findByPk(closingId, { transaction, lock: transaction.LOCK.UPDATE })) as Closing;
    if (closing.closingType === 'initial' || closing.status !== 'completed') {
      throw new AppError('Only a finalized later close can be reopened', 400);
    }
    if (await Closing.count({ where: { fundId: closing.fundId, closingNumber: { [Op.gt]: closing.closingNumber } }, transaction })) {
      throw new AppError(`A close after ${closingName(closing)} exists, so it cannot be reopened`, 400);
    }
    const summary = closing.capitalEqualization ?? {};
    const activityIds: number[] = [summary.callActivityId, summary.distributionActivityId].filter(Boolean);
    const activities = await CapitalActivity.findAll({ where: { id: activityIds }, transaction, lock: transaction.LOCK.UPDATE });
    const moved = activities.find((activity) => activity.status !== 'draft');
    if (moved) {
      throw new AppError(
        `${moved.eventNumber} is already ${moved.status}, so ${closingName(closing)} can no longer be reopened`,
        400
      );
    }
    const later = await CapitalActivity.findOne({
      where: {
        fundId: closing.fundId, eventType: 'capital_call', status: { [Op.ne]: 'cancelled' },
        id: { [Op.notIn]: activityIds.length ? activityIds : [0] },
        createdAt: { [Op.gt]: closing.completedAt ?? new Date() },
      },
      transaction,
    });
    if (later) {
      throw new AppError(`Capital call ${later.eventNumber} was raised after this close was finalized. Delete it first.`, 400);
    }

    const where = { capitalActivityId: activityIds };
    await CapitalAllocation.destroy({ where, transaction });
    await DistributionAllocation.destroy({ where, transaction });
    await CapitalActivity.destroy({ where: { id: activityIds }, transaction });
    await EqualizationLine.destroy({ where: { closingId }, transaction });

    for (const line of await ClosingLine.findAll({ where: { closingId }, transaction })) {
      const commitment = (await Commitment.findByPk(line.commitmentId, { transaction, lock: transaction.LOCK.UPDATE })) as Commitment;
      await commitmentService.update(
        commitment.id,
        line.lineType === 'new'
          ? { status: 'pending' }
          : { commitmentAmount: new Decimal(commitment.commitmentAmount).minus(line.amount).toFixed(2) },
        transaction
      );
    }
    return closing.update({ status: 'draft', completedAt: null as any, approvedAt: null as any, capitalEqualization: null as any }, { transaction });
  });
}
