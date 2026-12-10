import { Decimal } from 'decimal.js';
import { Op, Transaction as DbTransaction } from 'sequelize';
import sequelize from '../db/database';
import CapitalActivity from '../models/CapitalActivity';
import CapitalAllocation from '../models/CapitalAllocation';
import Commitment from '../models/Commitment';
import FeeCalculation from '../models/FeeCalculation';
import FeeCharge from '../models/FeeCharge';
import Fund from '../models/Fund';
import InvestorEntity from '../models/InvestorEntity';
import { AppError } from '../middleware/errorHandler';
import { ensureFeeCharges } from './feeInvestorShares';
import { feePaid } from './ledgerPosting';

/**
 * How a posted management fee reaches investors and gets paid.
 *
 *   posted ──bill──▶ billed ──every allocation of the call paid──▶ paid
 *   posted ──mark paid (from fund cash)──────────────────────────▶ paid
 *   billed ──remove from a draft call, or the call is cancelled or deleted──▶ posted
 *
 * Billing adds each investor's share of the fee to its allocation on a draft capital call. The
 * allocation's `allocationAmount` stays the total due; `feeAmount` is the part of it that is fee.
 * Fees count against the commitment unless the fund calls them on top (`feesOutsideCommitment`).
 */

export interface BillOptions {
  /** An existing draft call of the same fund. Leave out to create a new draft call for the fee. */
  capitalActivityId?: number;
  eventNumber?: string;
  eventDate?: string | Date;
  dueDate?: string | Date;
  description?: string;
}

const cents = (value: Decimal.Value | null | undefined) => new Decimal(value || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const money = (value: Decimal.Value) => new Decimal(value).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const ratio = (part: Decimal, whole: Decimal.Value) => (new Decimal(whole).gt(0) ? part.dividedBy(whole).toFixed(6) : '0');

/** A billed or paid fee cannot be reversed: it sits on a capital call, or the money has moved. */
export function assertFeeReversible(fee: FeeCalculation): void {
  if (fee.status === 'billed') {
    throw new AppError(
      `Fee calculation ${fee.id} is billed in capital call ${fee.capitalActivityId}. Remove it from the draft call before reversing it.`,
      409,
    );
  }
  if (fee.status === 'paid') {
    throw new AppError(`Fee calculation ${fee.id} is paid, so it cannot be reversed`, 409);
  }
}

/** The fee on a capital call is the total of the fees billed in it, never a typed number. */
export function assertNoTypedCallFee(feeAmount: unknown, billed: Decimal.Value = 0): void {
  if (feeAmount === undefined || feeAmount === null || feeAmount === '') return;
  if (!new Decimal(String(feeAmount)).equals(cents(billed))) {
    throw new AppError(
      'The fee on a capital call comes from posted fee calculations and cannot be typed. ' +
        'Leave feeAmount out and bill the fee in the call (feeCalculationIds, or "Bill in a capital call" on the fee screen).',
      400,
    );
  }
}

/** The part of the money paid on an allocation that uses up the investor's commitment. Fees outside commitment are settled first. */
export function commitmentPortionOfPayment(allocation: CapitalAllocation, paidTotal: Decimal.Value): Decimal {
  return Decimal.max(new Decimal(paidTotal).minus(allocation.feeOutsideCommitment || 0), 0);
}

/**
 * The one place a fee becomes paid, whether through a capital call or straight from fund cash.
 * Runs inside the caller's transaction.
 */
export async function markFeeCalculationPaid(
  fee: FeeCalculation,
  payment: { paidDate: Date; method: 'capital_call' | 'fund_cash'; reference?: string },
  transaction: DbTransaction,
): Promise<FeeCalculation> {
  // Dr management fee payable / Cr cash for the net fee, dated the day it was paid. A closed period refuses it (409).
  await feePaid(fee, payment.paidDate, transaction);
  return fee.update({
    status: 'paid',
    paidAt: payment.paidDate,
    metadata: {
      ...(fee.metadata || {}),
      payment: { method: payment.method, reference: payment.reference ?? null, paidDate: payment.paidDate.toISOString().slice(0, 10) },
    },
  }, { transaction });
}

class FeeBillingService {
  /** Bills a posted fee in a capital call: a new draft call for the fee, or an existing draft call of the fund. */
  async billFeeInCapitalCall(feeCalculationId: number, options: BillOptions, userId?: number) {
    return sequelize.transaction(async (transaction) => {
      const fee = await this.billable(feeCalculationId, transaction);
      const call = options.capitalActivityId
        ? await this.draftCall(options.capitalActivityId, fee.fundId, transaction)
        : await this.newDraftCall(fee, options, userId, transaction);
      await this.attach(fee, call, transaction);
      return { calculation: fee, capitalActivity: call };
    });
  }

  /** Bills several posted fees into one draft call, all or none. */
  async billFeesInCall(feeCalculationIds: number[], capitalActivityId: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      for (const id of [...new Set(feeCalculationIds)]) {
        const fee = await this.billable(id, transaction);
        await this.attach(fee, await this.draftCall(capitalActivityId, fee.fundId, transaction), transaction);
      }
    });
  }

  /** Refuses before a call is created for fees that could not be billed in it. */
  async assertBillable(feeCalculationIds: number[], fundId: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      for (const id of feeCalculationIds) {
        const fee = await this.billable(id, transaction);
        if (fee.fundId !== Number(fundId)) {
          throw new AppError(`Fee calculation ${id} belongs to another fund`, 400);
        }
      }
    });
  }

  /** Takes a billed fee back off its draft call. The fee is posted again and can be billed elsewhere or reversed. */
  async removeFeeFromCapitalCall(feeCalculationId: number) {
    return sequelize.transaction(async (transaction) => {
      const lock = transaction.LOCK.UPDATE;
      const fee = await FeeCalculation.findByPk(feeCalculationId, { transaction, lock });
      if (!fee) throw new AppError('Fee calculation not found', 404);
      if (fee.status !== 'billed' || !fee.capitalActivityId) {
        throw new AppError(`Fee calculation ${fee.id} is ${fee.status}; it is not billed in a capital call`, 409);
      }
      const call = await CapitalActivity.findByPk(fee.capitalActivityId, { transaction, lock });
      if (!call) throw new AppError('Capital call not found', 404);
      if (call.status !== 'draft') {
        throw new AppError(
          `Capital call ${call.eventNumber} is ${call.status}. A fee can only be removed from a draft call; cancelling the call releases its fees.`,
          409,
        );
      }

      const charges = await FeeCharge.findAll({ where: { feeCalculationId: fee.id, capitalAllocationId: { [Op.ne]: null } }, transaction, lock });
      let removed = new Decimal(0);
      for (const charge of charges) {
        const share = cents(charge.chargeAmount);
        const allocation = await CapitalAllocation.findByPk(charge.capitalAllocationId as number, { transaction, lock });
        const wasOutside = Boolean(charge.metadata?.billedOutsideCommitment);
        const metadata = { ...(charge.metadata || {}) };
        delete metadata.billedOutsideCommitment;
        await charge.update({ capitalAllocationId: null, status: 'pending', dueDate: null as any, metadata }, { transaction });
        removed = removed.plus(share);
        if (!allocation) continue;
        const amount = cents(allocation.allocationAmount).minus(share);
        if (!amount.gt(0)) {
          await allocation.destroy({ transaction });
          continue;
        }
        await allocation.update({
          allocationAmount: amount.toFixed(2),
          feeAmount: cents(allocation.feeAmount).minus(share).toFixed(2),
          feeOutsideCommitment: wasOutside ? cents(allocation.feeOutsideCommitment).minus(share).toFixed(2) : allocation.feeOutsideCommitment,
        }, { transaction });
      }

      const left = await CapitalAllocation.findAll({ where: { capitalActivityId: call.id }, transaction, lock });
      await fee.update({ status: 'posted', capitalActivityId: null, billedAt: null }, { transaction });
      // A call that was created only to carry fees goes with its last fee.
      if (left.length === 0 && call.metadata?.allocationMethod === 'fee_billing') {
        await call.destroy({ transaction });
        return { calculation: fee, capitalActivity: null };
      }
      await this.retotal(call, left, removed.negated(), transaction);
      return { calculation: fee, capitalActivity: call };
    });
  }

  /**
   * Puts the fees billed in a call back to posted, because the call is being cancelled or deleted.
   * Runs inside that transaction, before the allocations are waived or removed.
   */
  async releaseFeesFromCall(capitalActivityId: number, transaction: DbTransaction): Promise<void> {
    const fees = await FeeCalculation.findAll({ where: { capitalActivityId, status: 'billed' }, transaction, lock: transaction.LOCK.UPDATE });
    for (const fee of fees) {
      await FeeCharge.update(
        { capitalAllocationId: null, status: 'pending' },
        { where: { feeCalculationId: fee.id }, transaction },
      );
      await fee.update({ status: 'posted', capitalActivityId: null, billedAt: null }, { transaction });
    }
  }

  /**
   * Called when money is recorded on a capital call allocation. Once the allocation is paid in
   * full its fee shares are paid, and a fee whose every share is paid becomes paid.
   */
  async settleFeesOnAllocation(allocation: CapitalAllocation, paidDate: Date, transaction: DbTransaction): Promise<void> {
    if (allocation.status !== 'paid' || !cents(allocation.feeAmount).gt(0)) return;
    const lock = transaction.LOCK.UPDATE;
    const charges = await FeeCharge.findAll({ where: { capitalAllocationId: allocation.id, status: { [Op.ne]: 'paid' } }, transaction, lock });
    for (const charge of charges) {
      await charge.update({
        paidAmount: charge.chargeAmount,
        remainingAmount: '0',
        status: 'paid',
        paymentReference: `capital-allocation-${allocation.id}`,
      }, { transaction });
    }
    for (const feeId of new Set(charges.map((charge) => charge.feeCalculationId))) {
      // Locking the fee makes two last payments take turns, so one of them sees every share paid.
      const fee = await FeeCalculation.findByPk(feeId, { transaction, lock });
      const open = await FeeCharge.count({ where: { feeCalculationId: feeId, status: { [Op.ne]: 'paid' } }, transaction });
      if (fee && fee.status === 'billed' && open === 0) {
        await markFeeCalculationPaid(fee, { paidDate, method: 'capital_call', reference: `capital-activity-${allocation.capitalActivityId}` }, transaction);
      }
    }
  }

  /** A posted fee the manager took straight from fund cash, without calling it from investors. */
  async markFeePaidFromFundCash(feeCalculationId: number, payment: { paidDate?: string | Date; reference?: string }) {
    const paidDate = payment.paidDate ? new Date(payment.paidDate) : new Date();
    if (Number.isNaN(paidDate.getTime())) throw new AppError('A valid paid date is required', 400);
    return sequelize.transaction(async (transaction) => {
      const fee = await FeeCalculation.findByPk(feeCalculationId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!fee) throw new AppError('Fee calculation not found', 404);
      if (fee.status === 'billed') {
        throw new AppError(
          `Fee calculation ${fee.id} is billed in capital call ${fee.capitalActivityId}; it becomes paid when that call is paid`,
          409,
        );
      }
      if (fee.status !== 'posted') {
        throw new AppError(`Fee calculation ${fee.id} is ${fee.status}; only a posted fee can be marked paid`, 409);
      }
      if (fee.isAccrual) {
        throw new AppError(`Fee calculation ${fee.id} is an accrual, not an amount due, so it cannot be paid`, 400);
      }
      const charges = await ensureFeeCharges(fee, transaction);
      for (const charge of charges) {
        await charge.update({
          paidAmount: charge.chargeAmount,
          remainingAmount: '0',
          status: 'paid',
          paymentReference: payment.reference || 'fund-cash',
        }, { transaction });
      }
      return markFeeCalculationPaid(fee, { paidDate, method: 'fund_cash', reference: payment.reference }, transaction);
    });
  }

  /** A fee with each investor's share, where each share is billed, and the fund's fee terms. */
  async detail(feeCalculationId: number) {
    const fee = await FeeCalculation.findByPk(feeCalculationId, {
      include: [
        {
          model: FeeCharge,
          as: 'charges',
          include: [
            { model: InvestorEntity, as: 'investor', attributes: ['id', 'name', 'legalName'] },
            { model: CapitalAllocation, as: 'capitalAllocation', attributes: ['id', 'allocationAmount', 'feeAmount', 'paidAmount', 'status'] },
          ],
        },
        { model: CapitalActivity, as: 'capitalCall', attributes: ['id', 'eventNumber', 'status', 'eventDate', 'dueDate', 'totalAmount', 'feeAmount'] },
        { model: Fund, as: 'fund', attributes: ['id', 'name', 'managementFeeRate', 'investmentPeriodEnd', 'postPeriodFeeRate', 'postPeriodFeeBasis', 'feesOutsideCommitment'] },
      ],
      order: [[{ model: FeeCharge, as: 'charges' }, 'id', 'ASC']],
    });
    if (!fee) throw new AppError('Fee calculation not found', 404);
    return fee;
  }

  /** What can go on a capital call of the fund: its posted, unbilled fees and its draft calls. */
  async billableForFund(fundId: number): Promise<{ fees: FeeCalculation[]; draftCalls: CapitalActivity[] }> {
    const fees = await FeeCalculation.findAll({
      where: { fundId, feeType: 'management', status: 'posted', isAccrual: false, netFeeAmount: { [Op.gt]: 0 } },
      order: [['period_start_date', 'ASC']],
    });
    const draftCalls = await CapitalActivity.findAll({
      where: { fundId, eventType: 'capital_call', status: 'draft' },
      order: [['eventDate', 'DESC'], ['id', 'DESC']],
    });
    return { fees, draftCalls };
  }

  /** The fee, locked, or the reason it cannot be billed. */
  private async billable(id: number, transaction: DbTransaction): Promise<FeeCalculation> {
    const fee = await FeeCalculation.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!fee) throw new AppError('Fee calculation not found', 404);
    if (fee.feeType !== 'management') {
      throw new AppError('Only a management fee is billed in a capital call', 400);
    }
    if (fee.status === 'billed') {
      throw new AppError(`Fee calculation ${fee.id} is already billed in capital call ${fee.capitalActivityId}. A fee is billed once.`, 409);
    }
    if (fee.status !== 'posted') {
      throw new AppError(`Fee calculation ${fee.id} is ${fee.status}; only a posted fee can be billed in a capital call`, 409);
    }
    if (fee.isAccrual) {
      throw new AppError(`Fee calculation ${fee.id} is an accrual, not an amount due, so it cannot be billed`, 400);
    }
    if (!cents(fee.netFeeAmount).gt(0)) {
      throw new AppError(`Fee calculation ${fee.id} has nothing to bill: its net fee is ${money(fee.netFeeAmount)}`, 400);
    }
    return fee;
  }

  private async draftCall(capitalActivityId: number, fundId: number, transaction: DbTransaction): Promise<CapitalActivity> {
    const call = await CapitalActivity.findByPk(capitalActivityId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!call) throw new AppError('Capital call not found', 404);
    if (call.eventType !== 'capital_call') throw new AppError('A fee can only be billed in a capital call', 400);
    if (call.fundId !== fundId) throw new AppError(`Capital call ${call.eventNumber} belongs to another fund`, 400);
    if (call.status !== 'draft') {
      throw new AppError(`Capital call ${call.eventNumber} is ${call.status}; a fee can only be added to a draft call`, 409);
    }
    return call;
  }

  private async newDraftCall(fee: FeeCalculation, options: BillOptions, userId: number | undefined, transaction: DbTransaction): Promise<CapitalActivity> {
    const fund = await Fund.findByPk(fee.fundId, { transaction });
    if (!fund) throw new AppError('Fund not found', 404);
    if (fund.status === 'closed') throw new AppError(`${fund.name} is closed, so no capital call can be created for it`, 400);
    const eventDate = options.eventDate ? new Date(options.eventDate) : new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
    const dueDate = options.dueDate ? new Date(options.dueDate) : new Date(eventDate.getTime() + 14 * 86_400_000);
    if (Number.isNaN(eventDate.getTime()) || Number.isNaN(dueDate.getTime())) throw new AppError('A valid call date and due date are required', 400);
    if (dueDate < eventDate) throw new AppError('The due date must be on or after the call date', 400);

    const taken = async (eventNumber: string) => Boolean(await CapitalActivity.findOne({ where: { fundId: fee.fundId, eventNumber }, transaction }));
    let eventNumber = options.eventNumber?.trim();
    if (eventNumber) {
      if (await taken(eventNumber)) throw new AppError(`${fund.name} already has a capital activity numbered ${eventNumber}`, 409);
    } else {
      eventNumber = `FEE-${fee.id}`;
      for (let n = 2; await taken(eventNumber); n += 1) eventNumber = `FEE-${fee.id}-${n}`;
    }
    return CapitalActivity.create({
      fundId: fee.fundId,
      eventType: 'capital_call',
      eventNumber,
      eventDate,
      dueDate,
      description: options.description?.trim() || fee.description || 'Management fee',
      status: 'draft',
      totalAmount: '0',
      baseAmount: '0',
      feeAmount: '0',
      expenseAmount: '0',
      currency: fund.currency,
      purpose: 'Management fee',
      metadata: { allocationMethod: 'fee_billing', createdBy: userId ?? null },
    }, { transaction });
  }

  /** Adds each investor's share of the fee to its allocation on the call, creating the allocation when the call has none for it. */
  private async attach(fee: FeeCalculation, call: CapitalActivity, transaction: DbTransaction): Promise<void> {
    const lock = transaction.LOCK.UPDATE;
    const fund = await Fund.findByPk(fee.fundId, { transaction });
    const outside = Boolean(fund?.feesOutsideCommitment);
    const charges = await ensureFeeCharges(fee, transaction);
    if (charges.length === 0) {
      throw new AppError(`Fee calculation ${fee.id} has no investors to bill: the fund has no commitments in its basis`, 400);
    }
    const allocations = await CapitalAllocation.findAll({ where: { capitalActivityId: call.id }, transaction, lock });
    const byCommitment = new Map(allocations.map((allocation) => [allocation.commitmentId, allocation]));

    for (const charge of charges) {
      const share = cents(charge.chargeAmount);
      const commitment = await Commitment.findByPk(charge.commitmentId as number, {
        include: [{ model: InvestorEntity, as: 'investorEntity', attributes: ['name'] }],
        transaction,
      });
      if (!commitment) throw new AppError(`Commitment ${charge.commitmentId} of fee calculation ${fee.id} no longer exists`, 409);
      let allocation = byCommitment.get(commitment.id);
      if (!outside) {
        const inside = cents(allocation?.allocationAmount).minus(cents(allocation?.feeOutsideCommitment)).plus(share);
        if (inside.gt(commitment.unfundedCommitment)) {
          throw new AppError(
            `${(commitment as any).investorEntity?.name || `Commitment ${commitment.id}`} would be called ${money(inside)} on ${call.eventNumber}, ` +
              `more than its unfunded commitment of ${money(commitment.unfundedCommitment)}. ` +
              'Lower the call, or set the fund to charge fees outside commitment.',
            400,
          );
        }
      }
      if (!allocation) {
        allocation = await CapitalAllocation.create({
          capitalActivityId: call.id,
          commitmentId: commitment.id,
          fundId: commitment.fundId,
          investorEntityId: commitment.investorEntityId,
          investorClassId: commitment.investorClassId,
          allocationAmount: '0',
          percentageOfCommitment: '0',
          percentageOfTotal: '0',
          allocationDate: call.eventDate,
          dueDate: call.dueDate,
          status: 'pending',
          calculations: { source: 'fee_billing' },
        }, { transaction });
        allocations.push(allocation);
        byCommitment.set(commitment.id, allocation);
      }
      const amount = cents(allocation.allocationAmount).plus(share);
      await allocation.update({
        allocationAmount: amount.toFixed(2),
        feeAmount: cents(allocation.feeAmount).plus(share).toFixed(2),
        feeOutsideCommitment: cents(allocation.feeOutsideCommitment).plus(outside ? share : 0).toFixed(2),
        percentageOfCommitment: ratio(amount, commitment.commitmentAmount),
      }, { transaction });
      await charge.update({
        capitalAllocationId: allocation.id,
        status: 'invoiced',
        dueDate: call.dueDate,
        metadata: { ...(charge.metadata || {}), billedOutsideCommitment: outside },
      }, { transaction });
    }

    const billed = charges.reduce((sum, charge) => sum.plus(charge.chargeAmount), new Decimal(0));
    await this.retotal(call, allocations, billed, transaction);
    await fee.update({ status: 'billed', capitalActivityId: call.id, billedAt: new Date() }, { transaction });
  }

  /** Moves the call's total and fee by `change`, then restates each allocation's share of the call. */
  private async retotal(call: CapitalActivity, allocations: CapitalAllocation[], change: Decimal, transaction: DbTransaction): Promise<void> {
    const total = cents(call.totalAmount).plus(change);
    await call.update({ totalAmount: total.toFixed(2), feeAmount: cents(call.feeAmount).plus(change).toFixed(2) }, { transaction });
    for (const allocation of allocations) {
      await allocation.update({ percentageOfTotal: ratio(cents(allocation.allocationAmount), total) }, { transaction });
    }
  }
}

export default new FeeBillingService();
