import { Response, NextFunction } from 'express';
import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import { FundFamily, Fund, User, Commitment, Investment } from '../models';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { fundValueHeld } from '../services/DashboardService';
import { xirr } from '../services/scenarioEngine';

const cents = (value: Decimal.Value | null | undefined): Decimal =>
  new Decimal(value || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

const dayNumber = (dateStr: string): number => Math.floor(Date.parse(`${dateStr}T00:00:00Z`) / 86_400_000);

async function computeFundFamilyAggregates(funds: Fund[]) {
  const asOf = new Date().toISOString().slice(0, 10);
  const fundIds = funds.map((f) => f.id);

  const commitments = fundIds.length
    ? await Commitment.findAll({
        where: { fundId: { [Op.in]: fundIds }, status: { [Op.in]: ['active', 'suspended'] } },
      })
    : [];

  const activeInvestmentsCount = fundIds.length
    ? await Investment.count({
        where: { fundId: { [Op.in]: fundIds }, status: { [Op.in]: ['active', 'partially_exited'] } },
      })
    : 0;

  let totalCommitted = new Decimal(0);
  let totalCalled = new Decimal(0);
  let totalPaidIn = new Decimal(0);
  let totalDistributed = new Decimal(0);
  let totalInvested = new Decimal(0);
  let totalValueHeld = new Decimal(0);
  const pooledCashFlows: Array<{ day: number; amount: number }> = [];

  const perFund = [];
  for (const fund of funds) {
    const mine = commitments.filter((c) => c.fundId === fund.id);
    const committed = cents(mine.reduce((s, c) => s.plus(c.commitmentAmount || 0), new Decimal(0)));
    const called = cents(mine.reduce((s, c) => s.plus(c.capitalCalled || 0), new Decimal(0)));
    const { flows, paidIn, distributed, held, cashLeft, valueHeld } = await fundValueHeld(fund.id, asOf);

    const paidInCents = cents(paidIn);
    const distCents = cents(distributed);
    const costCents = cents(held.cost);
    const valHeldCents = cents(valueHeld);

    const cash = flows.map((f) => ({
      day: dayNumber(f.date),
      amount: (f.type === 'contribution' ? -1 : 1) * Number(f.amount),
    }));
    if (valHeldCents.gt(0)) cash.push({ day: dayNumber(asOf), amount: valHeldCents.toNumber() });
    cash.sort((a, b) => a.day - b.day);
    pooledCashFlows.push(...cash);

    const fundIrr = xirr(cash);
    const tvpi = paidInCents.gt(0)
      ? Number(distCents.plus(valHeldCents).dividedBy(paidInCents).toFixed(4))
      : null;

    totalCommitted = totalCommitted.plus(committed);
    totalCalled = totalCalled.plus(Decimal.max(called, paidInCents));
    totalPaidIn = totalPaidIn.plus(paidInCents);
    totalDistributed = totalDistributed.plus(distCents);
    totalInvested = totalInvested.plus(costCents);
    totalValueHeld = totalValueHeld.plus(valHeldCents);

    perFund.push({
      id: fund.id,
      name: fund.name,
      code: fund.code,
      type: fund.type,
      vintage: fund.vintage,
      status: fund.status,
      targetSize: fund.targetSize,
      committedCapital: committed.toFixed(2),
      calledCapital: Decimal.max(called, paidInCents).toFixed(2),
      paidInCapital: paidInCents.toFixed(2),
      distributedCapital: distCents.toFixed(2),
      portfolioValue: cents(held.unrealized).toFixed(2),
      uninvestedCash: cents(cashLeft).toFixed(2),
      valueHeld: valHeldCents.toFixed(2),
      irr: fundIrr !== null ? Number((fundIrr * 100).toFixed(2)) : 0,
      multiple: tvpi ?? 0,
    });
  }

  pooledCashFlows.sort((a, b) => a.day - b.day);
  const pooledIrr = xirr(pooledCashFlows);
  const pooledMultiple = totalPaidIn.gt(0)
    ? Number(totalDistributed.plus(totalValueHeld).dividedBy(totalPaidIn).toFixed(4))
    : 0;

  return {
    asOf,
    perFund,
    totals: {
      totalFunds: funds.length,
      totalCommitted: cents(totalCommitted).toFixed(2),
      totalCommitments: cents(totalCommitted).toFixed(2),
      totalCalled: cents(totalCalled).toFixed(2),
      totalPaidIn: cents(totalPaidIn).toFixed(2),
      totalDistributed: cents(totalDistributed).toFixed(2),
      totalInvested: cents(totalInvested).toFixed(2),
      totalValueHeld: cents(totalValueHeld).toFixed(2),
      totalValue: cents(totalValueHeld).toFixed(2),
      activeInvestments: activeInvestmentsCount,
      averageIRR: pooledIrr !== null ? Number((pooledIrr * 100).toFixed(2)) : 0,
      averageMultiple: pooledMultiple,
    },
  };
}

export class FundFamilyController {
  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const fundFamily = await FundFamily.create(req.body);

      // Add the creating user to the fund family
      if (req.user) {
        await (fundFamily as any).addUser(req.user.id);
      }

      res.status(201).json({
        success: true,
        data: fundFamily,
      });
    } catch (error) {
      next(error);
    }
  }

  async getAll(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { page = 1, limit = 20, search, status } = req.query;
      const offset = (Number(page) - 1) * Number(limit);

      const where: any = {};

      if (search) {
        where[Op.or] = [
          { name: { [Op.iLike]: `%${search}%` } },
          { code: { [Op.iLike]: `%${search}%` } },
          { managementCompany: { [Op.iLike]: `%${search}%` } },
        ];
      }

      if (status) {
        where.status = status;
      }

      const { count, rows } = await FundFamily.findAndCountAll({
        where,
        limit: Number(limit),
        offset,
        order: [['createdAt', 'DESC']],
        include: [
          {
            model: Fund,
            as: 'funds',
            attributes: ['id', 'name', 'code', 'status'],
          },
        ],
      });

      res.status(200).json({
        success: true,
        data: rows,
        pagination: {
          total: count,
          page: Number(page),
          limit: Number(limit),
          pages: Math.ceil(count / Number(limit)),
        },
      });
    } catch (error) {
      next(error);
    }
  }

  async getById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;

      const fundFamily = await FundFamily.findByPk(id, {
        include: [
          {
            model: Fund,
            as: 'funds',
            attributes: ['id', 'name', 'code', 'type', 'vintage', 'status', 'targetSize'],
          },
          {
            model: User,
            as: 'users',
            attributes: ['id', 'firstName', 'lastName', 'email', 'role'],
            through: { attributes: [] },
          },
        ],
      });

      if (!fundFamily) {
        throw new AppError('Fund family not found', 404);
      }

      const funds = ((fundFamily as any).funds || []) as Fund[];
      const agg = await computeFundFamilyAggregates(funds);
      const plain = fundFamily.toJSON() as Record<string, any>;

      res.status(200).json({
        success: true,
        data: {
          ...plain,
          funds: agg.perFund,
          totalCommitted: agg.totals.totalCommitted,
          totalCalled: agg.totals.totalCalled,
          totalDistributed: agg.totals.totalDistributed,
          totalValueHeld: agg.totals.totalValueHeld,
          summary: agg.totals,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;

      const fundFamily = await FundFamily.findByPk(id);
      if (!fundFamily) {
        throw new AppError('Fund family not found', 404);
      }

      await fundFamily.update(req.body);

      res.status(200).json({
        success: true,
        data: fundFamily,
      });
    } catch (error) {
      next(error);
    }
  }

  async delete(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;

      const fundFamily = await FundFamily.findByPk(id);
      if (!fundFamily) {
        throw new AppError('Fund family not found', 404);
      }

      // Check if there are any funds
      const fundCount = await Fund.count({ where: { fundFamilyId: id } });
      if (fundCount > 0) {
        throw new AppError('Cannot delete fund family with existing funds', 400);
      }

      await fundFamily.destroy();

      res.status(200).json({
        success: true,
        message: 'Fund family deleted successfully',
      });
    } catch (error) {
      next(error);
    }
  }

  async addUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const { userId } = req.body;

      const fundFamily = await FundFamily.findByPk(id);
      if (!fundFamily) {
        throw new AppError('Fund family not found', 404);
      }

      const user = await User.findByPk(userId);
      if (!user) {
        throw new AppError('User not found', 404);
      }

      await (fundFamily as any).addUser(userId);

      res.status(200).json({
        success: true,
        message: 'User added to fund family successfully',
      });
    } catch (error) {
      next(error);
    }
  }

  async removeUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id, userId } = req.params;

      const fundFamily = await FundFamily.findByPk(id);
      if (!fundFamily) {
        throw new AppError('Fund family not found', 404);
      }

      await (fundFamily as any).removeUser(userId);

      res.status(200).json({
        success: true,
        message: 'User removed from fund family successfully',
      });
    } catch (error) {
      next(error);
    }
  }

  async getSummary(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;

      const fundFamily = await FundFamily.findByPk(id, {
        include: [
          {
            model: Fund,
            as: 'funds',
            attributes: ['id', 'name', 'code', 'type', 'vintage', 'status', 'targetSize'],
          },
        ],
      });

      if (!fundFamily) {
        throw new AppError('Fund family not found', 404);
      }

      const funds = ((fundFamily as any).funds || []) as Fund[];
      const agg = await computeFundFamilyAggregates(funds);

      const summary = {
        fundFamily: {
          id: fundFamily.id,
          name: fundFamily.name,
          code: fundFamily.code,
        },
        asOf: agg.asOf,
        totalCommitted: agg.totals.totalCommitted,
        totalCalled: agg.totals.totalCalled,
        totalDistributed: agg.totals.totalDistributed,
        totalValueHeld: agg.totals.totalValueHeld,
        statistics: agg.totals,
        funds: agg.perFund,
      };

      res.status(200).json({
        success: true,
        data: summary,
      });
    } catch (error) {
      next(error);
    }
  }
}

export default new FundFamilyController();
