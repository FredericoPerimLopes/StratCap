// Drawdowns go pending -> approved -> funded, with rejected and cancelled as exits.
// Only funding changes the facility's balances.
import { Transaction } from 'sequelize';
import { Decimal } from 'decimal.js';
import { CreditDrawdown } from '../models/CreditDrawdown';
import { CreditFacility } from '../models/CreditFacility';
import User from '../models/User';
import { AppError } from '../middleware/errorHandler';
import NotificationService from './NotificationService';
import { lowestCommitmentFrom } from './creditAccrual';
import { drawdownFunded } from './ledgerPosting';
import { assertActivityDay, assertNotFuture, fromDay, loadLedger, lockFacility, toDay } from './creditLedger';

export interface DrawdownRequest {
  facilityId: number;
  requestedBy: number;
  drawdownAmount: string;
  purpose: string;
  notes?: string;
}

// Never the whole user row: it holds the password hash.
const userSummary = ['id', 'firstName', 'lastName'];

function assertCanDraw(facility: CreditFacility, amount: Decimal): void {
  if (facility.facilityStatus !== 'active') throw new AppError(`Facility is ${facility.facilityStatus}, not active`, 400);
  if (toDay(new Date()) > toDay(facility.maturityDate)) throw new AppError('Facility has passed its maturity date', 400);

  const available = facility.getAvailableAmountDecimal();
  if (amount.greaterThan(available)) {
    throw new AppError(`Amount of ${amount.toFixed(2)} exceeds the ${available.toFixed(2)} available`, 400);
  }
  const base = facility.getBorrowingBaseLimitDecimal();
  if (facility.borrowingBaseRequired && base.greaterThan(0) && facility.getOutstandingBalanceDecimal().plus(amount).greaterThan(base)) {
    throw new AppError(`Drawdown would exceed the borrowing base of ${base.toFixed(2)}`, 400);
  }
}

export class DrawdownService {
  private notificationService = new NotificationService();

  async requestDrawdown(request: DrawdownRequest, transaction: Transaction): Promise<CreditDrawdown> {
    const facility = await lockFacility(request.facilityId, transaction);
    assertCanDraw(facility, new Decimal(request.drawdownAmount));

    const drawdown = await CreditDrawdown.create({
      facilityId: facility.id,
      requestedBy: request.requestedBy,
      drawdownAmount: request.drawdownAmount,
      requestDate: new Date(),
      purpose: request.purpose,
      priority: 'medium',
      status: 'pending',
      fees: {},
      documents: [],
      complianceChecks: {},
      relatedTransactions: [],
      metadata: request.notes ? { notes: request.notes } : {},
    }, { transaction });

    await this.notify('drawdown_requested', 'New drawdown request', facility, drawdown);
    return drawdown;
  }

  async approveDrawdown(id: number, userId: number, notes: string | undefined, transaction: Transaction): Promise<CreditDrawdown> {
    const { drawdown, facility } = await this.lock(id, ['pending'], 'approved', transaction);
    await drawdown.update({ status: 'approved', approvedBy: userId, approvalDate: new Date(), approvalNotes: notes }, { transaction });
    await this.notify('drawdown_approved', 'Drawdown approved', facility, drawdown);
    return drawdown;
  }

  async rejectDrawdown(id: number, userId: number, reason: string, transaction: Transaction): Promise<CreditDrawdown> {
    const { drawdown, facility } = await this.lock(id, ['pending'], 'rejected', transaction);
    await drawdown.update({ status: 'rejected', approvedBy: userId, approvalDate: new Date(), rejectionReason: reason }, { transaction });
    await this.notify('drawdown_rejected', 'Drawdown rejected', facility, drawdown);
    return drawdown;
  }

  async cancelDrawdown(id: number, userId: number, transaction: Transaction): Promise<CreditDrawdown> {
    const { drawdown, facility } = await this.lock(id, ['pending', 'approved'], 'cancelled', transaction);
    await drawdown.update({
      status: 'cancelled',
      metadata: { ...drawdown.metadata, cancelledBy: userId, cancelledDate: new Date() },
    }, { transaction });
    await this.notify('drawdown_cancelled', 'Drawdown cancelled', facility, drawdown);
    return drawdown;
  }

  async fundDrawdown(
    id: number,
    userId: number,
    funding: { fundingDate?: Date; fundingReference?: string },
    transaction: Transaction
  ): Promise<CreditDrawdown> {
    const { drawdown, facility } = await this.lock(id, ['approved'], 'funded', transaction);
    const amount = new Decimal(drawdown.drawdownAmount);
    assertCanDraw(facility, amount);

    const day = toDay(funding.fundingDate ?? new Date());
    assertNotFuture(day, 'Funding');
    const ledger = await loadLedger(facility, day, transaction);
    assertActivityDay(facility, ledger, day, 'Funding');

    const outstanding = facility.getOutstandingBalanceDecimal().plus(amount);
    // A backdated draw must also fit the commitment as it stood then, which may be smaller than today's.
    const commitmentSince = lowestCommitmentFrom(ledger.terms, day);
    if (outstanding.greaterThan(commitmentSince)) {
      throw new AppError(
        `Funding on ${day} would draw ${outstanding.toFixed(2)} against a commitment of ${commitmentSince.toFixed(2)} in force since then`,
        400
      );
    }
    await facility.update({
      outstandingBalance: outstanding.toFixed(2),
      availableAmount: facility.getTotalCommitmentDecimal().minus(outstanding).toFixed(2),
    }, { transaction });

    await drawdown.update({
      status: 'funded',
      fundingDate: fromDay(day),
      interestStartDate: fromDay(day),
      fundingReference: funding.fundingReference,
      utilizationAfterDrawdown: outstanding.dividedBy(facility.totalCommitment).times(100).toFixed(4),
      metadata: { ...drawdown.metadata, fundedBy: userId },
    }, { transaction });

    await drawdownFunded(drawdown, facility, transaction);
    await this.notify('drawdown_funded', 'Drawdown funded', facility, drawdown);
    return drawdown;
  }

  async getDrawdownsByFacility(facilityId: number, status?: string, limit = 50): Promise<CreditDrawdown[]> {
    return CreditDrawdown.findAll({
      where: status ? { facilityId, status } : { facilityId },
      order: [['id', 'DESC']],
      limit,
      include: [
        { model: User, as: 'requestedByUser', attributes: userSummary },
        { model: User, as: 'approvedByUser', attributes: userSummary },
      ],
    });
  }

  // Locks the facility, then reads the drawdown, so its status cannot change underneath us.
  private async lock(id: number, from: string[], to: string, transaction: Transaction) {
    const drawdown = await CreditDrawdown.findByPk(id, { transaction });
    if (!drawdown) throw new AppError(`Drawdown ${id} not found`, 404);
    const facility = await lockFacility(drawdown.facilityId, transaction);
    await drawdown.reload({ transaction });
    if (!from.includes(drawdown.status)) {
      throw new AppError(`A ${drawdown.status} drawdown cannot be ${to}`, 400);
    }
    return { drawdown, facility };
  }

  private async notify(type: string, title: string, facility: CreditFacility, drawdown: CreditDrawdown): Promise<void> {
    await this.notificationService.sendNotification({
      type,
      title,
      message: `${title}: ${drawdown.drawdownAmount} on "${facility.facilityName}"`,
      recipients: ['credit_team', 'fund_managers'],
      metadata: { drawdownId: drawdown.id, facilityId: facility.id },
    });
  }
}
