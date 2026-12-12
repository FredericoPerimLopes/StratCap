import { Request, Response, NextFunction } from 'express';
import { Op } from 'sequelize';
import { Fund, FundFamily, Commitment, CapitalActivity, InvestorClass, sequelize } from '../models';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { assertFundFamilyAccess, getAccessibleFundFamilyIds, isFundFamilyAccessible } from '../middleware/tenantScope';

export class FundController {
  async createFund(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      await assertFundFamilyAccess(req.user, req.body?.fundFamilyId);

      // Every fund starts with a default investor class so commitments can be taken right away.
      const fund = await sequelize.transaction(async (transaction) => {
        const created = await Fund.create(req.body, { transaction });
        await InvestorClass.create(
          {
            fundId: created.id,
            name: 'Class A (Default)',
            code: 'CLASS_A',
            managementFeeRate: created.managementFeeRate,
            carriedInterestRate: created.carriedInterestRate,
            preferredReturnRate: created.preferredReturnRate,
            isDefault: true,
            priority: 0,
          },
          { transaction }
        );
        return created;
      });

      const createdFund = await Fund.findByPk(fund.id, {
        include: [
          {
            model: FundFamily,
            as: 'fundFamily'
          },
          {
            model: InvestorClass,
            as: 'investorClasses'
          }
        ]
      });

      res.status(201).json({
        success: true,
        data: createdFund,
      });
    } catch (error) {
      next(error);
    }
  }

  async getFunds(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { 
        page = 1, 
        limit = 20, 
        sort = 'createdAt', 
        order = 'desc',
        fundFamilyId,
        status,
        vintage,
        search
      } = req.query;

      const offset = (Number(page) - 1) * Number(limit);
      const whereClause: any = {};

      // Tenant scope: non-admins assigned to fund families only list funds in those families.
      const scope = await getAccessibleFundFamilyIds((req as AuthRequest).user);
      if (fundFamilyId) {
        if (!isFundFamilyAccessible(scope, fundFamilyId as string)) {
          throw new AppError('You do not have access to this fund family', 403);
        }
        whereClause.fundFamilyId = fundFamilyId;
      } else if (scope !== null) {
        whereClause.fundFamilyId = { [Op.in]: scope };
      }
      
      if (status) {
        whereClause.status = status;
      }

      if (vintage) {
        whereClause.vintage = vintage;
      }

      if (search) {
        whereClause[Op.or] = [
          { name: { [Op.iLike]: `%${search}%` } },
          { code: { [Op.iLike]: `%${search}%` } }
        ];
      }

      const { count, rows } = await Fund.findAndCountAll({
        where: whereClause,
        include: [
          {
            model: FundFamily,
            as: 'fundFamily'
          }
        ],
        order: [[sort as string, order as string]],
        limit: Number(limit),
        offset
      });

      res.status(200).json({
        success: true,
        data: rows,
        pagination: {
          total: count,
          page: Number(page),
          limit: Number(limit),
          pages: Math.ceil(count / Number(limit))
        }
      });
    } catch (error) {
      next(error);
    }
  }

  async getFundById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      
      const fund = await Fund.findByPk(id, {
        include: [
          {
            model: FundFamily,
            as: 'fundFamily'
          },
          {
            model: InvestorClass,
            as: 'investorClasses'
          },
          {
            model: Commitment,
            as: 'commitments',
            include: [
              {
                model: InvestorClass,
                as: 'investorClass'
              }
            ]
          },
          {
            model: CapitalActivity,
            as: 'capitalActivities',
            order: [['eventDate', 'desc']],
            limit: 10
          }
        ]
      });

      if (!fund) {
        throw new AppError('Fund not found', 404);
      }
      await assertFundFamilyAccess((req as AuthRequest).user, fund.fundFamilyId);

      res.status(200).json({
        success: true,
        data: fund,
      });
    } catch (error) {
      next(error);
    }
  }

  async updateFund(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      
      const fund = await Fund.findByPk(id);
      if (!fund) {
        throw new AppError('Fund not found', 404);
      }
      const user = (req as AuthRequest).user;
      await assertFundFamilyAccess(user, fund.fundFamilyId);
      if (req.body?.fundFamilyId !== undefined && Number(req.body.fundFamilyId) !== fund.fundFamilyId) {
        await assertFundFamilyAccess(user, req.body.fundFamilyId);
      }

      await fund.update(req.body);

      const updatedFund = await Fund.findByPk(id, {
        include: [
          {
            model: FundFamily,
            as: 'fundFamily'
          }
        ]
      });

      res.status(200).json({
        success: true,
        data: updatedFund,
      });
    } catch (error) {
      next(error);
    }
  }

  async deleteFund(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      
      const fund = await Fund.findByPk(id);
      if (!fund) {
        throw new AppError('Fund not found', 404);
      }
      await assertFundFamilyAccess((req as AuthRequest).user, fund.fundFamilyId);

      // Check if fund has any commitments
      const commitmentCount = await Commitment.count({
        where: { fundId: id }
      });

      if (commitmentCount > 0) {
        throw new AppError('Cannot delete fund with existing commitments', 400);
      }

      await fund.destroy();

      res.status(200).json({
        success: true,
        message: 'Fund deleted successfully',
      });
    } catch (error) {
      next(error);
    }
  }

  async getFundMetrics(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      
      const fund = await Fund.findByPk(id);
      if (!fund) {
        throw new AppError('Fund not found', 404);
      }
      await assertFundFamilyAccess((req as AuthRequest).user, fund.fundFamilyId);

      // Get commitments with calculated fields
      const commitments = await Commitment.findAll({
        where: { fundId: id, status: 'active' }
      });

      // Calculate fund metrics
      const totalCommitments = commitments.reduce((sum, c) => sum + parseFloat(c.commitmentAmount), 0);
      const totalCalled = commitments.reduce((sum, c) => sum + parseFloat(c.capitalCalled), 0);
      const totalReturned = commitments.reduce((sum, c) => sum + parseFloat(c.capitalReturned), 0);
      const totalUnfunded = commitments.reduce((sum, c) => sum + parseFloat(c.unfundedCommitment), 0);

      const metrics = {
        totalCommitments: totalCommitments.toString(),
        totalCalled: totalCalled.toString(),
        totalReturned: totalReturned.toString(),
        totalUnfunded: totalUnfunded.toString(),
        commitmentCount: commitments.length,
        callRate: totalCommitments > 0 ? (totalCalled / totalCommitments) : 0,
        returnRate: totalCalled > 0 ? (totalReturned / totalCalled) : 0
      };

      res.status(200).json({
        success: true,
        data: metrics,
      });
    } catch (error) {
      next(error);
    }
  }

  async updateFundStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const { status } = req.body;
      
      if (!['fundraising', 'investing', 'harvesting', 'closed'].includes(status)) {
        throw new AppError('Invalid fund status', 400);
      }

      const fund = await Fund.findByPk(id);
      if (!fund) {
        throw new AppError('Fund not found', 404);
      }
      await assertFundFamilyAccess((req as AuthRequest).user, fund.fundFamilyId);

      await fund.update({ status });

      res.status(200).json({
        success: true,
        data: fund,
        message: `Fund status updated to ${status}`,
      });
    } catch (error) {
      next(error);
    }
  }
}

export default new FundController();