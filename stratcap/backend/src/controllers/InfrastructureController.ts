import { Request, Response, NextFunction } from 'express';
import InfrastructureService from '../services/InfrastructureService';
import { AppError } from '../middleware/errorHandler';
import { sendOk } from '../utils/respond';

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
      sendOk(res, assets);
    } catch (error) {
      next(error);
    }
  };

  createAsset = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const asset = await InfrastructureService.createAsset(req.body);
      sendOk(res, asset, { status: 201 });
    } catch (error) {
      next(error);
    }
  };

  getAsset = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parsePositiveId(req.params.id);
      const asset = await InfrastructureService.getAssetById(id);
      sendOk(res, asset);
    } catch (error) {
      next(error);
    }
  };

  updateAsset = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parsePositiveId(req.params.id);
      const asset = await InfrastructureService.updateAsset(id, req.body);
      sendOk(res, asset);
    } catch (error) {
      next(error);
    }
  };

  projectAsset = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parsePositiveId(req.params.id);
      const projection = await InfrastructureService.projectAsset(id, req.body || {});
      sendOk(res, projection);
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
      sendOk(res, result);
    } catch (error) {
      next(error);
    }
  };

  getFundSummary = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = parsePositiveId(req.params.fundId, 'fundId');
      const summary = await InfrastructureService.getFundPortfolioSummary(fundId);
      sendOk(res, summary);
    } catch (error) {
      next(error);
    }
  };
}

export default new InfrastructureController();
