import { Request, Response, NextFunction } from 'express';
import { CreationAttributes, Transaction } from 'sequelize';
import { Fund, InvestorClass, Commitment, sequelize } from '../models';
import { AppError } from '../middleware/errorHandler';
import { sendOk } from '../utils/respond';
import { schemas } from '../middleware/validation';
import { fieldsOf, writableFields } from '../middleware/writableFields';

/** Only one class per fund may be the default; clear the flag on the others. */
const clearOtherDefaults = async (
  fundId: number,
  keepId: number,
  transaction: Transaction
): Promise<void> => {
  const others = await InvestorClass.findAll({
    where: { fundId, isDefault: true },
    transaction,
  });
  await Promise.all(
    others
      .filter((ic) => ic.id !== keepId)
      .map((ic) => ic.update({ isDefault: false }, { transaction }))
  );
};

export class InvestorClassController {
  async create(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const fundId = Number(req.params.fundId ?? req.body.fundId);
      if (!Number.isInteger(fundId) || fundId <= 0) {
        throw new AppError('fundId is required', 400);
      }

      const fund = await Fund.findByPk(fundId);
      if (!fund) {
        throw new AppError('Fund not found', 404);
      }

      const fields = writableFields(InvestorClass, req.body, fieldsOf(schemas.createInvestorClass));
      const investorClass = await sequelize.transaction(async (transaction) => {
        const created = await InvestorClass.create(
          {
            ...(fields as CreationAttributes<InvestorClass>),
            fundId,
            // Rates not given are inherited from the fund.
            managementFeeRate: fields.managementFeeRate ?? fund.managementFeeRate,
            carriedInterestRate: fields.carriedInterestRate ?? fund.carriedInterestRate,
            preferredReturnRate: fields.preferredReturnRate ?? fund.preferredReturnRate,
          },
          { transaction }
        );
        if (created.isDefault) {
          await clearOtherDefaults(fundId, created.id, transaction);
        }
        return created;
      });

      sendOk(res, investorClass, { status: 201 });
    } catch (error) {
      next(error);
    }
  }

  async getAll(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const where: Record<string, unknown> = {};
      if (req.query.fundId) {
        where.fundId = Number(req.query.fundId);
      }

      const investorClasses = await InvestorClass.findAll({
        where,
        order: [
          ['fundId', 'ASC'],
          ['priority', 'ASC'],
          ['name', 'ASC'],
        ],
      });

      sendOk(res, investorClasses);
    } catch (error) {
      next(error);
    }
  }

  async getByFund(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const fundId = Number(req.params.fundId);
      const fund = await Fund.findByPk(fundId);
      if (!fund) {
        throw new AppError('Fund not found', 404);
      }

      const investorClasses = await InvestorClass.findAll({
        where: { fundId },
        order: [
          ['priority', 'ASC'],
          ['name', 'ASC'],
        ],
      });

      sendOk(res, investorClasses);
    } catch (error) {
      next(error);
    }
  }

  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const investorClass = await InvestorClass.findByPk(req.params.id, {
        include: [{ model: Fund, as: 'fund' }],
      });
      if (!investorClass) {
        throw new AppError('Investor class not found', 404);
      }

      sendOk(res, investorClass);
    } catch (error) {
      next(error);
    }
  }

  async update(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const investorClass = await InvestorClass.findByPk(req.params.id);
      if (!investorClass) {
        throw new AppError('Investor class not found', 404);
      }

      await sequelize.transaction(async (transaction) => {
        await investorClass.update(writableFields(InvestorClass, req.body, fieldsOf(schemas.updateInvestorClass)), { transaction });
        if (investorClass.isDefault) {
          await clearOtherDefaults(investorClass.fundId, investorClass.id, transaction);
        }
      });

      sendOk(res, investorClass);
    } catch (error) {
      next(error);
    }
  }

  async delete(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const investorClass = await InvestorClass.findByPk(req.params.id);
      if (!investorClass) {
        throw new AppError('Investor class not found', 404);
      }

      const commitmentCount = await Commitment.count({
        where: { investorClassId: investorClass.id },
      });
      if (commitmentCount > 0) {
        throw new AppError('Cannot delete an investor class that has commitments', 400);
      }

      await investorClass.destroy();

      sendOk(res, null, { message: 'Investor class deleted successfully' });
    } catch (error) {
      next(error);
    }
  }
}

export default new InvestorClassController();
