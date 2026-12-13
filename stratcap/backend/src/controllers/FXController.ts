import { Request, Response, NextFunction } from 'express';
import FXService from '../services/FXService';
import { AppError } from '../middleware/errorHandler';

const parsePositiveId = (raw: unknown, label = 'id'): number => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new AppError(`Valid ${label} is required`, 400);
  }
  return n;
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
}

export default new FXController();
