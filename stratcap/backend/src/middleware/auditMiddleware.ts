import { Response, NextFunction } from 'express';
import { appendAuditEntry } from '../services/governance/auditChain';
import { redactSensitive } from '../services/governance/canonical';
import { AuthRequest } from './auth';
import logger from '../utils/logger';

/**
 * Audit trail for API mutations.
 *
 * Mounted on /api. For every POST/PUT/PATCH/DELETE that finishes with a 2xx status and has an
 * authenticated user, one hash-chained AuditLog row is written after the response is sent, so
 * the chain lock is never on the request path. appendAuditEntry retries and falls back to an
 * unchained row (reported by /api/audit/verify) rather than dropping the event.
 *
 * Unauthenticated mutations (sign-in, registration, password reset) are not recorded here
 * because AuditLog.userId is required; the auth service records those flows itself.
 *
 * Entity resolution, from the request path (`/api/<resource>/<id>/<sub-resource...>`):
 *   - entityType: the resource segment before the last id, or the first segment when the
 *     path has no id, singularized and snake_cased (`fund-families` -> `fund_family`).
 *   - entityId: the last numeric path id, else the `id` of the JSON response's `data`
 *     (create calls). When neither exists (bulk updates, preferences, UUID-keyed rows),
 *     the acting user's id is stored and `metadata.entityIdSource` is `'actor'`, so the row
 *     still satisfies AuditLog's positive-integer entityId without pretending to be the entity.
 */

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const MAX_AUDIT_PAYLOAD_CHARS = 20_000;

/**
 * Deep-copy a request body with credentials, tokens, bank details and tax/national ids replaced
 * by `[REDACTED]` (see services/governance/canonical.ts for the key list). Runs before the row is
 * hashed and stored, so the secret never reaches the audit table or its hash.
 */
export const sanitizeAuditPayload = (value: unknown): unknown => redactSensitive(value);

const singularize = (segment: string): string => {
  const snake = segment.replace(/-/g, '_').toLowerCase();
  if (snake.endsWith('ies')) return `${snake.slice(0, -3)}y`;
  if (snake.endsWith('sses')) return snake.slice(0, -2);
  if (snake.endsWith('s') && !snake.endsWith('ss')) return snake.slice(0, -1);
  return snake;
};

const isNumericId = (segment: string): boolean => /^[1-9]\d{0,9}$/.test(segment);
const isUuid = (segment: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment);

type AuditAction = 'create' | 'update' | 'delete' | 'approve' | 'reject' | 'logout';

const deriveAction = (method: string, segments: string[]): AuditAction => {
  const last = segments[segments.length - 1]?.toLowerCase();
  if (last === 'approve') return 'approve';
  if (last === 'reject') return 'reject';
  if (last === 'logout') return 'logout';
  if (method === 'POST') return 'create';
  if (method === 'DELETE') return 'delete';
  return 'update';
};

const responseEntityId = (body: unknown): number | undefined => {
  const data = (body as { data?: unknown } | undefined)?.data;
  const candidate = Array.isArray(data) ? data[0] : data;
  const id = (candidate as { id?: unknown } | undefined)?.id;
  const numeric = typeof id === 'number' ? id : typeof id === 'string' && isNumericId(id) ? Number(id) : undefined;
  return numeric !== undefined && Number.isInteger(numeric) && numeric > 0 ? numeric : undefined;
};

export interface AuditTarget {
  entityType: string;
  entityId?: number;
  entityKey?: string;
  subResource?: string;
}

/** Work out which entity a mutation touched from its /api path (exported for tests). */
export const resolveAuditTarget = (apiPath: string, responseBody?: unknown): AuditTarget => {
  const segments = apiPath.split('?')[0].split('/').filter(Boolean);
  if (segments[0] === 'api') segments.shift();

  let idIndex = -1;
  for (let i = segments.length - 1; i > 0; i -= 1) {
    if (isNumericId(segments[i]) || isUuid(segments[i])) {
      idIndex = i;
      break;
    }
  }

  if (idIndex === -1) {
    return {
      entityType: singularize(segments[0] || 'api'),
      entityId: responseEntityId(responseBody),
      subResource: segments.slice(1).join('/') || undefined,
    };
  }

  const idSegment = segments[idIndex];
  return {
    entityType: singularize(segments[idIndex - 1]),
    entityId: isNumericId(idSegment) ? Number(idSegment) : undefined,
    entityKey: idSegment,
    subResource: segments.slice(idIndex + 1).join('/') || undefined,
  };
};

const boundedPayload = (body: unknown): Record<string, unknown> | undefined => {
  if (body === undefined || body === null) return undefined;
  const sanitized = sanitizeAuditPayload(body);
  const wrapped = (typeof sanitized === 'object' && !Array.isArray(sanitized)
    ? sanitized
    : { value: sanitized }) as Record<string, unknown>;
  if (Object.keys(wrapped).length === 0) return undefined;
  const serialized = JSON.stringify(wrapped);
  if (serialized.length > MAX_AUDIT_PAYLOAD_CHARS) {
    return { truncated: true, keys: Object.keys(wrapped), size: serialized.length };
  }
  return wrapped;
};

const positiveInt = (value: unknown): number | undefined => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && isNumericId(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

/** Fund the mutation belongs to, when it can be told from the path, body or response (exported for tests). */
export const resolveAuditFundId = (target: AuditTarget, body: unknown, responseBody: unknown): number | undefined => {
  if (target.entityType === 'fund' && target.entityId) return target.entityId;
  const fromBody = positiveInt((body as { fundId?: unknown } | undefined)?.fundId);
  if (fromBody) return fromBody;
  const data = (responseBody as { data?: unknown } | undefined)?.data;
  return positiveInt((data as { fundId?: unknown } | undefined)?.fundId);
};

export const auditTrail = (req: AuthRequest, res: Response, next: NextFunction): void => {
  if (!MUTATING_METHODS.has(req.method)) {
    next();
    return;
  }

  const startedAt = Date.now();
  let responseBody: unknown;
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    responseBody = body;
    return originalJson(body);
  }) as Response['json'];

  res.on('finish', () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return;
    const userId = req.user?.id;
    if (!userId) return;

    try {
      const path = req.originalUrl.split('?')[0];
      const target = resolveAuditTarget(path, responseBody);
      const action = deriveAction(req.method, path.split('/').filter(Boolean));
      const entityIdSource = target.entityId !== undefined ? (target.entityKey ? 'path' : 'response') : 'actor';

      appendAuditEntry({
        entityType: target.entityType,
        entityId: target.entityId ?? userId,
        action,
        userId,
        fundId: resolveAuditFundId(target, req.body, responseBody) ?? null,
        ipAddress: req.ip || req.socket?.remoteAddress || undefined,
        userAgent: req.get('user-agent') || undefined,
        newValues: req.method === 'DELETE' ? undefined : boundedPayload(req.body),
        metadata: {
          method: req.method,
          path,
          statusCode: res.statusCode,
          durationMs: Date.now() - startedAt,
          entityIdSource,
          ...(target.entityKey && target.entityId === undefined ? { entityKey: target.entityKey } : {}),
          ...(target.subResource ? { subResource: target.subResource } : {}),
          ...((responseBody as { approvalRequired?: boolean } | undefined)?.approvalRequired
            ? { approvalRequired: true, approvalRequestId: (responseBody as { approvalRequestId?: number }).approvalRequestId }
            : {}),
        },
        description: `${req.method} ${path}`,
      }).catch((error: unknown) => {
        logger.warn('Audit trail write failed', {
          path,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    } catch (error) {
      logger.warn('Audit trail entry could not be built', {
        path: req.originalUrl,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  next();
};

export default auditTrail;
