import { NextFunction, Request, Response } from 'express';
import { AppError } from '../middleware/errorHandler';
import { CONNECTORS } from '../services/accountingExport/connectors';
import {
  deleteMapping,
  downloadLink,
  listMappings,
  listRuns,
  previewExport,
  runExport,
  upsertMappings,
} from '../services/accountingExport/exportService';
import { AccountingExportError } from '../services/accountingExport/types';
import { sendError, sendOk } from '../utils/respond';

const userIdOf = (req: Request): number => {
  const id = Number((req as any).user?.id);
  if (!Number.isInteger(id) || id <= 0) throw new AppError('User not authenticated', 401);
  return id;
};

const wrap = (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((error) => {
      if (error instanceof AccountingExportError) {
        sendError(res, error.statusCode, error.message, error.details);
        return;
      }
      next(error);
    });

export const listTargets = wrap(async (_req, res) => {
  sendOk(res, Object.values(CONNECTORS).map((c) => ({
    target: c.target,
    label: c.label,
    columns: c.columns,
    defaultDateFormat: c.defaultDateFormat,
    currencyMode: c.currencyMode,
    requiredMappingFields: c.requiredMappingFields,
    notes: c.notes,
    directApiPush: false,
  })));
});

export const getMappings = wrap(async (req, res) => {
  const data = await listMappings(Number(req.query.fundId), req.query.target as string | undefined);
  sendOk(res, data);
});

export const putMappings = wrap(async (req, res) => {
  const { fundId, target, mappings } = req.body;
  const data = await upsertMappings(fundId, target, mappings, userIdOf(req));
  sendOk(res, data);
});

export const removeMapping = wrap(async (req, res) => {
  await deleteMapping(Number(req.params.id));
  sendOk(res, null);
});

export const preview = wrap(async (req, res) => {
  const { fundId, target, periodStart, periodEnd } = req.query as any;
  sendOk(res, await previewExport(Number(fundId), target, periodStart, periodEnd));
});

export const createRun = wrap(async (req, res) => {
  const result = await runExport({ ...req.body, userId: userIdOf(req) });
  sendOk(res, result, { status: result.run ? 201 : 200 });
});

export const getRuns = wrap(async (req, res) => {
  sendOk(res, await listRuns(Number(req.query.fundId), req.query.target as string | undefined));
});

export const download = wrap(async (req, res) => {
  sendOk(res, await downloadLink(Number(req.params.id)));
});
