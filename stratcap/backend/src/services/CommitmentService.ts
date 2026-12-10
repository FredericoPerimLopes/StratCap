// The rules a commitment must meet when it is created or edited.
import { Decimal } from 'decimal.js';
import { Op, Transaction as DbTransaction } from 'sequelize';
import sequelize from '../db/database';
import { Commitment, Fund, InvestorEntity, InvestorClass, CapitalActivity, Closing } from '../models';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import { AppError } from '../middleware/errorHandler';
import { CAPITAL_OF_ALLOCATION, equalizationOf, equalizationRefunded, interestSettled } from './equalizationHooks';
import { commitmentPortionOfPayment } from './FeeBillingService';

type Status = Commitment['status'];

export interface NewCommitment {
  fundId: number;
  investorEntityId: number;
  investorClassId?: number;
  commitmentAmount: string;
  commitmentDate: Date;
  closingId?: number;
  /** A commitment in a close that is not finalized yet waits as `pending`. */
  status?: Extract<Status, 'pending' | 'active'>;
  sideLetterTerms?: Record<string, unknown>;
  feeOverrides?: Record<string, unknown>;
  notes?: string;
  metadata?: Record<string, unknown>;
}

export interface CommitmentChanges extends Partial<Omit<NewCommitment, 'investorClassId' | 'status'>> {
  investorClassId?: number;
  status?: Status;
  reason?: string;
}

// A terminated commitment is the only kind that no longer counts against the fund or as a duplicate.
const OPEN_STATUSES: Status[] = ['pending', 'active', 'suspended'];
const EDITABLE = ['commitmentDate', 'closingId', 'sideLetterTerms', 'feeOverrides', 'notes', 'metadata'] as const;

const money = (value: Decimal.Value): string => {
  const [whole, cents] = new Decimal(value).toFixed(2).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents}`;
};

const parseAmount = (raw: string): Decimal => {
  const amount = new Decimal(raw);
  if (!amount.greaterThan(0)) {
    throw new AppError('Commitment amount must be greater than zero', 400);
  }
  return amount;
};

const validateSideLetterTerms = (sideLetter?: Record<string, unknown> | null): void => {
  if (!sideLetter) return;
  const carryRaw = sideLetter.carriedInterestRate;
  const catchUpRaw = sideLetter.catchUpRate;
  if (carryRaw !== undefined && carryRaw !== null && carryRaw !== '') {
    const carry = new Decimal(String(carryRaw));
    if (carry.gte(1)) {
      throw new AppError('Side letter carriedInterestRate must be less than 1', 400);
    }
    if (catchUpRaw !== undefined && catchUpRaw !== null && catchUpRaw !== '') {
      const catchUp = new Decimal(String(catchUpRaw));
      if (catchUp.gt(0) && catchUp.lte(carry)) {
        throw new AppError('Side letter catchUpRate must be above carriedInterestRate, or 0 for no catch-up', 400);
      }
    }
  }
};

const sum = (rows: Array<{ id: number; total: string }>): Map<number, Decimal> =>
  new Map(rows.map((row) => [Number(row.id), new Decimal(row.total || 0)]));

/**
 * Capital allocated to each commitment by capital calls, leaving out waived allocations and equalization interest.
 * `issuedOnly` keeps calls that were approved or completed, which is what the investor has been asked for.
 */
export const capitalAllocated = async (
  commitmentIds: number[],
  issuedOnly: boolean,
  transaction?: DbTransaction
): Promise<Map<number, Decimal>> => {
  if (commitmentIds.length === 0) {
    return new Map();
  }
  const rows = (await CapitalAllocation.findAll({
    attributes: [['commitment_id', 'id'], [sequelize.literal(`SUM(${CAPITAL_OF_ALLOCATION})`), 'total']],
    where: { commitmentId: { [Op.in]: commitmentIds }, status: { [Op.ne]: 'waived' } },
    include: [{
      model: CapitalActivity,
      as: 'capitalActivity',
      attributes: [],
      required: true,
      where: {
        eventType: 'capital_call',
        status: issuedOnly ? { [Op.in]: ['approved', 'completed'] } : { [Op.ne]: 'cancelled' },
      },
    }],
    group: ['CapitalAllocation.commitment_id'],
    raw: true,
    transaction,
  })) as unknown as Array<{ id: number; total: string }>;
  const called = sum(rows);
  // Capital a later close handed back is no longer called.
  for (const [id, refunded] of await equalizationRefunded(commitmentIds, issuedOnly, transaction)) {
    called.set(id, (called.get(id) ?? new Decimal(0)).minus(refunded));
  }
  return called;
};

class CommitmentService {
  /** `outer` runs the work inside a transaction the caller already holds. */
  async create(input: NewCommitment, outer?: DbTransaction): Promise<Commitment> {
    const amount = parseAmount(input.commitmentAmount);
    validateSideLetterTerms(input.sideLetterTerms);

    return sequelize.transaction({ transaction: outer }, async (transaction) => {
      // Locking the fund makes commitments to it take turns, so two cannot both fit under the hard cap.
      const fund = await Fund.findByPk(input.fundId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!fund) {
        throw new AppError('Fund not found', 404);
      }
      if (fund.status === 'closed') {
        throw new AppError(`${fund.name} is closed and takes no new commitments`, 400);
      }
      if (!(await InvestorEntity.findByPk(input.investorEntityId, { transaction }))) {
        throw new AppError('Investor not found', 404);
      }
      const investorClass = await this.classFor(fund, input.investorClassId, transaction);
      await this.checkClosing(fund.id, input.closingId, transaction);
      await this.checkNoDuplicate(fund.id, input.investorEntityId, investorClass, undefined, transaction);
      this.checkClassLimits(investorClass, amount);
      await this.checkHardCap(fund, amount, undefined, transaction);

      return Commitment.create(
        {
          fundId: fund.id,
          investorEntityId: input.investorEntityId,
          investorClassId: investorClass.id,
          commitmentAmount: amount.toFixed(2),
          commitmentDate: input.commitmentDate,
          closingId: input.closingId,
          status: input.status ?? 'active',
          sideLetterTerms: input.sideLetterTerms,
          feeOverrides: input.feeOverrides,
          capitalCalled: '0',
          capitalReturned: '0',
          unfundedCommitment: amount.toFixed(2),
          preferredReturn: '0',
          carriedInterest: '0',
          notes: input.notes,
          metadata: input.metadata,
        },
        { transaction }
      );
    });
  }

  async update(id: number, changes: CommitmentChanges, outer?: DbTransaction): Promise<Commitment> {
    validateSideLetterTerms(changes.sideLetterTerms);
    return sequelize.transaction({ transaction: outer }, async (transaction) => {
      const lock = transaction.LOCK.UPDATE;
      const found = await Commitment.findByPk(id, { transaction });
      if (!found) {
        throw new AppError('Commitment not found', 404);
      }
      const fund = (await Fund.findByPk(found.fundId, { transaction, lock })) as Fund;
      const commitment = (await Commitment.findByPk(id, { transaction, lock })) as Commitment;

      const fixed: Array<[keyof CommitmentChanges & keyof Commitment, string]> = [
        ['fundId', 'fund'],
        ['investorEntityId', 'investor'],
        ['investorClassId', 'investor class'],
      ];
      for (const [field, label] of fixed) {
        if (changes[field] !== undefined && Number(changes[field]) !== commitment[field]) {
          throw new AppError(
            `The ${label} of a commitment cannot be changed. Terminate this commitment and create a new one instead.`,
            400
          );
        }
      }

      const update: Record<string, unknown> = {};
      for (const field of EDITABLE) {
        if (changes[field] !== undefined) {
          update[field] = changes[field];
        }
      }
      if (changes.closingId !== undefined) {
        await this.checkClosing(fund.id, changes.closingId, transaction);
      }

      const oldAmount = new Decimal(commitment.commitmentAmount);
      const amount = changes.commitmentAmount !== undefined ? parseAmount(changes.commitmentAmount) : oldAmount;
      const amountChanged = !amount.equals(oldAmount);
      const status = changes.status ?? commitment.status;
      const reopened = commitment.status === 'terminated' && status !== 'terminated';

      if ((amountChanged || reopened) && fund.status === 'closed') {
        throw new AppError(
          `${fund.name} is closed, so a commitment to it cannot be ${reopened ? 'reopened' : 'resized'}`,
          400
        );
      }
      if (amountChanged) {
        const paidIn = new Decimal(commitment.capitalCalled);
        const called = Decimal.max(paidIn, (await capitalAllocated([id], false, transaction)).get(id) ?? 0);
        if (amount.lessThan(called)) {
          throw new AppError(
            `Commitment cannot be lowered to ${money(amount)}: ${money(called)} of capital has already been called ` +
              `(${money(paidIn)} paid in)`,
            400
          );
        }
        update.commitmentAmount = amount.toFixed(2);
        update.unfundedCommitment = amount.sub(paidIn).toFixed(2);
      }
      if ((amountChanged || reopened) && status !== 'terminated') {
        const investorClass = (await InvestorClass.findByPk(commitment.investorClassId, { transaction })) as InvestorClass;
        if (reopened) {
          await this.checkNoDuplicate(fund.id, commitment.investorEntityId, investorClass, id, transaction);
        }
        this.checkClassLimits(investorClass, amount);
        await this.checkHardCap(fund, amount, id, transaction);
      }

      if (changes.status !== undefined && changes.status !== commitment.status) {
        if (changes.status === 'terminated') {
          const openAllocations = await CapitalAllocation.findAll({
            where: {
              commitmentId: id,
              status: { [Op.in]: ['pending', 'notified', 'partial'] },
            },
            include: [{
              model: CapitalActivity,
              as: 'capitalActivity',
              attributes: ['id', 'eventNumber'],
              required: true,
              where: { eventType: 'capital_call', status: 'approved' },
            }],
            transaction,
          });
          if (openAllocations.length > 0) {
            const callNumbers = [...new Set(openAllocations.map((a) => (a as any).capitalActivity?.eventNumber || `#${a.capitalActivityId}`))];
            throw new AppError(
              `Cannot terminate commitment: it has ${openAllocations.length} unpaid allocation(s) on approved capital call(s) (${callNumbers.join(', ')}). Record payment or cancel the call first.`,
              409,
            );
          }
        }
        update.status = changes.status;
        if (changes.reason) {
          const note = `Status change to ${changes.status}: ${changes.reason}`;
          const notes = (update.notes as string | undefined) ?? commitment.notes;
          update.notes = notes ? `${notes}\n\n${note}` : note;
        }
      }
      const named = [...EDITABLE, 'commitmentAmount', 'status'].some((field) => changes[field as keyof CommitmentChanges] !== undefined);
      if (!named) {
        throw new AppError('Nothing to change: give a new amount, date, status, closing, terms or notes', 400);
      }
      // Sending the values a commitment already has is not an error, and writes nothing.
      if (Object.keys(update).length === 0) {
        return commitment;
      }

      return commitment.update({ ...update, lastUpdated: new Date() }, { transaction });
    });
  }

  /**
   * Rebuilds capitalCalled, capitalReturned, and unfundedCommitment directly from
   * CapitalAllocation and DistributionAllocation rows on approved/completed activities,
   * matching AllocationService's accounting rules (including feesOutsideCommitment and
   * equalization interest/refunds). Never erases paid-in capital.
   */
  async recalculate(id: number, reason?: string, outer?: DbTransaction) {
    return sequelize.transaction({ transaction: outer }, async (transaction) => {
      const commitment = await Commitment.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!commitment) {
        throw new AppError('Commitment not found', 404);
      }

      const previousValues = {
        capitalCalled: commitment.capitalCalled,
        capitalReturned: commitment.capitalReturned,
        unfundedCommitment: commitment.unfundedCommitment,
      };

      const capitalAllocations = await CapitalAllocation.findAll({
        where: {
          commitmentId: id,
          status: { [Op.ne]: 'waived' },
        },
        include: [{
          model: CapitalActivity,
          as: 'capitalActivity',
          attributes: ['id', 'status'],
          required: true,
          where: {
            eventType: 'capital_call',
            status: { [Op.in]: ['approved', 'completed'] },
          },
        }],
        transaction,
      });

      let capitalCalled = new Decimal(0);
      for (const allocation of capitalAllocations) {
        const paid = new Decimal(allocation.paidAmount || 0);
        if (!paid.gt(0)) continue;
        const counted = commitmentPortionOfPayment(allocation, paid);
        const interest = interestSettled(allocation, 0, paid);
        capitalCalled = capitalCalled.plus(Decimal.max(counted.minus(interest), 0));
      }

      const distributionAllocations = await DistributionAllocation.findAll({
        where: {
          commitmentId: id,
          status: 'paid',
        },
        include: [{
          model: CapitalActivity,
          as: 'capitalActivity',
          attributes: ['id', 'eventType', 'status'],
          required: true,
          where: {
            status: { [Op.in]: ['approved', 'completed'] },
          },
        }],
        transaction,
      });

      let capitalReturned = new Decimal(0);
      for (const allocation of distributionAllocations) {
        const roc = new Decimal(allocation.returnOfCapital || 0);
        if (equalizationOf(allocation)) {
          capitalCalled = capitalCalled.minus(roc);
        } else {
          capitalReturned = capitalReturned.plus(roc);
        }
      }

      capitalCalled = Decimal.max(capitalCalled, 0);
      capitalReturned = Decimal.max(capitalReturned, 0);
      const unfundedCommitment = Decimal.max(new Decimal(commitment.commitmentAmount).minus(capitalCalled), 0);

      const newValues = {
        capitalCalled: capitalCalled.toFixed(2),
        capitalReturned: capitalReturned.toFixed(2),
        unfundedCommitment: unfundedCommitment.toFixed(2),
      };

      await commitment.update(
        {
          ...newValues,
          lastUpdated: new Date(),
        },
        { transaction },
      );

      return {
        id: commitment.id,
        commitmentId: commitment.id,
        ...newValues,
        previousValues,
        newValues,
        reason: reason || undefined,
        commitment: commitment.toJSON(),
      };
    });
  }

  /** The class asked for, or the fund's default class when none is named. */
  private async classFor(fund: Fund, investorClassId: number | undefined, transaction: DbTransaction): Promise<InvestorClass> {
    if (investorClassId !== undefined) {
      const named = await InvestorClass.findOne({ where: { id: investorClassId, fundId: fund.id }, transaction });
      if (!named) {
        throw new AppError('Investor class not found for this fund', 404);
      }
      return named;
    }

    const classes = await InvestorClass.findAll({ where: { fundId: fund.id }, order: [['id', 'asc']], transaction });
    const standard = classes.find((c) => c.isDefault) ?? (classes.length === 1 ? classes[0] : undefined);
    if (standard) {
      return standard;
    }
    if (classes.length > 1) {
      throw new AppError(
        `${fund.name} has ${classes.length} investor classes and none is the default. Choose the class for this commitment.`,
        400
      );
    }
    // A fund with no classes yet gets one that carries the fund's own terms.
    return InvestorClass.create(
      {
        fundId: fund.id,
        name: 'Standard',
        code: 'STD',
        description: 'Created with the first commitment. Carries the fund\'s own terms.',
        managementFeeRate: fund.managementFeeRate,
        carriedInterestRate: fund.carriedInterestRate,
        preferredReturnRate: fund.preferredReturnRate,
        isDefault: true,
      },
      { transaction }
    );
  }

  private async checkClosing(fundId: number, closingId: number | undefined, transaction: DbTransaction): Promise<void> {
    if (closingId !== undefined && !(await Closing.findOne({ where: { id: closingId, fundId }, transaction }))) {
      throw new AppError('Closing not found for this fund', 400);
    }
  }

  private async checkNoDuplicate(
    fundId: number,
    investorEntityId: number,
    investorClass: InvestorClass,
    exceptId: number | undefined,
    transaction: DbTransaction
  ): Promise<void> {
    const other = await Commitment.findOne({
      where: {
        fundId,
        investorEntityId,
        investorClassId: investorClass.id,
        status: { [Op.in]: OPEN_STATUSES },
        ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}),
      },
      transaction,
    });
    if (other) {
      throw new AppError(
        `This investor already has a commitment to this fund in class ${investorClass.name} ` +
          `(${money(other.commitmentAmount)}, ${other.status}). Change that commitment instead of adding another.`,
        400
      );
    }
  }

  private checkClassLimits(investorClass: InvestorClass, amount: Decimal): void {
    const { minCommitment, maxCommitment, name } = investorClass;
    if (minCommitment && amount.lessThan(minCommitment)) {
      throw new AppError(
        `Commitment of ${money(amount)} is below the minimum of ${money(minCommitment)} for class ${name}`,
        400
      );
    }
    if (maxCommitment && amount.greaterThan(maxCommitment)) {
      throw new AppError(
        `Commitment of ${money(amount)} is above the maximum of ${money(maxCommitment)} for class ${name}`,
        400
      );
    }
  }

  /** Only a hard cap blocks. The target size is a goal, so it never does. */
  private async checkHardCap(
    fund: Fund,
    amount: Decimal,
    exceptId: number | undefined,
    transaction: DbTransaction
  ): Promise<void> {
    if (!fund.hardCap) {
      return;
    }
    const others = new Decimal(
      (await Commitment.sum('commitmentAmount', {
        where: {
          fundId: fund.id,
          status: { [Op.in]: OPEN_STATUSES },
          ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}),
        },
        transaction,
      })) || 0
    );
    const hardCap = new Decimal(fund.hardCap);
    if (others.add(amount).greaterThan(hardCap)) {
      throw new AppError(
        `Commitment of ${money(amount)} would take ${fund.name} to ${money(others.add(amount))}, above its hard cap of ` +
          `${money(hardCap)}. ${money(Decimal.max(hardCap.sub(others), 0))} is still open.`,
        400
      );
    }
  }
}

export default new CommitmentService();
