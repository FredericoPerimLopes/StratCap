import { Response, NextFunction } from 'express';
import { FundFamily, Fund, User, Commitment, Investment } from '../models';
import { Decimal } from 'decimal.js';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { assertFundFamilyAccess, getAccessibleFundFamilyIds } from '../middleware/tenantScope';
import { CreationAttributes, Op } from 'sequelize';
import { pageInfo, sendOk } from '../utils/respond';
import { schemas } from '../middleware/validation';
import { fieldsOf, writableFields } from '../middleware/writableFields';

export class FundFamilyController {
  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const fundFamily = await FundFamily.create(writableFields(FundFamily, req.body, fieldsOf(schemas.createFundFamily)) as CreationAttributes<FundFamily>);

      // Add the creating user to the fund family
      if (req.user) {
        await (fundFamily as any).addUser(req.user.id);
      }

      sendOk(res, fundFamily, { status: 201 });
    } catch (error) {
      next(error);
    }
  }

  async getAll(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { page = 1, limit = 20, search, status } = req.query;
      const offset = (Number(page) - 1) * Number(limit);

      const where: any = {};

      // Tenant scope: non-admins assigned to fund families only list those families.
      const scope = await getAccessibleFundFamilyIds(req.user);
      if (scope !== null) {
        where.id = { [Op.in]: scope };
      }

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

      sendOk(res, rows, { pagination: pageInfo(Number(page), Number(limit), count) });
    } catch (error) {
      next(error);
    }
  }

  async getById(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      await assertFundFamilyAccess(req.user, id);

      const fundFamily = await FundFamily.findByPk(id, {
        include: [
          {
            model: Fund,
            as: 'funds',
            attributes: ['id', 'name', 'code', 'type', 'vintage', 'status'],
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

      sendOk(res, fundFamily);
    } catch (error) {
      next(error);
    }
  }

  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;

      await assertFundFamilyAccess(req.user, id);
      const fundFamily = await FundFamily.findByPk(id);
      if (!fundFamily) {
        throw new AppError('Fund family not found', 404);
      }

      await fundFamily.update(writableFields(FundFamily, req.body, fieldsOf(schemas.updateFundFamily)));

      sendOk(res, fundFamily);
    } catch (error) {
      next(error);
    }
  }

  async delete(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;

      await assertFundFamilyAccess(req.user, id);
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

      sendOk(res, null, { message: 'Fund family deleted successfully' });
    } catch (error) {
      next(error);
    }
  }

  async addUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const { userId } = req.body;

      await assertFundFamilyAccess(req.user, id);
      const fundFamily = await FundFamily.findByPk(id);
      if (!fundFamily) {
        throw new AppError('Fund family not found', 404);
      }

      const user = await User.findByPk(userId);
      if (!user) {
        throw new AppError('User not found', 404);
      }

      await (fundFamily as any).addUser(userId);

      sendOk(res, null, { message: 'User added to fund family successfully' });
    } catch (error) {
      next(error);
    }
  }

  async removeUser(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id, userId } = req.params;

      await assertFundFamilyAccess(req.user, id);
      const fundFamily = await FundFamily.findByPk(id);
      if (!fundFamily) {
        throw new AppError('Fund family not found', 404);
      }

      await (fundFamily as any).removeUser(userId);

      sendOk(res, null, { message: 'User removed from fund family successfully' });
    } catch (error) {
      next(error);
    }
  }

  async getSummary(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;

      await assertFundFamilyAccess(req.user, id);
      const fundFamily = await FundFamily.findByPk(id);

      if (!fundFamily) {
        throw new AppError('Fund family not found', 404);
      }

      // Aggregate real fund, commitment and investment data for this family
      const funds = await Fund.findAll({
        where: { fundFamilyId: fundFamily.id },
        attributes: ['id', 'status', 'targetSize'],
      });
      const fundIds = funds.map(f => f.id);

      const [commitments, investments] = fundIds.length > 0
        ? await Promise.all([
            Commitment.findAll({
              where: { fundId: { [Op.in]: fundIds } },
              attributes: ['id', 'fundId', 'investorEntityId', 'commitmentAmount', 'capitalCalled', 'capitalReturned', 'status'],
            }),
            Investment.findAll({
              where: { fundId: { [Op.in]: fundIds } },
              attributes: ['id', 'fundId', 'initialCost', 'currentValue', 'realizedValue', 'status'],
            }),
          ])
        : [[], []] as [Commitment[], Investment[]];

      const sum = <T>(rows: T[], pick: (row: T) => unknown) =>
        rows.reduce((acc, row) => acc.plus(new Decimal((pick(row) as any) || 0)), new Decimal(0));

      const activeCommitments = commitments.filter(c => c.status === 'active');
      const totalNav = sum(investments, i => i.currentValue);
      const totalRealized = sum(investments, i => i.realizedValue);

      const summary = {
        fundFamily: {
          id: fundFamily.id,
          name: fundFamily.name,
          code: fundFamily.code,
        },
        statistics: {
          totalFunds: funds.length,
          activeFunds: funds.filter(f => f.status !== 'closed').length,
          totalTargetSize: sum(funds, f => f.targetSize).toFixed(2),
          totalCommitments: sum(activeCommitments, c => c.commitmentAmount).toFixed(2),
          totalCalled: sum(activeCommitments, c => c.capitalCalled).toFixed(2),
          totalDistributed: sum(commitments, c => c.capitalReturned).toFixed(2),
          totalInvested: sum(investments, i => i.initialCost).toFixed(2),
          totalNav: totalNav.toFixed(2),
          totalValue: totalNav.plus(totalRealized).toFixed(2),
          activeInvestments: investments.filter(i => i.status === 'active').length,
          commitmentCount: activeCommitments.length,
          investorCount: new Set(activeCommitments.map(c => c.investorEntityId)).size,
        },
      };

      sendOk(res, summary);
    } catch (error) {
      next(error);
    }
  }
}

export default new FundFamilyController();