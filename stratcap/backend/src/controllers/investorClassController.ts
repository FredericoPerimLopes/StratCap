import { Response, NextFunction } from 'express';
import { AuthRequest } from '../middleware/auth';
import investorClassService from '../services/InvestorClassService';

class InvestorClassController {
  async create(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const fundId = Number(req.params.fundId);
      const investorClass = await investorClassService.create(fundId, req.body);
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
      const investorClasses = await investorClassService.listForFund(Number(req.params.fundId));
      res.status(200).json({
        success: true,
        data: investorClasses,
      });
    } catch (error) {
      next(error);
    }
  }

  async update(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const investorClass = await investorClassService.update(Number(req.params.id), req.body);
      res.status(200).json({
        success: true,
        data: investorClass,
      });
    } catch (error) {
      next(error);
    }
  }

  async remove(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await investorClassService.remove(Number(req.params.id));
      res.status(200).json({
        success: true,
        data: result,
        message: 'Investor class deleted successfully',
      });
    } catch (error) {
      next(error);
    }
  }
}

export default new InvestorClassController();
