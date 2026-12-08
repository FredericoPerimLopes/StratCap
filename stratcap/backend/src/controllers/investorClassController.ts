import { Response, NextFunction } from 'express';
import { InvestorClass, Fund } from '../models';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';

class InvestorClassController {
  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const fundId = Number(req.params.fundId);
      const fund = await Fund.findByPk(fundId);
      if (!fund) {
        throw new AppError('Fund not found', 404);
      }

      const investorClass = await InvestorClass.create({ ...req.body, fundId });
      res.status(201).json({
        success: true,
        data: investorClass,
      });
    } catch (error) {
      next(error);
    }
  }

  async list(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const investorClasses = await InvestorClass.findAll({
        where: { fundId: Number(req.params.fundId) },
        order: [['id', 'asc']],
      });
      res.status(200).json({
        success: true,
        data: investorClasses,
      });
    } catch (error) {
      next(error);
    }
  }
}

export default new InvestorClassController();
