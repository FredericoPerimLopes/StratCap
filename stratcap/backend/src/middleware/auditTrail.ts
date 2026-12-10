// The audit trail: one AuditLog row for every write the API accepted. The row is written after
// the response has gone out, so a failure to write it can never fail the request it describes.
import { NextFunction, Request, Response } from 'express';
import { AuditLog } from '../models';
import logger from '../utils/logger';
import { AuthRequest } from './auth';

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SECRET_KEY = /password|token|secret|authorization|backupcodes/i;
const REMOVED = '[removed]';
const MAX_BODY_CHARS = 20000;

/** A copy of the body with every password, token and secret blanked, at any depth. */
export const withoutSecrets = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(withoutSecrets);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [key, SECRET_KEY.test(key) ? REMOVED : withoutSecrets(inner)])
    );
  }
  return value;
};

// Collections whose records go by another name than the singular of the path segment.
const NAMES: Record<string, string> = {
  'capital-calls': 'capital_activity',
  distributions: 'capital_activity',
  waterfall: 'waterfall_calculation',
  calculations: 'fee_calculation',
  offsets: 'fee_offset',
  drawdowns: 'credit_drawdown',
  paydowns: 'credit_paydown',
  distribution: 'distribution_event',
};
const snake = (segment: string): string => segment.replace(/[-.]/g, '_').toLowerCase();
const singular = (segment: string): string =>
  NAMES[segment] ?? snake(segment.replace(/ies$/, 'y').replace(/sses$/, 'ss').replace(/([^s])s$/, '$1'));
const isCollection = (segment: string): boolean => segment in NAMES || /[^s]s$/.test(segment) && !segment.endsWith('status');
const isId = (segment: string): boolean => /^\d+$/.test(segment);

const firstId = (...candidates: unknown[]): number | null => {
  const found = candidates.map(Number).find((candidate) => Number.isInteger(candidate) && candidate > 0);
  return found ?? null;
};

export interface AuditSubject {
  action: string;
  entityType: string;
  entityId: number | null;
}

/**
 * Names what a request did from its method and path. The record is the first one the path names by id
 * (/capital-activities/7/approve is "approve" on capital_activity 7). A path with no id creates a record
 * when it ends in a collection (its id is read from the reply) and otherwise runs the action it ends in.
 */
export const describeRequest = (method: string, path: string, reply?: any): AuditSubject => {
  const segments = path.split('?')[0].split('/').filter(Boolean);
  if (segments[0] === 'api') segments.shift();
  const verb = { POST: 'create', PUT: 'update', PATCH: 'update', DELETE: 'delete' }[method] ?? method.toLowerCase();

  if (segments[0] === 'auth') {
    return { action: snake(segments.slice(1).join('_')) || verb, entityType: 'account', entityId: null };
  }

  const at = segments.findIndex((segment, index) => index > 0 && isId(segment));
  if (at > 0) {
    const rest = segments.slice(at + 1).filter((segment) => !isId(segment));
    const last = rest[rest.length - 1];
    let action = verb;
    if (last && isCollection(last) && method !== 'PUT' && method !== 'PATCH') {
      action = `${method === 'DELETE' ? 'remove' : 'add'}_${singular(last)}`;
    } else if (last) {
      action = snake(last);
    }
    return { action, entityType: singular(segments[at - 1]), entityId: Number(segments[at]) };
  }

  const last = segments[segments.length - 1] ?? '';
  const data = reply?.data ?? reply ?? {};
  const entityId = firstId(data.id, data.capitalActivity?.id, data.calculation?.id, data.journalEntry?.id, reply?.id);
  if (isCollection(last)) {
    return { action: verb, entityType: singular(last), entityId };
  }
  const owner = segments.length > 1 ? segments[segments.length - 2] : last;
  return { action: segments.length > 1 ? snake(last) : verb, entityType: singular(owner), entityId };
};

const pending = new Set<Promise<unknown>>();

/** Resolves once every audit row whose request has finished is written. For tests and shutdown. */
export const auditWritesSettled = async (): Promise<void> => {
  while (pending.size > 0) {
    await Promise.allSettled([...pending]);
  }
};

const record = async (req: AuthRequest, res: Response, reply: unknown): Promise<void> => {
  const path = req.originalUrl.split('?')[0];
  const subject: AuditSubject = { ...describeRequest(req.method, path, reply), ...(res.locals.audit ?? {}) };
  let body = withoutSecrets(req.body ?? {});
  if (JSON.stringify(body).length > MAX_BODY_CHARS) {
    body = { note: 'Request body too large to keep', keys: Object.keys(req.body ?? {}) };
  }
  await AuditLog.create({
    ...subject,
    userId: req.user?.id ?? res.locals.auditUserId ?? null,
    newValues: body as Record<string, any>,
    metadata: { method: req.method, path, statusCode: res.statusCode },
    description: `${req.method} ${path}`,
    ipAddress: req.ip,
    userAgent: req.get('user-agent'),
    timestamp: new Date(),
  });
};

export const auditTrail = (req: Request, res: Response, next: NextFunction): void => {
  if (!WRITES.has(req.method)) {
    return next();
  }
  let reply: unknown;
  const sendJson = res.json.bind(res);
  res.json = (body?: any) => {
    reply = body;
    return sendJson(body);
  };
  res.on('finish', () => {
    if (res.statusCode < 200 || res.statusCode >= 400) {
      return;
    }
    const write = record(req as AuthRequest, res, reply)
      .catch((error) => logger.error(`Audit row not written for ${req.method} ${req.originalUrl}: ${error?.message ?? error}`))
      .finally(() => pending.delete(write));
    pending.add(write);
  });
  next();
};
