// The rows behind a commitment that follow it in a transfer: its share of every capital call
// and distribution, and of the true-ups of later closes. Each row is split in the transfer's
// proportion, so what the fund called and distributed on each activity stays the same, and
// the waterfall, which reads those totals and each investor's paid-in capital, splits as before.
import { Decimal } from 'decimal.js';
import { Op, Transaction as DbTransaction } from 'sequelize';
import { CapitalActivity, Commitment, EqualizationLine } from '../models';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';

const CAPITAL_FIELDS = ['allocationAmount', 'paidAmount', 'feeAmount', 'feeOutsideCommitment'] as const;
const DISTRIBUTION_FIELDS = [
  'totalDistribution', 'returnOfCapital', 'gain', 'carriedInterest', 'managementFees', 'otherFees', 'expenses',
  'taxWithholding', 'netDistribution',
] as const;
const LINE_FIELDS = ['capital', 'interest'] as const;

type Row = CapitalAllocation | DistributionAllocation | EqualizationLine;
type Amounts = Record<string, Decimal | null>;

interface Slice<T extends Row> {
  row: T;
  amounts: Amounts;
  interest: Decimal;
  share: Decimal;
}

export interface Taken {
  full: boolean;
  capital: Slice<CapitalAllocation>[];
  distributions: Slice<DistributionAllocation>[];
  lines: Slice<EqualizationLine>[];
}

const cents = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const read = (row: Row, field: string): Decimal | null => {
  const value = (row as any).getDataValue(field) as unknown;
  return value === null || value === undefined ? null : new Decimal(String(value));
};
const write = (amounts: Amounts) =>
  Object.fromEntries(Object.entries(amounts).map(([field, value]) => [field, value === null ? null : value.toFixed(2)]));

function cut<T extends Row>(row: T, fields: readonly string[], fraction: Decimal, full: boolean): Slice<T> {
  const part = (value: Decimal) => (full ? value : cents(value.times(fraction)));
  const amounts: Amounts = {};
  for (const field of fields) {
    const value = read(row, field);
    amounts[field] = value === null ? null : part(value);
  }
  const fees = (row as CapitalAllocation).fees;
  const share = read(row, 'percentageOfTotal');
  return {
    row,
    amounts,
    interest: part(new Decimal(fees?.equalizationInterest || 0)),
    share: share ? (full ? share : share.times(fraction).toDecimalPlaces(6)) : new Decimal(0),
  };
}

/** What stays with the transferor after a part transfer. */
function remainder(slice: Slice<Row>): Record<string, unknown> {
  const left: Record<string, unknown> = {};
  for (const [field, moved] of Object.entries(slice.amounts)) {
    if (moved !== null) {
      left[field] = (read(slice.row, field) as Decimal).minus(moved).toFixed(2);
    }
  }
  const fees = (slice.row as CapitalAllocation).fees;
  if (fees?.equalizationInterest !== undefined) {
    left.fees = { ...fees, equalizationInterest: new Decimal(fees.equalizationInterest).minus(slice.interest).toFixed(2) };
  }
  if (read(slice.row, 'percentageOfTotal')) {
    left.percentageOfTotal = (read(slice.row, 'percentageOfTotal') as Decimal).minus(slice.share).toFixed(6);
  }
  return left;
}

const copyOf = (row: Row): Record<string, any> => {
  const { id, createdAt, updatedAt, ...values } = row.toJSON() as Record<string, any>;
  return values;
};

export const moveHoldings = {
  /**
   * Cuts the transferred share out of the transferor's rows. A part transfer lowers each row
   * now; a transfer of the whole commitment leaves them for `give` to hand over as they are.
   * Rows of cancelled activities and waived allocations are history and stay where they are.
   */
  async take(source: Commitment, fraction: Decimal, full: boolean, transaction: DbTransaction): Promise<Taken> {
    const lock = transaction.LOCK.UPDATE;
    const live = (await CapitalActivity.findAll({
      attributes: ['id'],
      where: { fundId: source.fundId, status: { [Op.ne]: 'cancelled' } },
      transaction,
    })).map((activity) => activity.id);
    const where = { commitmentId: source.id, capitalActivityId: live };

    const taken: Taken = {
      full,
      capital: (await CapitalAllocation.findAll({ where: { ...where, status: { [Op.ne]: 'waived' } }, order: [['id', 'ASC']], transaction, lock }))
        .map((row) => cut(row, CAPITAL_FIELDS, fraction, full)),
      distributions: (await DistributionAllocation.findAll({ where: { ...where, status: { [Op.ne]: 'cancelled' } }, order: [['id', 'ASC']], transaction, lock }))
        .map((row) => cut(row, DISTRIBUTION_FIELDS, fraction, full)),
      lines: (await EqualizationLine.findAll({ where: { commitmentId: source.id }, order: [['id', 'ASC']], transaction, lock }))
        .map((row) => cut(row, LINE_FIELDS, fraction, full)),
    };
    if (!full) {
      for (const slice of [...taken.capital, ...taken.distributions, ...taken.lines]) {
        await (slice.row as any).update(remainder(slice), { transaction });
      }
    }
    return taken;
  },

  /** Hands the cut share to the transferee's commitment, adding to a row it already has on the same activity. */
  async give(taken: Taken, target: Commitment, transferId: number, transaction: DbTransaction): Promise<void> {
    const owner = { commitmentId: target.id, investorEntityId: target.investorEntityId, investorClassId: target.investorClassId };
    const marked = (row: Row) => ({ ...((row as any).metadata || {}), transferId });

    const hand = async <T extends CapitalAllocation | DistributionAllocation>(
      model: { findOne: Function; create: Function },
      slice: Slice<T>,
      settle: (merged: Amounts, existing: T) => Record<string, unknown>
    ) => {
      const existing: T | null = await model.findOne({
        where: { capitalActivityId: slice.row.capitalActivityId, commitmentId: target.id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const fees = (slice.row as CapitalAllocation).fees;
      if (existing) {
        const merged: Amounts = {};
        for (const [field, moved] of Object.entries(slice.amounts)) {
          const held = read(existing, field);
          merged[field] = moved === null && held === null ? null : (held ?? new Decimal(0)).plus(moved ?? 0);
        }
        const heldFees = (existing as CapitalAllocation).fees;
        await (existing as any).update({
          ...write(merged),
          ...settle(merged, existing),
          ...(slice.interest.gt(0)
            ? { fees: { ...(heldFees || {}), equalizationInterest: slice.interest.plus(heldFees?.equalizationInterest || 0).toFixed(2) } }
            : {}),
          percentageOfTotal: slice.share.plus(read(existing, 'percentageOfTotal') ?? 0).toFixed(6),
        }, { transaction });
        if (taken.full) {
          await slice.row.destroy({ transaction });
        }
        return;
      }
      if (taken.full) {
        await (slice.row as any).update({ ...owner, metadata: marked(slice.row) }, { transaction });
        return;
      }
      if (Object.values(slice.amounts).every((value) => value === null || value.isZero())) {
        return;
      }
      await model.create({
        ...copyOf(slice.row),
        ...owner,
        ...write(slice.amounts),
        ...(fees?.equalizationInterest !== undefined ? { fees: { ...fees, equalizationInterest: slice.interest.toFixed(2) } } : {}),
        percentageOfTotal: slice.share.toFixed(6),
        metadata: marked(slice.row),
      }, { transaction });
    };

    for (const slice of taken.capital) {
      await hand(CapitalAllocation, slice, (merged, existing) => {
        const due = merged.allocationAmount ?? new Decimal(0);
        const paid = merged.paidAmount ?? new Decimal(0);
        return { status: due.gt(0) && paid.gte(due) ? 'paid' : paid.gt(0) ? 'partial' : existing.status };
      });
    }
    for (const slice of taken.distributions) {
      await hand(DistributionAllocation, slice, () => ({}));
    }
    for (const slice of taken.lines) {
      if (taken.full) {
        await slice.row.update({ commitmentId: target.id }, { transaction });
      } else if (!Object.values(slice.amounts).every((value) => value === null || value.isZero())) {
        await EqualizationLine.create({ ...copyOf(slice.row), commitmentId: target.id, ...write(slice.amounts) } as any, { transaction });
      }
    }
  },
};
