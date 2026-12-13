import { Request, Response, NextFunction } from 'express';
import FXService from '../services/FXService';
import fxFeedService from '../services/fx/FxFeedService';
import fxFeedScheduler from '../services/fx/FxFeedScheduler';
import fxRevaluationService from '../services/fx/FxRevaluationService';
import { AppError } from '../middleware/errorHandler';
import { holdForApproval } from '../services/governance/gate';
import { fxRevaluationPostInput, fxRevaluationReverseInput } from '../services/governance/fxActions';

const parsePositiveId = (raw: unknown, label = 'id'): number => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new AppError(`Valid ${label} is required`, 400);
  }
  return n;
};

const requireUserId = (req: Request): number => {
  const id = Number((req as any).user?.id);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Authenticated user required', 401);
  }
  return id;
};

const optionalBoolean = (raw: unknown, field: string): boolean => {
  if (raw === undefined || raw === null) return false;
  if (typeof raw === 'boolean') return raw;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new AppError(`${field} must be a boolean`, 400);
};

export class FXController {
  listRates = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { baseCurrency, quoteCurrency, rateType, startDate, endDate } = req.query;
      const rates = await FXService.listRates({
        baseCurrency: baseCurrency as string | undefined,
        quoteCurrency: quoteCurrency as string | undefined,
        rateType: rateType as string | undefined,
        startDate: startDate as string | undefined,
        endDate: endDate as string | undefined,
      });
      res.status(200).json({ success: true, data: rates });
    } catch (error) {
      next(error);
    }
  };

  upsertRate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = (req as any).user?.id;
      const record = await FXService.upsertRate({
        ...req.body,
        createdBy: userId ? Number(userId) : undefined,
      });
      res.status(201).json({ success: true, data: record });
    } catch (error) {
      next(error);
    }
  };

  convertAmount = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { amount, fromCurrency, toCurrency, rateType, asOfDate } = req.body;
      const conversion = await FXService.convertAmount({
        amount,
        fromCurrency,
        toCurrency,
        rateType,
        asOfDate,
      });
      res.status(200).json({ success: true, data: conversion });
    } catch (error) {
      next(error);
    }
  };

  getTranslatedTrialBalance = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = parsePositiveId(req.params.fundId, 'fundId');
      const targetCurrency = req.query.targetCurrency as string | undefined;
      const asOfDate = req.query.asOfDate as string | undefined;
      const report = await FXService.translateTrialBalance(fundId, targetCurrency, asOfDate);
      res.status(200).json({ success: true, data: report });
    } catch (error) {
      next(error);
    }
  };

  syncFeed = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const provider = req.body?.provider === undefined ? undefined : String(req.body.provider);
      const result = await fxFeedService.syncNow({ provider, trigger: 'manual', userId: requireUserId(req) });
      const status = result.status === 'success' ? 200 : result.status === 'skipped' ? 409 : 502;
      res.status(status).json({ success: result.status === 'success', data: result });
    } catch (error) {
      next(error);
    }
  };

  listFeedRuns = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { provider, status, limit, offset } = req.query;
      const data = await fxFeedService.listRuns({
        provider: provider as string | undefined,
        status: status as string | undefined,
        limit: limit !== undefined ? Number(limit) : undefined,
        offset: offset !== undefined ? Number(offset) : undefined,
      });
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getFeedStatus = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const summary = await fxFeedService.getFeedSummary();
      res.status(200).json({ success: true, data: { ...summary, scheduler: fxFeedScheduler.getState() } });
    } catch (error) {
      next(error);
    }
  };

  previewRevaluation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = parsePositiveId(req.body?.fundId, 'fundId');
      const data = await fxRevaluationService.preview(fundId, req.body?.periodEndDate, {
        maxRateAgeDays: req.body?.maxRateAgeDays,
      });
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  postRevaluation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = parsePositiveId(req.body?.fundId, 'fundId');
      const autoReverse = optionalBoolean(req.body?.autoReverse, 'autoReverse');
      // Maker-checker: with the journal entry posting policy on, park it for a second user (202).
      if (await holdForApproval(req as any, res, 'fx_revaluation_post', () => fxRevaluationPostInput({
        fundId, periodEndDate: req.body?.periodEndDate, maxRateAgeDays: req.body?.maxRateAgeDays, autoReverse,
      }))) return;
      const data = await fxRevaluationService.post(fundId, req.body?.periodEndDate, {
        maxRateAgeDays: req.body?.maxRateAgeDays,
        autoReverse,
        userId: requireUserId(req),
      });
      res.status(201).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  reverseRevaluation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const runId = parsePositiveId(req.params.runId, 'runId');
      if (req.body?.reason !== undefined && typeof req.body.reason !== 'string') {
        throw new AppError('reason must be a string', 400);
      }
      if (await holdForApproval(req as any, res, 'fx_revaluation_reverse', () => fxRevaluationReverseInput(runId, req.body ?? {}))) return;
      const data = await fxRevaluationService.reverse(runId, {
        reversalDate: req.body?.reversalDate,
        reason: req.body?.reason,
        userId: requireUserId(req),
      });
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  listRevaluationRuns = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = req.query.fundId !== undefined ? parsePositiveId(req.query.fundId, 'fundId') : undefined;
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
      const data = await fxRevaluationService.listRuns({ fundId, limit });
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getRevaluationRun = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await fxRevaluationService.getRun(parsePositiveId(req.params.runId, 'runId'));
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };
}

export default new FXController();
