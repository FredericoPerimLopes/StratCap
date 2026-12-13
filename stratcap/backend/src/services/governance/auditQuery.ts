import { once } from 'events';
import { Writable } from 'stream';
import { Op, WhereOptions } from 'sequelize';
import AuditLog from '../../models/AuditLog';

export interface AuditFilters {
  startDate?: Date;
  endDate?: Date;
  userId?: number;
  action?: string;
  entityType?: string;
  entityId?: number;
  fundId?: number;
}

/** Shared by list and export so an export of a filter returns exactly the rows the list counts. */
export const buildAuditWhere = (filters: AuditFilters): WhereOptions => {
  const and: any[] = [];
  if (filters.startDate || filters.endDate) {
    const range: Record<symbol, Date> = {};
    if (filters.startDate) range[Op.gte] = filters.startDate;
    if (filters.endDate) range[Op.lte] = filters.endDate;
    and.push({ timestamp: range });
  }
  if (filters.userId) and.push({ userId: filters.userId });
  if (filters.action) and.push({ action: filters.action });
  if (filters.entityType) and.push({ entityType: filters.entityType });
  if (filters.entityId) and.push({ entityId: filters.entityId });
  if (filters.fundId) {
    and.push({ [Op.or]: [{ fundId: filters.fundId }, { entityType: 'fund', entityId: filters.fundId }] });
  }
  return and.length ? { [Op.and]: and } : {};
};

export const EXPORT_COLUMNS = [
  'id', 'chainSeq', 'timestamp', 'userId', 'action', 'entityType', 'entityId', 'fundId', 'riskLevel',
  'complianceRelevant', 'description', 'ipAddress', 'userAgent', 'sessionId', 'changes', 'oldValues',
  'newValues', 'metadata', 'prevHash', 'hash',
] as const;

const csvCell = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  let text: string;
  if (value instanceof Date) text = value.toISOString();
  else if (typeof value === 'object') text = JSON.stringify(value);
  else text = String(value);
  // Neutralize spreadsheet formula injection, then quote per RFC 4180.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const toCsvLine = (row: Record<string, unknown>): string => `${EXPORT_COLUMNS.map((c) => csvCell(row[c])).join(',')}\n`;

export const toJsonLine = (row: Record<string, unknown>): string => {
  const out: Record<string, unknown> = {};
  for (const c of EXPORT_COLUMNS) {
    const v = row[c];
    out[c] = v instanceof Date ? v.toISOString() : v ?? null;
  }
  return `${JSON.stringify(out)}\n`;
};

/**
 * Stream matching rows (oldest first) in keyset-paginated batches, honouring backpressure.
 * Returns the number of rows written; stops early if the client goes away.
 */
export async function streamAuditExport(
  out: Writable,
  filters: AuditFilters,
  format: 'csv' | 'jsonl',
  batchSize = 1000,
): Promise<number> {
  const where = buildAuditWhere(filters);
  if (format === 'csv') out.write(`${EXPORT_COLUMNS.join(',')}\n`);
  let afterId = 0;
  let count = 0;
  for (;;) {
    const rows = (await AuditLog.findAll({
      where: { [Op.and]: [where, { id: { [Op.gt]: afterId } }] },
      order: [['id', 'ASC']],
      limit: batchSize,
      raw: true,
    })) as unknown as Record<string, unknown>[];
    if (rows.length === 0) break;
    for (const row of rows) {
      if (out.destroyed) return count;
      const ok = out.write(format === 'csv' ? toCsvLine(row) : toJsonLine(row));
      count += 1;
      if (!ok) await Promise.race([once(out, 'drain'), once(out, 'close')]);
    }
    afterId = Number(rows[rows.length - 1].id);
    if (rows.length < batchSize) break;
  }
  return count;
}
