import { Request, Response, NextFunction } from 'express';
import PrivateCreditService from '../services/PrivateCreditService';
import { AppError } from '../middleware/errorHandler';

const parsePositiveId = (raw: unknown, label = 'id'): number => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new AppError(`Valid ${label} is required`, 400);
  }
  return n;
};

export class PrivateCreditController {
  listLoans = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = req.query.fundId !== undefined ? parsePositiveId(req.query.fundId, 'fundId') : undefined;
      const status = req.query.status as string | undefined;
      const loans = await PrivateCreditService.listLoans({ fundId, status });
      res.status(200).json({ success: true, data: loans });
    } catch (error) {
      next(error);
    }
  };

  createLoan = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const loan = await PrivateCreditService.createLoan(req.body);
      res.status(201).json({ success: true, data: loan });
    } catch (error) {
      next(error);
    }
  };

  getLoan = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parsePositiveId(req.params.id);
      const loan = await PrivateCreditService.getLoanById(id);
      res.status(200).json({ success: true, data: loan });
    } catch (error) {
      next(error);
    }
  };

  updateLoan = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parsePositiveId(req.params.id);
      const loan = await PrivateCreditService.updateLoan(id, req.body);
      res.status(200).json({ success: true, data: loan });
    } catch (error) {
      next(error);
    }
  };

  accrueInterest = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parsePositiveId(req.params.id);
      const userId = (req as any).user?.id ? Number((req as any).user.id) : undefined;
      const result = await PrivateCreditService.recordAccrual(id, {
        startDate: req.body.startDate,
        endDate: req.body.endDate || new Date().toISOString().split('T')[0],
        userId,
      });
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  };

  repayLoan = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parsePositiveId(req.params.id);
      const userId = (req as any).user?.id ? Number((req as any).user.id) : undefined;
      const result = await PrivateCreditService.recordRepayment(id, {
        principalAmount: req.body.principalAmount,
        interestAmount: req.body.interestAmount,
        paymentDate: req.body.paymentDate || new Date().toISOString().split('T')[0],
        userId,
      });
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  };

  getSchedule = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parsePositiveId(req.params.id);
      const ioMonths = req.query.ioMonths !== undefined ? Number(req.query.ioMonths) : 0;
      const schedule = await PrivateCreditService.getLoanSchedule(id, Number.isFinite(ioMonths) ? ioMonths : 0);
      res.status(200).json({ success: true, data: schedule });
    } catch (error) {
      next(error);
    }
  };

  getFundSummary = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = parsePositiveId(req.params.fundId, 'fundId');
      const summary = await PrivateCreditService.getFundPortfolioSummary(fundId);
      res.status(200).json({ success: true, data: summary });
    } catch (error) {
      next(error);
    }
  };
}

export default new PrivateCreditController();
