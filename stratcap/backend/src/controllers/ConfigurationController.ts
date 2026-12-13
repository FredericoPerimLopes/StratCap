import { Response, NextFunction } from 'express';
import { Op, WhereOptions } from 'sequelize';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { AuditLog, User } from '../models';
import WorkflowConfiguration from '../models/WorkflowConfiguration';
import {
  configurationService,
  SystemSettingInput,
  UserPreferenceInput,
} from '../services/ConfigurationService';

const PREFERENCE_ENVELOPE_KEYS = new Set(['preferenceKey', 'preferenceValue', 'category', 'dataType', 'description']);

const requireUserId = (req: AuthRequest): number => {
  if (!req.user) {
    throw new AppError('User not authenticated', 401);
  }
  return req.user.id;
};

/** Service-level validation errors become 400s; everything else falls through to the error handler. */
const asClientError = (error: unknown): unknown => {
  if (error instanceof AppError) return error;
  if (error instanceof Error && /required|invalid|unknown|must|already exists|not found/i.test(error.message)) {
    const status = /not found/i.test(error.message) ? 404 : /already exists/i.test(error.message) ? 409 : 400;
    return new AppError(error.message, status);
  }
  return error;
};

/**
 * Normalize a system-settings body: `{ configKey, configValue, ... }` or `{ settings: [...] }`.
 */
const parseSystemSettings = (body: any): SystemSettingInput[] => {
  if (Array.isArray(body?.settings)) {
    if (body.settings.length === 0) {
      throw new AppError('settings must not be empty', 400);
    }
    return body.settings;
  }
  if (body && typeof body === 'object' && 'configKey' in body) {
    return [body];
  }
  throw new AppError('Provide { configKey, configValue } or { settings: [...] }', 400);
};

/**
 * Normalize a preferences body: `{ preferenceKey, preferenceValue, ... }`, `{ preferences: [...] }`,
 * or a plain key-value map such as `{ theme: 'dark', pageSize: 50 }`.
 */
const parsePreferences = (body: any): UserPreferenceInput[] => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be an object', 400);
  }
  if (Array.isArray(body.preferences)) {
    if (body.preferences.length === 0) {
      throw new AppError('preferences must not be empty', 400);
    }
    return body.preferences;
  }
  if ('preferenceKey' in body) {
    return [body];
  }
  const entries = Object.entries(body).filter(([key]) => !PREFERENCE_ENVELOPE_KEYS.has(key));
  if (entries.length === 0) {
    throw new AppError('No preferences provided', 400);
  }
  return entries.map(([preferenceKey, preferenceValue]) => ({ preferenceKey, preferenceValue }));
};

const parseOptionalInt = (value: unknown, name: string): number | undefined => {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new AppError(`${name} must be a positive integer`, 400);
  }
  return parsed;
};

export class ConfigurationController {
  /** GET /system — persisted system settings (defaults are seeded when the table is empty). */
  getSystemSettings = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = requireUserId(req);
      const category = typeof req.query.category === 'string' ? req.query.category : undefined;
      const settings = await configurationService.listSystemSettings(userId, category);
      res.status(200).json({ success: true, data: settings });
    } catch (error) {
      next(asClientError(error));
    }
  };

  /** PUT /system — upsert one setting or a `settings` array (admin only). */
  updateSystemSettings = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = requireUserId(req);
      const inputs = parseSystemSettings(req.body);
      const saved = await configurationService.upsertSystemSettings(inputs, userId);
      res.status(200).json({ success: true, data: Array.isArray(req.body?.settings) ? saved : saved[0] });
    } catch (error) {
      next(asClientError(error));
    }
  };

  /** PUT /system/:key — upsert a single setting by key (admin only). */
  updateSystemSetting = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = requireUserId(req);
      const body = req.body ?? {};
      const configValue = 'configValue' in body ? body.configValue : body.value;
      const saved = await configurationService.upsertSystemSetting(
        {
          configKey: req.params.key,
          configValue,
          category: body.category,
          dataType: body.dataType,
          description: body.description,
          isPublic: body.isPublic,
        },
        userId
      );
      res.status(200).json({ success: true, data: saved });
    } catch (error) {
      next(asClientError(error));
    }
  };

  /** GET /preferences — the signed-in user's stored preference rows. */
  getPreferences = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = requireUserId(req);
      const rows = await configurationService.listUserPreferences(userId);
      const values: Record<string, unknown> = {};
      rows.forEach((row) => {
        values[row.preferenceKey] = row.getParsedValue();
      });
      res.status(200).json({ success: true, data: rows, values });
    } catch (error) {
      next(asClientError(error));
    }
  };

  /** PUT /preferences — upsert preferences for the signed-in user. */
  updatePreferences = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = requireUserId(req);
      const inputs = parsePreferences(req.body);
      const saved = await configurationService.upsertUserPreferences(userId, inputs);
      res.status(200).json({ success: true, data: saved });
    } catch (error) {
      next(asClientError(error));
    }
  };

  /** GET /workflows — workflow configurations, filterable by module, fundId and isActive. */
  getWorkflows = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { module, isActive } = req.query;
      const workflows = await configurationService.listWorkflowConfigurations({
        module: typeof module === 'string' ? module : undefined,
        fundId: parseOptionalInt(req.query.fundId, 'fundId'),
        isActive: isActive === undefined ? undefined : isActive === 'true',
      });
      res.status(200).json({ success: true, data: workflows });
    } catch (error) {
      next(asClientError(error));
    }
  };

  /** POST /workflows — create a workflow configuration. */
  createWorkflow = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = requireUserId(req);
      const body = req.body ?? {};
      const workflow = await configurationService.createWorkflowConfiguration(
        {
          workflowName: body.workflowName,
          workflowType: body.workflowType,
          module: body.module,
          triggerEvent: body.triggerEvent,
          conditions: body.conditions,
          actions: body.actions,
          isActive: body.isActive,
          priority: body.priority,
          fundId: parseOptionalInt(body.fundId, 'fundId'),
          metadata: body.metadata,
        },
        userId
      );
      res.status(201).json({ success: true, data: workflow });
    } catch (error) {
      next(asClientError(error));
    }
  };

  /** PUT /workflows/:id — update a workflow configuration. */
  updateWorkflow = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = requireUserId(req);
      const existing = await WorkflowConfiguration.findByPk(req.params.id);
      if (!existing) {
        throw new AppError('Workflow configuration not found', 404);
      }
      const allowed = [
        'workflowName', 'workflowType', 'module', 'triggerEvent', 'conditions',
        'actions', 'isActive', 'priority', 'fundId', 'metadata',
      ] as const;
      const updates: Record<string, unknown> = {};
      for (const field of allowed) {
        if (req.body && field in req.body) {
          updates[field] = field === 'fundId' ? parseOptionalInt(req.body.fundId, 'fundId') ?? null : req.body[field];
        }
      }
      const workflow = await configurationService.updateWorkflowConfiguration(req.params.id, updates, userId);
      res.status(200).json({ success: true, data: workflow });
    } catch (error) {
      next(asClientError(error));
    }
  };

  /** GET /audit-logs — recent audit entries, filterable by entityType, action and userId. */
  getAuditLogs = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const limit = Math.min(parseOptionalInt(req.query.limit, 'limit') ?? 100, 500);
      const where: Record<string | symbol, unknown> = {};
      if (typeof req.query.entityType === 'string' && req.query.entityType) {
        where.entityType = req.query.entityType;
      }
      if (typeof req.query.action === 'string' && req.query.action) {
        where.action = req.query.action;
      }
      const userId = parseOptionalInt(req.query.userId, 'userId');
      if (userId !== undefined) {
        where.userId = userId;
      }
      if (typeof req.query.since === 'string' && req.query.since) {
        const since = new Date(req.query.since);
        if (Number.isNaN(since.getTime())) {
          throw new AppError('since must be a valid date', 400);
        }
        where.timestamp = { [Op.gte]: since };
      }

      const logs = await AuditLog.findAll({
        where: where as WhereOptions,
        order: [['timestamp', 'DESC']],
        limit,
        include: [{ model: User, as: 'user', attributes: ['id', 'email', 'firstName', 'lastName'] }],
      });
      res.status(200).json({ success: true, data: logs, count: logs.length });
    } catch (error) {
      next(asClientError(error));
    }
  };
}

export const configurationController = new ConfigurationController();
export default configurationController;
