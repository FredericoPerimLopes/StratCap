// Transfers of a commitment, or a part of one, from one investor to another.
// draft -> approved -> completed. Nothing moves until completion, which moves it all at once.
import { Decimal } from 'decimal.js';
import { Op, Transaction as DbTransaction } from 'sequelize';
import sequelize from '../db/database';
import { CapitalActivity, Closing, ClosingLine, Commitment, Fund, InvestorClass, InvestorEntity, InvestorTransfer } from '../models';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import { AppError } from '../middleware/errorHandler';
import commitmentService from './CommitmentService';
import { moveHoldings } from './transferMove';

export interface NewTransfer {
  commitmentId: number;
  /** An investor already on file, or `newTransferee` to put one on file with the transfer. */
  transfereeId?: number;
  newTransferee?: { name: string; legalName?: string; type: InvestorEntity['type']; domicile: string };
  /** One of the two: an amount of commitment, or a percentage of it (100 moves the whole holding). */
  transferAmount?: string;
  transferPercentage?: string;
  effectiveDate: string | Date;
  transferReason?: string;
  notes?: string;
}

const day = (date: Date | string) => new Date(date).toISOString().slice(0, 10);
const money = (value: Decimal.Value) => new Decimal(value).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const cents = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

const parties = [
  { model: Fund, as: 'fund', attributes: ['id', 'name', 'code', 'currency'] },
  { model: InvestorEntity, as: 'transferor', attributes: ['id', 'name'] },
  { model: InvestorEntity, as: 'transferee', attributes: ['id', 'name'] },
];

class TransferService {
  async list(filter: { fundId?: number; investorEntityId?: number; status?: string }) {
    return InvestorTransfer.findAll({
      where: {
        ...(filter.fundId ? { fundId: filter.fundId } : {}),
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.investorEntityId
          ? { [Op.or]: [{ transferorId: filter.investorEntityId }, { transfereeId: filter.investorEntityId }] }
          : {}),
      } as any,
      include: parties,
      order: [['effectiveDate', 'DESC'], ['id', 'DESC']],
    });
  }

  async get(id: number): Promise<InvestorTransfer> {
    const transfer = await InvestorTransfer.findByPk(id, { include: parties });
    if (!transfer) {
      throw new AppError('Transfer not found', 404);
    }
    return transfer;
  }

  /** What a transfer would move, and whether it would be refused, without recording anything. */
  async preview(input: NewTransfer) {
    const commitment = await this.source(input.commitmentId);
    const amount = this.amountOf(input, commitment);
    const fraction = amount.div(commitment.commitmentAmount);
    const capitalCalled = cents(fraction.times(commitment.capitalCalled));
    let refusal: string | null = null;
    try {
      await this.check(commitment, amount, input.effectiveDate, input.transfereeId);
    } catch (error) {
      if (!(error instanceof AppError)) {
        throw error;
      }
      refusal = error.message;
    }
    return {
      commitmentAmount: amount.toFixed(2),
      percentage: fraction.times(100).toFixed(4),
      capitalCalled: capitalCalled.toFixed(2),
      capitalReturned: cents(fraction.times(commitment.capitalReturned)).toFixed(2),
      unfundedCommitment: amount.minus(capitalCalled).toFixed(2),
      remainingCommitment: new Decimal(commitment.commitmentAmount).minus(amount).toFixed(2),
      refusal,
    };
  }

  async create(input: NewTransfer, userId?: number): Promise<InvestorTransfer> {
    if (!input.transfereeId === !input.newTransferee) {
      throw new AppError('Name the transferee: an existing investor (transfereeId) or a new one (newTransferee), not both', 400);
    }
    const id = await sequelize.transaction(async (transaction) => {
      const commitment = await this.source(input.commitmentId, transaction);
      const amount = this.amountOf(input, commitment);
      await this.check(commitment, amount, input.effectiveDate, input.transfereeId, transaction);

      const transferee = input.newTransferee
        ? await InvestorEntity.create({
            name: input.newTransferee.name,
            legalName: input.newTransferee.legalName || input.newTransferee.name,
            type: input.newTransferee.type,
            domicile: input.newTransferee.domicile,
          }, { transaction })
        : ((await InvestorEntity.findByPk(input.transfereeId, { transaction })) as InvestorEntity);
      const fraction = amount.div(commitment.commitmentAmount);
      const transfer = await InvestorTransfer.create({
        fundId: commitment.fundId,
        transferorId: commitment.investorEntityId,
        transfereeId: transferee.id,
        commitmentId: commitment.id,
        transferType: fraction.equals(1) ? 'full' : 'partial',
        transferAmount: amount.toFixed(2),
        transferPercentage: fraction.toFixed(4),
        transferDate: new Date(),
        effectiveDate: new Date(input.effectiveDate),
        status: 'draft',
        currentStep: 'review',
        transferReason: input.transferReason,
        notes: input.notes,
        submittedBy: userId,
        submittedAt: new Date(),
        // A transfer given as a percentage moves that share of the commitment as it stands at completion.
        metadata: { basis: input.transferPercentage !== undefined ? 'percentage' : 'amount', percentage: input.transferPercentage ?? null },
      }, { transaction });
      return transfer.id;
    });
    return this.get(id);
  }

  async approve(id: number, userId?: number): Promise<InvestorTransfer> {
    await sequelize.transaction(async (transaction) => {
      const transfer = await this.locked(id, transaction);
      if (transfer.status !== 'draft') {
        throw new AppError(`Only a draft transfer can be approved. This one is ${transfer.status}.`, 400);
      }
      const commitment = await this.source(transfer.commitmentId, transaction);
      await this.check(commitment, this.amountNow(transfer, commitment), day(transfer.effectiveDate), transfer.transfereeId, transaction);
      await transfer.update({ status: 'approved', approvedBy: userId, approvedAt: new Date() }, { transaction });
    });
    return this.get(id);
  }

  async cancel(id: number, reason?: string): Promise<InvestorTransfer> {
    await sequelize.transaction(async (transaction) => {
      const transfer = await this.locked(id, transaction);
      if (transfer.status !== 'draft' && transfer.status !== 'approved') {
        throw new AppError(`A ${transfer.status} transfer cannot be cancelled`, 400);
      }
      await transfer.update({ status: 'cancelled', rejectionReason: reason }, { transaction });
    });
    return this.get(id);
  }

  /**
   * Moves the slice from the transferor's commitment to the transferee: commitment, paid-in
   * capital, distributions received and unfunded commitment, each in the same proportion, and
   * the same share of every capital call and distribution allocation behind them. The fund's
   * totals do not change. The transferee's slice lands in the commitment they already hold in
   * the class, or in a new one. A transfer of the whole commitment closes the transferor's.
   */
  async complete(id: number): Promise<InvestorTransfer> {
    await sequelize.transaction(async (transaction) => {
      const found = await InvestorTransfer.findByPk(id, { transaction });
      if (!found) {
        throw new AppError('Transfer not found', 404);
      }
      // The fund first, as commitments do, so a transfer and a new commitment take turns.
      await Fund.findByPk(found.fundId, { transaction, lock: transaction.LOCK.UPDATE });
      const transfer = await this.locked(id, transaction);
      if (transfer.status !== 'approved') {
        throw new AppError(
          transfer.status === 'draft' ? 'Approve this transfer before completing it' : `This transfer is already ${transfer.status}`,
          400
        );
      }
      const source = await this.source(transfer.commitmentId, transaction, true);
      const amount = this.amountNow(transfer, source);
      await this.check(source, amount, day(transfer.effectiveDate), transfer.transfereeId, transaction);

      const transferee = (await InvestorEntity.findByPk(transfer.transfereeId, { transaction })) as InvestorEntity;
      const transferor = (await InvestorEntity.findByPk(transfer.transferorId, { transaction })) as InvestorEntity;
      const before = new Decimal(source.commitmentAmount);
      const full = amount.equals(before);
      const fraction = amount.div(before);
      const slice = (value: Decimal.Value) => (full ? new Decimal(value) : cents(fraction.times(value)));
      const moved = {
        commitmentAmount: amount,
        capitalCalled: slice(source.capitalCalled),
        capitalReturned: slice(source.capitalReturned),
        preferredReturn: slice(source.preferredReturn),
        carriedInterest: slice(source.carriedInterest),
      };
      const label = `transfer #${transfer.id} of ${money(amount)} on ${day(transfer.effectiveDate)}`;

      // 1. The transferor gives up the slice. The amount goes last: it may not fall below what is still called.
      await source.update({
        capitalCalled: new Decimal(source.capitalCalled).minus(moved.capitalCalled).toFixed(2),
        capitalReturned: new Decimal(source.capitalReturned).minus(moved.capitalReturned).toFixed(2),
        preferredReturn: new Decimal(source.preferredReturn).minus(moved.preferredReturn).toFixed(2),
        carriedInterest: new Decimal(source.carriedInterest).minus(moved.carriedInterest).toFixed(2),
      }, { transaction });
      const rows = await moveHoldings.take(source, fraction, full, transaction);
      const note = (existing: string | undefined, text: string) => (existing ? `${existing}\n\n${text}` : text);
      if (full) {
        await source.update({
          status: 'terminated', commitmentAmount: '0.00', unfundedCommitment: '0.00', lastUpdated: new Date(),
          notes: note(source.notes, `Transferred in full to ${transferee.name}: ${label}.`),
        }, { transaction });
      } else {
        await commitmentService.update(source.id, {
          commitmentAmount: before.minus(amount).toFixed(2),
          notes: note(source.notes, `Part transferred to ${transferee.name}: ${label}.`),
        }, transaction);
      }

      // 2. The transferee takes it, into the commitment they hold in this class or a new one.
      const held = await this.heldBy(transferee.id, source, transaction);
      const received = `Received from ${transferor.name}: ${label}.`;
      const target = held
        ? await commitmentService.update(held.id, {
            commitmentAmount: amount.plus(held.commitmentAmount).toFixed(2),
            notes: note(held.notes, received),
          }, transaction)
        : await commitmentService.create({
            fundId: source.fundId,
            investorEntityId: transferee.id,
            investorClassId: source.investorClassId,
            commitmentAmount: amount.toFixed(2),
            commitmentDate: transfer.effectiveDate,
            closingId: source.closingId ?? undefined,
            notes: received,
          }, transaction);
      const capitalCalled = moved.capitalCalled.plus(target.capitalCalled);
      await target.update({
        capitalCalled: capitalCalled.toFixed(2),
        capitalReturned: moved.capitalReturned.plus(target.capitalReturned).toFixed(2),
        preferredReturn: moved.preferredReturn.plus(target.preferredReturn).toFixed(2),
        carriedInterest: moved.carriedInterest.plus(target.carriedInterest).toFixed(2),
        unfundedCommitment: new Decimal(target.commitmentAmount).minus(capitalCalled).toFixed(2),
        lastUpdated: new Date(),
      }, { transaction });
      await moveHoldings.give(rows, target, transfer.id, transaction);

      await transfer.update({
        status: 'completed',
        currentStep: 'completion',
        completedAt: new Date(),
        transferType: full ? 'full' : 'partial',
        transferAmount: amount.toFixed(2),
        transferPercentage: fraction.toFixed(4),
        metadata: {
          ...(transfer.metadata || {}),
          result: {
            transfereeCommitmentId: target.id,
            commitmentAmount: amount.toFixed(2),
            capitalCalled: moved.capitalCalled.toFixed(2),
            capitalReturned: moved.capitalReturned.toFixed(2),
            unfundedCommitment: amount.minus(moved.capitalCalled).toFixed(2),
          },
        },
      }, { transaction });
    });
    return this.get(id);
  }

  private async locked(id: number, transaction: DbTransaction): Promise<InvestorTransfer> {
    const transfer = await InvestorTransfer.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!transfer) {
      throw new AppError('Transfer not found', 404);
    }
    return transfer;
  }

  private async source(commitmentId: number, transaction?: DbTransaction, lock = false): Promise<Commitment> {
    const commitment = await Commitment.findByPk(commitmentId, {
      transaction,
      ...(lock && transaction ? { lock: transaction.LOCK.UPDATE } : {}),
    });
    if (!commitment) {
      throw new AppError('Commitment not found', 404);
    }
    return commitment;
  }

  private amountOf(input: Pick<NewTransfer, 'transferAmount' | 'transferPercentage'>, commitment: Commitment): Decimal {
    if ((input.transferAmount === undefined) === (input.transferPercentage === undefined)) {
      throw new AppError('Give the transfer as an amount of commitment or as a percentage of it, not both', 400);
    }
    if (input.transferPercentage !== undefined) {
      const percentage = new Decimal(input.transferPercentage);
      if (!percentage.gt(0) || percentage.gt(100)) {
        throw new AppError('The percentage to transfer must be above 0 and at most 100', 400);
      }
      return cents(percentage.div(100).times(commitment.commitmentAmount));
    }
    return new Decimal(input.transferAmount as string);
  }

  private amountNow(transfer: InvestorTransfer, commitment: Commitment): Decimal {
    return transfer.metadata?.basis === 'percentage'
      ? this.amountOf({ transferPercentage: transfer.metadata.percentage }, commitment)
      : new Decimal(transfer.transferAmount || 0);
  }

  private heldBy(investorEntityId: number, source: Commitment, transaction?: DbTransaction) {
    return Commitment.findOne({
      where: {
        fundId: source.fundId, investorEntityId, investorClassId: source.investorClassId,
        status: { [Op.in]: ['pending', 'active', 'suspended'] },
      },
      transaction,
    });
  }

  /** Every reason a transfer is refused. Run when it is drafted, approved and completed. */
  private async check(
    commitment: Commitment,
    amount: Decimal,
    effectiveDate: string | Date,
    transfereeId: number | undefined,
    transaction?: DbTransaction
  ): Promise<void> {
    const fund = await Fund.findByPk(commitment.fundId, { transaction });
    if (fund?.status === 'closed') {
      throw new AppError(`${fund.name} is closed, so its commitments can no longer be transferred`, 400);
    }
    if (commitment.status === 'terminated') {
      throw new AppError('This commitment is terminated, so nothing can be transferred from it', 400);
    }
    if (commitment.status === 'pending') {
      throw new AppError('This commitment waits on a close that is not finalized, so it cannot be transferred yet', 400);
    }
    if (!amount.gt(0)) {
      throw new AppError('The amount to transfer must be greater than zero', 400);
    }
    if (amount.gt(commitment.commitmentAmount)) {
      throw new AppError(
        `A transfer of ${money(amount)} is more than the transferor's commitment of ${money(commitment.commitmentAmount)}`,
        400
      );
    }
    if (transfereeId !== undefined) {
      if (transfereeId === commitment.investorEntityId) {
        throw new AppError('The transferee must be a different investor from the transferor', 400);
      }
      if (!(await InvestorEntity.findByPk(transfereeId, { transaction }))) {
        throw new AppError('Transferee not found', 404);
      }
      const held = await this.heldBy(transfereeId, commitment, transaction);
      if (held && held.status !== 'active') {
        const investorClass = await InvestorClass.findByPk(commitment.investorClassId, { transaction });
        throw new AppError(
          `The transferee's commitment in class ${investorClass?.name} is ${held.status}, so it cannot take a transfer`,
          400
        );
      }
    }

    const inDraftClose = await ClosingLine.findOne({
      where: { commitmentId: commitment.id },
      include: [{ model: Closing, as: 'closing', required: true, where: { status: 'draft' } }],
      transaction,
    });
    if (inDraftClose) {
      throw new AppError(
        `This commitment is being increased in close ${(inDraftClose as any).closing.closingNumber}, which is not finalized. Finalize the close or remove the increase first.`,
        400
      );
    }

    const callWhere = { model: CapitalActivity, as: 'capitalActivity', required: true };
    const outstanding = await CapitalAllocation.findOne({
      where: { commitmentId: commitment.id, status: { [Op.notIn]: ['paid', 'waived'] } },
      include: [{ ...callWhere, where: { status: 'approved' } }],
      transaction,
    });
    if (outstanding) {
      const activity = (outstanding as any).capitalActivity as CapitalActivity;
      const due = new Decimal(outstanding.allocationAmount).minus(outstanding.paidAmount || 0);
      throw new AppError(
        `Capital call ${activity.eventNumber} is outstanding on this commitment (${money(due)} unpaid). Collect or cancel it before the transfer.`,
        400
      );
    }

    const unpaid = await DistributionAllocation.findOne({
      where: { commitmentId: commitment.id, status: { [Op.notIn]: ['paid', 'cancelled'] } },
      include: [{ ...callWhere, where: { status: 'approved' } }],
      transaction,
    });
    if (unpaid) {
      throw new AppError(
        `Distribution ${(unpaid as any).capitalActivity.eventNumber} has not been paid out on this commitment yet. Pay it out or cancel it before the transfer.`,
        400
      );
    }

    const completed = { ...callWhere, where: { status: 'completed' } };
    const options = { where: { commitmentId: commitment.id }, include: [completed], transaction };
    const activities: CapitalActivity[] = [
      ...(await CapitalAllocation.findAll(options)),
      ...(await DistributionAllocation.findAll(options)),
    ].map((row: any) => row.capitalActivity);
    const latest = activities.sort((a, b) => day(b.eventDate).localeCompare(day(a.eventDate)))[0];
    if (latest && day(effectiveDate) < day(latest.eventDate)) {
      throw new AppError(
        `The transfer cannot take effect on ${day(effectiveDate)}: ${latest.eventNumber} of ${day(latest.eventDate)} is already completed ` +
          'on this commitment. Date the transfer on or after it.',
        400
      );
    }
  }
}

export default new TransferService();
