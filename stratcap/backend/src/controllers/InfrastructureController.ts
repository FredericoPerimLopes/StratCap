import { Request, Response, NextFunction } from 'express';
import InfrastructureService from '../services/InfrastructureService';
import { AppError } from '../middleware/errorHandler';

const parsePositiveId = (raw: unknown, label = 'id'): number => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new AppError(`Valid ${label} is required`, 400);
  }
  return n;
};

export class InfrastructureController {
  listAssets = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = req.query.fundId !== undefined ? parsePositiveId(req.query.fundId, 'fundId') : undefined;
      const sector = req.query.sector as string | undefined;
      const status = req.query.status as string | undefined;
      const assets = await InfrastructureService.listAssets({ fundId, sector, status });
      res.status(200).json({ success: true, data: assets });
    } catch (error) {
      next(error);
    }
  };

  createAsset = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const asset = await InfrastructureService.createAsset(req.body);
      res.status(201).json({ success: true, data: asset });
    } catch (error) {
      next(error);
    }
  };

  getAsset = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parsePositiveId(req.params.id);
      const asset = await InfrastructureService.getAssetById(id);
      res.status(200).json({ success: true, data: asset });
    } catch (error) {
      next(error);
    }
  };

  updateAsset = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parsePositiveId(req.params.id);
      const asset = await InfrastructureService.updateAsset(id, req.body);
      res.status(200).json({ success: true, data: asset });
    } catch (error) {
      next(error);
    }
  };

  projectAsset = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parsePositiveId(req.params.id);
      const projection = await InfrastructureService.projectAsset(id, req.body || {});
      res.status(200).json({ success: true, data: projection });
    } catch (error) {
      next(error);
    }
  };

  recordCashFlow = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parsePositiveId(req.params.id);
      const userId = (req as any).user?.id ? Number((req as any).user.id) : undefined;
      const result = await InfrastructureService.recordCashFlowDistribution(id, {
        amount: req.body.amount,
        distributionDate: req.body.distributionDate || new Date().toISOString().split('T')[0],
        periodLabel: req.body.periodLabel,
        userId,
      });
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  };

  getFundSummary = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = parsePositiveId(req.params.fundId, 'fundId');
      const summary = await InfrastructureService.getFundPortfolioSummary(fundId);
      res.status(200).json({ success: true, data: summary });
    } catch (error) {
      next(error);
    }
  };
}

export default new InfrastructureController();
