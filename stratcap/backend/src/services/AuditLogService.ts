// Reading the audit trail that middleware/auditTrail.ts writes.
import { Op, WhereOptions } from 'sequelize';
import { AuditLog, User } from '../models';

export interface AuditFilter {
  userId?: number;
  entityType?: string;
  entityId?: number;
  action?: string;
  from?: Date;
  to?: Date;
  page?: number;
  limit?: number;
}

const actor = { model: User, as: 'user', attributes: ['id', 'email', 'firstName', 'lastName'] };

export class AuditLogService {
  async search(filter: AuditFilter) {
    const where: WhereOptions = {};
    for (const key of ['userId', 'entityType', 'entityId', 'action'] as const) {
      if (filter[key] !== undefined) (where as any)[key] = filter[key];
    }
    if (filter.from || filter.to) {
      (where as any).timestamp = {
        ...(filter.from && { [Op.gte]: filter.from }),
        ...(filter.to && { [Op.lte]: filter.to }),
      };
    }
    const limit = filter.limit ?? 25;
    const page = filter.page ?? 1;
    const { rows, count } = await AuditLog.findAndCountAll({
      where, include: [actor], order: [['timestamp', 'DESC'], ['id', 'DESC']], limit, offset: (page - 1) * limit,
    });
    return { rows, pagination: { total: count, page, limit, pages: Math.ceil(count / limit) } };
  }

  /** The record types that appear in the log, for the screen's filter. */
  async entityTypes(): Promise<string[]> {
    const rows = await AuditLog.findAll({ attributes: ['entityType'], group: ['entityType'], order: [['entityType', 'ASC']] });
    return rows.map((row) => row.entityType);
  }

  history(entityType: string, entityId: number): Promise<AuditLog[]> {
    return AuditLog.findAll({
      where: { entityType, entityId }, include: [actor], order: [['timestamp', 'DESC'], ['id', 'DESC']], limit: 200,
    });
  }
}

export default new AuditLogService();
