// A fund's closes: the initial close, and later closes that add or increase commitments.
// The true-up of a later close is in closingFinalize.ts.
import { Decimal } from 'decimal.js';
import { Op, Transaction as DbTransaction } from 'sequelize';
import sequelize from '../db/database';
import { Closing, ClosingLine, Commitment, Fund, InvestorClass, InvestorEntity } from '../models';
import { AppError } from '../middleware/errorHandler';
import commitmentService from './CommitmentService';

export interface NewClosing {
  fundId: number;
  closingDate: string | Date;
  equalizationInterestRate?: string | number;
  notes?: string;
}

export interface ClosingChanges {
  closingDate?: string | Date;
  equalizationInterestRate?: string | number;
  notes?: string;
}

export interface NewLine {
  investorEntityId: number;
  investorClassId?: number;
  amount: string;
  notes?: string;
}

const OPEN = ['pending', 'active', 'suspended'];
const day = (date: Date | string) => new Date(date).toISOString().slice(0, 10);
const money = (value: Decimal.Value) => new Decimal(value).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const add = (values: Decimal.Value[]) => values.reduce<Decimal>((sum, value) => sum.plus(value), new Decimal(0));

export const closingName = (closing: Closing) =>
  closing.closingType === 'initial' ? 'the initial close' : `close ${closing.closingNumber}`;

const lineInclude = {
  model: ClosingLine,
  as: 'lines',
  include: [{
    model: Commitment,
    as: 'commitment',
    include: [
      { model: InvestorEntity, as: 'investorEntity', attributes: ['id', 'name', 'legalName'] },
      { model: InvestorClass, as: 'investorClass', attributes: ['id', 'name', 'code'] },
    ],
  }],
};

class ClosingService {
  /** The fund's closes, oldest first, and the commitments that belong to none of them. */
  async list(fundId: number) {
    if (!(await Fund.findByPk(fundId))) {
      throw new AppError('Fund not found', 404);
    }
    const closings = await Closing.findAll({
      where: { fundId },
      include: [lineInclude],
      order: [['closingNumber', 'ASC'], [{ model: ClosingLine, as: 'lines' }, 'id', 'ASC']],
    });
    const assigned = new Map<number, Commitment[]>();
    const commitments = await Commitment.findAll({ where: { fundId, status: { [Op.in]: OPEN } } });
    for (const commitment of commitments) {
      const key = commitment.closingId ?? 0;
      assigned.set(key, [...(assigned.get(key) ?? []), commitment]);
    }
    const unassigned = assigned.get(0) ?? [];
    return {
      closings: closings.map((closing) => {
        const lines: ClosingLine[] = (closing as any).lines ?? [];
        const own = assigned.get(closing.id) ?? [];
        return {
          ...closing.toJSON(),
          closingDate: day(closing.closingDate),
          // The initial close has no lines: the commitments assigned to it are what it brought in.
          commitmentCount: lines.length || own.length,
          added: closing.status === 'completed' ? new Decimal(closing.newCommitments).toFixed(2) : add(lines.map((line) => line.amount)).toFixed(2),
        };
      }),
      unassigned: { count: unassigned.length, amount: add(unassigned.map((c) => c.commitmentAmount)).toFixed(2) },
    };
  }

  async get(id: number, transaction?: DbTransaction): Promise<Closing> {
    const closing = await Closing.findByPk(id, { include: [lineInclude], transaction });
    if (!closing) {
      throw new AppError('Closing not found', 404);
    }
    return closing;
  }

  /**
   * The first close of a fund is its initial close: it takes the commitments the fund already
   * has and is complete at once, since there is nothing before it to true up. Every close
   * after that is a later close, which starts as a draft.
   */
  async create(input: NewClosing, userId?: number): Promise<Closing> {
    return sequelize.transaction(async (transaction) => {
      const fund = await Fund.findByPk(input.fundId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!fund) {
        throw new AppError('Fund not found', 404);
      }
      const earlier = await Closing.findAll({ where: { fundId: fund.id }, order: [['closingNumber', 'ASC']], transaction });
      const closingDate = new Date(input.closingDate);

      if (earlier.length === 0) {
        const commitments = await Commitment.findAll({ where: { fundId: fund.id, closingId: null as any }, transaction });
        const total = add(commitments.filter((c) => OPEN.includes(c.status)).map((c) => c.commitmentAmount)).toFixed(2);
        const closing = await Closing.create({
          fundId: fund.id, closingNumber: 1, closingDate, closingType: 'initial', status: 'completed',
          totalCommitments: total, newCommitments: total, notes: input.notes,
          approvedBy: userId, approvedAt: new Date(), completedAt: new Date(),
        }, { transaction });
        await Commitment.update({ closingId: closing.id }, { where: { id: commitments.map((c) => c.id) }, transaction });
        return closing;
      }

      if (fund.status === 'closed') {
        throw new AppError(`${fund.name} is closed and takes no new commitments`, 400);
      }
      const draft = earlier.find((closing) => closing.status !== 'completed' && closing.status !== 'cancelled');
      if (draft) {
        throw new AppError(
          `${fund.name} already has a close that is not finalized (close ${draft.closingNumber}). Finalize or delete it before opening another.`,
          400
        );
      }
      const last = earlier[earlier.length - 1];
      if (day(closingDate) < day(last.closingDate)) {
        throw new AppError(`A later close cannot be dated before ${closingName(last)} (${day(last.closingDate)})`, 400);
      }
      return Closing.create({
        fundId: fund.id,
        closingNumber: last.closingNumber + 1,
        closingDate,
        closingType: 'subsequent',
        status: 'draft',
        equalizationInterestRate: this.rate(input.equalizationInterestRate ?? fund.preferredReturnRate ?? '0'),
        notes: input.notes,
        metadata: { createdBy: userId },
      }, { transaction });
    });
  }

  async update(id: number, changes: ClosingChanges): Promise<Closing> {
    return sequelize.transaction(async (transaction) => {
      const closing = await this.draft(id, transaction, 'changed');
      const update: Record<string, unknown> = {};
      if (changes.closingDate !== undefined) {
        const before = await Closing.findOne({
          where: { fundId: closing.fundId, closingNumber: { [Op.lt]: closing.closingNumber } },
          order: [['closingNumber', 'DESC']],
          transaction,
        });
        if (before && day(changes.closingDate) < day(before.closingDate)) {
          throw new AppError(`A later close cannot be dated before ${closingName(before)} (${day(before.closingDate)})`, 400);
        }
        update.closingDate = new Date(changes.closingDate);
      }
      if (changes.equalizationInterestRate !== undefined) {
        update.equalizationInterestRate = this.rate(changes.equalizationInterestRate);
      }
      if (changes.notes !== undefined) {
        update.notes = changes.notes;
      }
      await closing.update(update, { transaction });
      if (update.closingDate) {
        // A commitment that comes in at this close is dated on it.
        const lines = await ClosingLine.findAll({ where: { closingId: id, lineType: 'new' }, transaction });
        await Commitment.update(
          { commitmentDate: update.closingDate as Date },
          { where: { id: lines.map((line) => line.commitmentId) }, transaction }
        );
      }
      return closing;
    });
  }

  /** Deletes a draft close with everything it would have brought in. */
  async remove(id: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const closing = await this.draft(id, transaction, 'deleted');
      for (const line of await ClosingLine.findAll({ where: { closingId: id }, transaction })) {
        await this.dropLine(line, transaction);
      }
      await closing.destroy({ transaction });
    });
  }

  /**
   * Adds an investor to a draft close. An investor who already holds an active commitment
   * in the class gets an increase of it, which takes effect when the close is finalized.
   * Anyone else gets a new commitment, which waits as `pending` until then so that no
   * capital call reaches it before the true-up.
   */
  async addLine(id: number, input: NewLine): Promise<ClosingLine> {
    const amount = new Decimal(input.amount);
    if (!amount.gt(0)) {
      throw new AppError('Commitment amount must be greater than zero', 400);
    }
    return sequelize.transaction(async (transaction) => {
      const found = await Closing.findByPk(id, { transaction });
      if (!found) {
        throw new AppError('Closing not found', 404);
      }
      const fund = (await Fund.findByPk(found.fundId, { transaction, lock: transaction.LOCK.UPDATE })) as Fund;
      const closing = await this.draft(id, transaction, 'changed');
      const investor = await InvestorEntity.findByPk(input.investorEntityId, { transaction });
      if (!investor) {
        throw new AppError('Investor not found', 404);
      }

      const held = await Commitment.findAll({
        where: {
          fundId: fund.id,
          investorEntityId: investor.id,
          status: { [Op.in]: OPEN },
          ...(input.investorClassId ? { investorClassId: input.investorClassId } : {}),
        },
        transaction,
      });
      if (held.length > 1) {
        throw new AppError(`${investor.name} holds commitments in ${held.length} classes of ${fund.name}. Choose the class.`, 400);
      }
      const existing = held[0];
      if (!existing) {
        await this.checkHardCap(fund, amount, transaction);
        const commitment = await commitmentService.create({
          fundId: fund.id,
          investorEntityId: investor.id,
          investorClassId: input.investorClassId,
          commitmentAmount: amount.toFixed(2),
          commitmentDate: closing.closingDate,
          closingId: closing.id,
          status: 'pending',
          notes: input.notes,
        }, transaction);
        return ClosingLine.create(
          { closingId: closing.id, commitmentId: commitment.id, lineType: 'new', amount: amount.toFixed(2) },
          { transaction }
        );
      }

      if (await ClosingLine.findOne({ where: { closingId: closing.id, commitmentId: existing.id }, transaction })) {
        throw new AppError(`${investor.name} is already in this close. Remove that line and add the full amount instead.`, 400);
      }
      if (existing.status !== 'active') {
        throw new AppError(
          `${investor.name}'s commitment to ${fund.name} is ${existing.status}, so it cannot be increased at this close`,
          400
        );
      }
      const investorClass = await InvestorClass.findByPk(existing.investorClassId, { transaction });
      const increased = amount.plus(existing.commitmentAmount);
      if (investorClass?.maxCommitment && increased.gt(investorClass.maxCommitment)) {
        throw new AppError(
          `An increase of ${money(amount)} would take ${investor.name} to ${money(increased)}, above the maximum of ` +
            `${money(investorClass.maxCommitment)} for class ${investorClass.name}`,
          400
        );
      }
      await this.checkHardCap(fund, amount, transaction);
      return ClosingLine.create(
        { closingId: closing.id, commitmentId: existing.id, lineType: 'increase', amount: amount.toFixed(2) },
        { transaction }
      );
    });
  }

  async removeLine(id: number, lineId: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      await this.draft(id, transaction, 'changed');
      const line = await ClosingLine.findOne({ where: { id: lineId, closingId: id }, transaction });
      if (!line) {
        throw new AppError('That commitment is not part of this close', 404);
      }
      await this.dropLine(line, transaction);
    });
  }

  /** Locks the close and refuses unless it can still be worked on. */
  async draft(id: number, transaction: DbTransaction, verb: string): Promise<Closing> {
    const closing = await Closing.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!closing) {
      throw new AppError('Closing not found', 404);
    }
    if (closing.status !== 'draft') {
      const name = closingName(closing);
      throw new AppError(
        closing.closingType === 'initial'
          ? `The initial close cannot be ${verb}`
          : `${name[0].toUpperCase()}${name.slice(1)} is finalized and cannot be ${verb}`,
        409
      );
    }
    return closing;
  }

  private async dropLine(line: ClosingLine, transaction: DbTransaction): Promise<void> {
    await line.destroy({ transaction });
    if (line.lineType === 'new') {
      await Commitment.destroy({ where: { id: line.commitmentId, status: 'pending' }, transaction });
    }
  }

  private rate(raw: string | number): string {
    const rate = new Decimal(raw);
    if (rate.lt(0) || rate.gt(1)) {
      throw new AppError('The equalization interest rate is a fraction between 0 and 1, such as 0.08 for 8%', 400);
    }
    return rate.toFixed(4);
  }

  /** Counts increases still waiting in a draft close, which the commitments do not show yet. */
  private async checkHardCap(fund: Fund, amount: Decimal, transaction: DbTransaction): Promise<void> {
    if (!fund.hardCap) {
      return;
    }
    const committed = new Decimal(
      (await Commitment.sum('commitmentAmount', { where: { fundId: fund.id, status: { [Op.in]: OPEN } }, transaction })) || 0
    );
    const increases = await ClosingLine.findAll({
      where: { lineType: 'increase' },
      include: [{ model: Closing, as: 'closing', attributes: [], required: true, where: { fundId: fund.id, status: 'draft' } }],
      transaction,
    });
    const taken = committed.plus(add(increases.map((line) => line.amount)));
    if (taken.plus(amount).gt(fund.hardCap)) {
      throw new AppError(
        `A commitment of ${money(amount)} would take ${fund.name} to ${money(taken.plus(amount))}, above its hard cap of ` +
          `${money(fund.hardCap)}. ${money(Decimal.max(new Decimal(fund.hardCap).minus(taken), 0))} is still open.`,
        400
      );
    }
  }
}

export default new ClosingService();
