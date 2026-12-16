import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import AuditLog from '../models/AuditLog';
import User from '../models/User';
import { appendAuditEntry, verifyAuditChain } from '../services/governance';
import { AuditFilters, buildAuditWhere, streamAuditExport } from '../services/governance/auditQuery';
import logger from '../utils/logger';
import { sendError, sendOk } from '../utils/respond';
import { statusOf } from '../middleware/errorHandler';

const parseDate = (value: unknown, endOfDay = false): Date | undefined => {
  if (!value) return undefined;
  const text = String(value);
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(text) && endOfDay ? `${text}T23:59:59.999Z` : text);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

const parseInt0 = (value: unknown): number | undefined => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

export const filtersFrom = (query: Record<string, unknown>): AuditFilters => ({
  startDate: parseDate(query.startDate),
  endDate: parseDate(query.endDate, true),
  userId: parseInt0(query.userId),
  action: query.action ? String(query.action) : undefined,
  entityType: query.entityType ? String(query.entityType) : undefined,
  entityId: parseInt0(query.entityId),
  fundId: parseInt0(query.fundId),
});

const describeFilters = (filters: AuditFilters) =>
  Object.fromEntries(
    Object.entries(filters)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]),
  );

class AuditController {
  listLogs = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
      const { rows, count } = await AuditLog.findAndCountAll({
        where: buildAuditWhere(filtersFrom(req.query)),
        order: [['id', 'DESC']],
        limit,
        offset: (page - 1) * limit,
        include: [{ model: User, as: 'user', attributes: ['id', 'email', 'firstName', 'lastName'] }],
      });
      sendOk(res, rows, { pagination: { page, limit, total: count, totalPages: Math.ceil(count / limit) } });
    } catch (error) {
      sendError(res, statusOf(error, 500), error instanceof Error ? error.message : 'Failed to list audit logs');
    }
  };

  verify = async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      sendOk(res, await verifyAuditChain());
    } catch (error) {
      sendError(res, statusOf(error, 500), error instanceof Error ? error.message : 'Verification failed');
    }
  };

  export = async (req: AuthRequest, res: Response): Promise<void> => {
    const format = req.query.format === 'jsonl' ? 'jsonl' : 'csv';
    const filters = filtersFrom(req.query);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    res.status(200);
    res.setHeader('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="audit-log-${stamp}.${format}"`);
    res.setHeader('Cache-Control', 'no-store');

    let rowCount = 0;
    let failure: string | null = null;
    try {
      rowCount = await streamAuditExport(res, filters, format);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      logger.error('Audit export failed', { error: failure });
    }
    // Recorded after streaming so the export row is not part of its own output.
    try {
      await appendAuditEntry({
        entityType: 'audit_log',
        entityId: req.user!.id,
        action: 'export',
        userId: req.user!.id,
        ipAddress: req.ip || undefined,
        userAgent: req.get('user-agent') || undefined,
        metadata: {
          format,
          filters: describeFilters(filters),
          rowCount,
          completed: failure === null && !res.destroyed,
          entityIdSource: 'actor',
          ...(failure ? { error: failure } : {}),
        },
        description: `Audit log export (${format}, ${rowCount} rows)`,
      });
    } catch (error) {
      logger.error('Could not record audit export', { error: error instanceof Error ? error.message : String(error) });
    }
    res.end();
  };
}

export default new AuditController();
