import { Request, Response, NextFunction } from 'express';
import { Op } from 'sequelize';
import { Fund, FundFamily, Commitment, CapitalActivity, InvestorClass, sequelize } from '../models';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { assertFundFamilyAccess, getAccessibleFundFamilyIds, isFundFamilyAccessible } from '../middleware/tenantScope';

const ASSET_CLASSES = ['private_equity', 'real_estate', 'hedge_fund', 'credit', 'infrastructure', 'multi_strategy'];
const LIQUIDITY_STRUCTURES = ['closed_end', 'open_end', 'evergreen', 'interval'];

const PARENT_FUND_INCLUDE = {
  model: Fund,
  as: 'parentFund',
  attributes: ['id', 'name', 'code', 'assetClass', 'liquidityStructure'],
};

/**
 * Checks a requested parentFundId: it must name an existing fund the user can access,
 * must not be the fund itself, and must not make the fund its own ancestor.
 */
const assertValidParentFund = async (
  user: AuthRequest['user'],
  parentFundId: unknown,
  fundId?: number
): Promise<void> => {
  if (parentFundId === undefined || parentFundId === null) return;
  const parentId = Number(parentFundId);
  if (!Number.isInteger(parentId) || parentId <= 0) {
    throw new AppError('parentFundId must be a positive integer', 400);
  }
  if (fundId !== undefined && parentId === fundId) {
    throw new AppError('A fund cannot be its own parent', 400);
  }
  const parent = await Fund.findByPk(parentId, { attributes: ['id', 'fundFamilyId', 'parentFundId'] });
  if (!parent) {
    throw new AppError('Parent fund not found', 404);
  }
  await assertFundFamilyAccess(user, parent.fundFamilyId);

  if (fundId !== undefined) {
    const seen = new Set<number>([parentId]);
    let ancestorId = parent.parentFundId ?? null;
    while (ancestorId !== null && ancestorId !== undefined) {
      if (ancestorId === fundId) {
        throw new AppError('parentFundId would create a circular fund hierarchy', 400);
      }
      if (seen.has(ancestorId)) break;
      seen.add(ancestorId);
      const ancestor: Fund | null = await Fund.findByPk(ancestorId, { attributes: ['id', 'parentFundId'] });
      ancestorId = ancestor?.parentFundId ?? null;
    }
  }
};

export class FundController {
  async createFund(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      await assertFundFamilyAccess(req.user, req.body?.fundFamilyId);
      await assertValidParentFund(req.user, req.body?.parentFundId);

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
          },
          PARENT_FUND_INCLUDE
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
        search,
        assetClass,
        liquidityStructure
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

      if (assetClass) {
        if (!ASSET_CLASSES.includes(String(assetClass))) {
          throw new AppError(`Invalid assetClass. Allowed: ${ASSET_CLASSES.join(', ')}`, 400);
        }
        whereClause.assetClass = String(assetClass);
      }

      if (liquidityStructure) {
        if (!LIQUIDITY_STRUCTURES.includes(String(liquidityStructure))) {
          throw new AppError(`Invalid liquidityStructure. Allowed: ${LIQUIDITY_STRUCTURES.join(', ')}`, 400);
        }
        whereClause.liquidityStructure = String(liquidityStructure);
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
          },
          PARENT_FUND_INCLUDE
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
          PARENT_FUND_INCLUDE,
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
      await assertValidParentFund(user, req.body?.parentFundId, fund.id);

      await fund.update(req.body);

      const updatedFund = await Fund.findByPk(id, {
        include: [
          {
            model: FundFamily,
            as: 'fundFamily'
          },
          PARENT_FUND_INCLUDE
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