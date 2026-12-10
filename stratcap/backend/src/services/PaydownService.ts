// Paydowns go pending -> completed, with cancelled as the exit. A payment is applied to
// fees, then interest, then principal. The split is worked out again when the paydown is
// processed, because what is owed can change while it waits.
import { Transaction } from 'sequelize';
import { Decimal } from 'decimal.js';
import { CreditPaydown } from '../models/CreditPaydown';
import { CreditFacility } from '../models/CreditFacility';
import User from '../models/User';
import { AppError } from '../middleware/errorHandler';
import NotificationService from './NotificationService';
import { allocatePayment, Allocation, computePosition } from './creditAccrual';
import { paydownProcessed } from './ledgerPosting';
import { assertActivityDay, assertNotFuture, fromDay, loadLedger, lockFacility, toDay } from './creditLedger';

export interface PaydownRequest {
  facilityId: number;
  initiatedBy: number;
  paydownAmount: string;
  paymentDate: Date;
  paydownType: 'scheduled' | 'voluntary' | 'mandatory';
  paymentMethod: 'wire' | 'ach' | 'check' | 'internal_transfer';
  purpose?: string;
}

// Never the whole user row: it holds the password hash.
const userSummary = ['id', 'firstName', 'lastName'];

const splitColumns = (split: Allocation, amount: Decimal) => ({
  principalAmount: split.principal.toFixed(2),
  interestAmount: split.interest.toFixed(2),
  feesAmount: split.fees.toFixed(2),
  allocations: {
    principal: split.principal.toFixed(2),
    interest: split.interest.toFixed(2),
    fees: split.fees.toFixed(2),
    total: amount.toFixed(2),
  },
});

export class PaydownService {
  private notificationService = new NotificationService();

  async initiatePaydown(request: PaydownRequest, transaction: Transaction): Promise<CreditPaydown> {
    const facility = await lockFacility(request.facilityId, transaction);
    const day = toDay(request.paymentDate);
    const ledger = await loadLedger(facility, day, transaction);
    assertActivityDay(facility, ledger, day, 'Payment');
    const amount = new Decimal(request.paydownAmount);
    const split = allocatePayment(computePosition(ledger), amount);

    const paydown = await CreditPaydown.create({
      facilityId: facility.id,
      initiatedBy: request.initiatedBy,
      paydownAmount: amount.toFixed(2),
      ...splitColumns(split, amount),
      paymentDate: fromDay(day),
      initiatedDate: new Date(),
      paydownType: request.paydownType,
      paymentMethod: request.paymentMethod,
      status: 'pending',
      purpose: request.purpose,
      accountingEntries: {},
      documents: [],
      approvals: { required: [], completed: [] },
      notifications: {},
      metadata: {},
    }, { transaction });

    await this.notify('paydown_initiated', 'Paydown initiated', facility, paydown);
    return paydown;
  }

  async processPaydown(
    id: number,
    userId: number,
    paymentReference: string | undefined,
    transaction: Transaction
  ): Promise<CreditPaydown> {
    const { paydown, facility } = await this.lock(id, 'completed', transaction);
    const day = toDay(paydown.paymentDate);
    assertNotFuture(day, 'Payment');
    const ledger = await loadLedger(facility, day, transaction);
    assertActivityDay(facility, ledger, day, 'Payment');
    const amount = new Decimal(paydown.paydownAmount);
    const split = allocatePayment(computePosition(ledger), amount);

    const outstanding = facility.getOutstandingBalanceDecimal().minus(split.principal);
    const available = facility.getTotalCommitmentDecimal().minus(outstanding);
    await facility.update({ outstandingBalance: outstanding.toFixed(2), availableAmount: available.toFixed(2) }, { transaction });

    await paydown.update({
      status: 'completed',
      ...splitColumns(split, amount),
      outstandingAfterPaydown: outstanding.toFixed(2),
      availableAfterPaydown: available.toFixed(2),
      processedBy: userId,
      processedDate: new Date(),
      paymentReference,
    }, { transaction });

    await paydownProcessed(paydown, facility, transaction);
    await this.notify('paydown_processed', 'Paydown processed', facility, paydown);
    return paydown;
  }

  async cancelPaydown(id: number, userId: number, transaction: Transaction): Promise<CreditPaydown> {
    const { paydown, facility } = await this.lock(id, 'cancelled', transaction);
    await paydown.update({
      status: 'cancelled',
      metadata: { ...paydown.metadata, cancelledBy: userId, cancelledDate: new Date() },
    }, { transaction });
    await this.notify('paydown_cancelled', 'Paydown cancelled', facility, paydown);
    return paydown;
  }

  async getPaydownsByFacility(facilityId: number, status?: string, limit = 50): Promise<CreditPaydown[]> {
    return CreditPaydown.findAll({
      where: status ? { facilityId, status } : { facilityId },
      order: [['id', 'DESC']],
      limit,
      include: [
        { model: User, as: 'initiatedByUser', attributes: userSummary },
        { model: User, as: 'processedByUser', attributes: userSummary },
      ],
    });
  }

  // Locks the facility, then reads the paydown, so its status cannot change underneath us.
  private async lock(id: number, to: string, transaction: Transaction) {
    const paydown = await CreditPaydown.findByPk(id, { transaction });
    if (!paydown) throw new AppError(`Paydown ${id} not found`, 404);
    const facility = await lockFacility(paydown.facilityId, transaction);
    await paydown.reload({ transaction });
    if (paydown.status !== 'pending') {
      throw new AppError(`A ${paydown.status} paydown cannot be ${to}`, 400);
    }
    return { paydown, facility };
  }

  private async notify(type: string, title: string, facility: CreditFacility, paydown: CreditPaydown): Promise<void> {
    await this.notificationService.sendNotification({
      type,
      title,
      message: `${title}: ${paydown.paydownAmount} on "${facility.facilityName}"`,
      recipients: ['credit_team', 'fund_managers'],
      metadata: { paydownId: paydown.id, facilityId: facility.id },
    });
  }
}
