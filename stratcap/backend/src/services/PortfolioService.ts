import { Decimal } from 'decimal.js';
import { Op, Transaction as SequelizeTransaction } from 'sequelize';
import sequelize from '../db/database';
import Fund from '../models/Fund';
import Investment from '../models/Investment';
import InvestmentEvent from '../models/InvestmentEvent';
import { AppError } from '../middleware/errorHandler';
import * as ledgerPosting from './ledgerPosting';

const day = (value: Date | string) => new Date(value).toISOString().slice(0, 10);
const money = (value: unknown, field: string): Decimal => {
  let amount: Decimal;
  try {
    amount = new Decimal(value as string);
  } catch {
    throw new AppError(`${field} must be a number`, 400);
  }
  if (!amount.isFinite()) throw new AppError(`${field} must be a number`, 400);
  return amount.toDecimalPlaces(2);
};

export interface HoldingValue {
  /** Fair value still held on the date. */
  unrealized: Decimal;
  /** Cash received from realizations up to the date. */
  realized: Decimal;
  status: Investment['status'];
  exitDate?: string;
}

/**
 * Replays an investment's events up to `asOf`. Until the first event the holding is worth its
 * cost; each valuation, realization or write-off sets what is still held from its date on.
 * Events on the same date apply in the order they were recorded.
 */
export function holdingValue(investment: Investment, events: InvestmentEvent[], asOf?: string): HoldingValue {
  const through = asOf ?? '9999-12-31';
  const state: HoldingValue = {
    unrealized: day(investment.investmentDate) <= through ? new Decimal(investment.initialCost) : new Decimal(0),
    realized: new Decimal(0),
    status: 'active',
  };
  const ordered = [...events].sort((a, b) => (a.eventDate === b.eventDate ? a.id - b.id : a.eventDate < b.eventDate ? -1 : 1));
  for (const event of ordered) {
    if (event.eventDate > through) break;
    if (event.eventType === 'valuation') {
      state.unrealized = new Decimal(event.amount);
    } else if (event.eventType === 'realization') {
      state.realized = state.realized.plus(event.amount);
      state.unrealized = new Decimal(event.remainingValue ?? 0);
      state.status = state.unrealized.isZero() ? 'fully_exited' : 'partially_exited';
      if (state.unrealized.isZero()) state.exitDate = event.eventDate;
    } else {
      state.unrealized = new Decimal(0);
      state.status = 'written_off';
      state.exitDate = event.eventDate;
    }
  }
  return state;
}

export class PortfolioService {
  async list(fundId?: number) {
    const investments = await Investment.findAll({
      where: fundId ? { fundId } : {},
      include: [{ model: InvestmentEvent, as: 'events' }],
      order: [['investmentDate', 'ASC'], ['id', 'ASC']],
    });
    return investments;
  }

  async get(id: number, transaction?: SequelizeTransaction): Promise<Investment> {
    const investment = await Investment.findByPk(id, { include: [{ model: InvestmentEvent, as: 'events' }], transaction });
    if (!investment) throw new AppError('Investment not found', 404);
    return investment;
  }

  /** The investment locked for this transaction, with its events. Postgres cannot lock across the outer join, so they load apart. */
  private async load(id: number, transaction: SequelizeTransaction): Promise<{ investment: Investment; events: InvestmentEvent[] }> {
    const investment = await Investment.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!investment) throw new AppError('Investment not found', 404);
    const events = await InvestmentEvent.findAll({ where: { investmentId: id }, transaction });
    return { investment, events };
  }

  async create(body: Record<string, any>): Promise<Investment> {
    const fund = await Fund.findByPk(body.fundId);
    if (!fund) throw new AppError('Fund not found', 404);
    const cost = money(body.initialCost, 'Initial cost');
    if (!cost.gt(0)) throw new AppError('Initial cost must be above zero', 400);
    const code = String(body.code || '').trim();
    if (await Investment.findOne({ where: { fundId: fund.id, code } })) {
      throw new AppError(`The fund already has an investment with code ${code}`, 409);
    }
    return sequelize.transaction(async (transaction) => this.booked(await Investment.create({
      fundId: fund.id,
      name: String(body.name).trim(),
      code,
      investmentType: body.investmentType,
      sector: body.sector,
      subSector: body.subSector,
      geography: body.geography,
      investmentDate: body.investmentDate,
      initialCost: cost.toFixed(2),
      currentValue: cost.toFixed(2),
      unrealizedValue: cost.toFixed(2),
      totalValue: cost.toFixed(2),
      realizedValue: '0',
      multiple: '1',
      status: 'active',
      description: body.description,
      notes: body.notes,
    }, { transaction }), transaction));
  }

  /** Posts the investment's cost to the fund's ledger, or reposts it after a correction. */
  private async booked(investment: Investment, transaction: SequelizeTransaction): Promise<Investment> {
    await ledgerPosting.investmentRecorded(investment, transaction);
    return investment;
  }

  async update(id: number, body: Record<string, any>): Promise<Investment> {
    return sequelize.transaction(async (transaction) => {
      const { investment, events } = await this.load(id, transaction);
      const changes: Record<string, unknown> = {};
      for (const field of ['name', 'sector', 'subSector', 'geography', 'description', 'notes']) {
        if (body[field] !== undefined) changes[field] = body[field];
      }
      if (body.code !== undefined && body.code !== investment.code) {
        if (await Investment.findOne({ where: { fundId: investment.fundId, code: body.code, id: { [Op.ne]: id } }, transaction })) {
          throw new AppError(`The fund already has an investment with code ${body.code}`, 409);
        }
        changes.code = body.code;
      }
      // Cost and date are what every later value is measured from; once anything is recorded they stay put.
      for (const field of ['initialCost', 'investmentDate', 'investmentType']) {
        if (body[field] === undefined) continue;
        if (events.length && field !== 'investmentType') {
          throw new AppError(`${field === 'initialCost' ? 'Cost' : 'Investment date'} cannot change once a valuation or realization is recorded`, 409);
        }
        changes[field] = field === 'initialCost' ? money(body[field], 'Initial cost').toFixed(2) : body[field];
      }
      if (changes.initialCost !== undefined && !new Decimal(changes.initialCost as string).gt(0)) {
        throw new AppError('Initial cost must be above zero', 400);
      }
      await this.booked(await investment.update(changes, { transaction }), transaction);
      return this.refresh(investment, events, transaction);
    });
  }

  async remove(id: number): Promise<void> {
    await sequelize.transaction(async (transaction) => {
      const { investment, events } = await this.load(id, transaction);
      if (events.length) {
        throw new AppError('An investment with recorded valuations or realizations cannot be deleted', 409);
      }
      await ledgerPosting.investmentRemoved(investment, transaction);
      await investment.destroy({ transaction });
    });
  }

  /** Records a valuation, realization or write-off, then refreshes the investment's stored figures. */
  async record(id: number, eventType: InvestmentEvent['eventType'], body: Record<string, any>, userId?: number): Promise<Investment> {
    return sequelize.transaction(async (transaction) => {
      const { investment, events } = await this.load(id, transaction);
      const eventDate = body.date ? day(body.date) : '';
      if (!eventDate || Number.isNaN(Date.parse(eventDate))) throw new AppError('A valid date is required', 400);
      if (eventDate < day(investment.investmentDate)) throw new AppError('The date is before the investment was made', 400);
      const latest = events.reduce((last, event) => (event.eventDate > last ? event.eventDate : last), '');
      if (eventDate < latest) {
        throw new AppError(`The investment already has an entry on ${latest}; record entries in date order`, 409);
      }
      const now = holdingValue(investment, events);
      if (now.status === 'fully_exited' || now.status === 'written_off') {
        throw new AppError(`The investment is ${now.status.replace('_', ' ')}; nothing more can be recorded`, 409);
      }

      let amount = new Decimal(0);
      let remainingValue: Decimal | null = null;
      if (eventType === 'valuation') {
        amount = money(body.value, 'Value');
        if (amount.isNegative()) throw new AppError('Value cannot be negative', 400);
      } else if (eventType === 'realization') {
        amount = money(body.proceeds, 'Proceeds');
        if (!amount.gt(0)) throw new AppError('Proceeds must be above zero', 400);
        remainingValue = money(body.remainingValue ?? 0, 'Remaining value');
        if (remainingValue.isNegative()) throw new AppError('Remaining value cannot be negative', 400);
      }

      const event = await InvestmentEvent.create({
        investmentId: investment.id,
        fundId: investment.fundId,
        eventType,
        eventDate,
        amount: amount.toFixed(2),
        remainingValue: remainingValue?.toFixed(2) ?? null,
        method: body.method ?? null,
        notes: body.notes ?? null,
        createdBy: userId ?? null,
      }, { transaction });
      await ledgerPosting.investmentEventRecorded(investment, [...events, event], event, transaction);
      return this.refresh(investment, [...events, event], transaction);
    });
  }

  /** Stores the replayed figures on the investment, so lists and older readers see current numbers. */
  private async refresh(investment: Investment, events: InvestmentEvent[], transaction: SequelizeTransaction): Promise<Investment> {
    const now = holdingValue(investment, events);
    const cost = new Decimal(investment.initialCost);
    const total = now.realized.plus(now.unrealized);
    await investment.update({
      currentValue: now.unrealized.toFixed(2),
      unrealizedValue: now.unrealized.toFixed(2),
      realizedValue: now.realized.toFixed(2),
      totalValue: total.toFixed(2),
      multiple: cost.gt(0) ? total.dividedBy(cost).toFixed(4) : '0',
      status: now.status,
      exitDate: now.exitDate ? new Date(now.exitDate) : undefined,
    }, { transaction });
    return this.get(investment.id, transaction);
  }

  /**
   * The fund's portfolio on a date: every investment made by then, valued from its events.
   * This is the value of investments only; the fund's cash and other assets and liabilities
   * are not recorded, so it is the portfolio component of NAV, not the whole NAV.
   */
  async portfolioAsOf(fundId: number, asOf: string) {
    if (Number.isNaN(Date.parse(asOf))) throw new AppError('A valid date is required', 400);
    const fund = await Fund.findByPk(fundId);
    if (!fund) throw new AppError('Fund not found', 404);
    const investments = await Investment.findAll({
      where: { fundId, investmentDate: { [Op.lte]: new Date(`${asOf}T23:59:59.999Z`) } },
      include: [{ model: InvestmentEvent, as: 'events' }],
      order: [['investmentDate', 'ASC'], ['id', 'ASC']],
    });
    let cost = new Decimal(0);
    let realized = new Decimal(0);
    let unrealized = new Decimal(0);
    const rows = investments.map((investment) => {
      const value = holdingValue(investment, (investment as any).events, asOf);
      cost = cost.plus(investment.initialCost);
      realized = realized.plus(value.realized);
      unrealized = unrealized.plus(value.unrealized);
      return {
        id: investment.id,
        name: investment.name,
        code: investment.code,
        cost: new Decimal(investment.initialCost).toFixed(2),
        realized: value.realized.toFixed(2),
        unrealized: value.unrealized.toFixed(2),
        status: value.status,
      };
    });
    const total = realized.plus(unrealized);
    return {
      fundId,
      asOf,
      cost: cost.toFixed(2),
      realized: realized.toFixed(2),
      unrealized: unrealized.toFixed(2),
      totalValue: total.toFixed(2),
      multiple: cost.gt(0) ? total.dividedBy(cost).toFixed(4) : null,
      investments: rows,
    };
  }
}

export default new PortfolioService();
