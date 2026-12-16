import crypto from 'crypto';
import { Op, QueryTypes, Transaction, UniqueConstraintError } from 'sequelize';
import sequelize from '../../db/database';
import NotificationQueue, {
  NotificationAttachmentRef,
  NotificationQueueStatus,
  NOTIFICATION_QUEUE_STATUSES,
} from '../../models/NotificationQueue';
import { LIFECYCLES } from '../../models/lifecycles';
import { checkedStatusChange } from '../../utils/stateMachine';
import { backoffDelayMs, workerConfig } from './config';

/**
 * Postgres outbox on "NotificationQueue". Rows are claimed with FOR UPDATE SKIP LOCKED, so any
 * number of replicas can poll the same table and each row goes to exactly one of them. A claim
 * stamps locked_at / locked_by; every later state change is conditional on still holding that
 * lease, so a worker whose lease expired (and whose row was reclaimed) cannot overwrite it.
 */

export type DeliveryState = 'queued' | 'sending' | 'retrying' | 'sent' | 'failed' | 'dead_letter' | 'cancelled';

export interface EnqueueEmailParams {
  recipientId: number;
  recipientType?: 'user' | 'investor' | 'group';
  toEmail: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: NotificationAttachmentRef[];
  createdBy: number;
  entityType?: string;
  entityId?: number;
  metadata?: Record<string, any>;
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  /** Same key = same notice to the same recipient; a live row with it blocks another enqueue. */
  dedupeKey?: string;
  /** Enqueue even when a live row with the same dedupe key exists. */
  force?: boolean;
  transaction?: Transaction;
}

export interface EnqueueResult {
  created: boolean;
  row: NotificationQueue;
}

const TABLE = '"NotificationQueue"';

/** The raw UPDATEs below bypass the model hooks, so each checks its change against the table. */
const statusChange = (from: NotificationQueueStatus[], to: NotificationQueueStatus) =>
  checkedStatusChange(LIFECYCLES.NotificationQueue, from, to);

export function deliveryState(row: Pick<NotificationQueue, 'status' | 'retryCount' | 'maxRetries' | 'nextAttemptAt'>): DeliveryState {
  switch (row.status) {
    case 'pending':
      return Number(row.retryCount) > 0 ? 'retrying' : 'queued';
    case 'processing':
      return 'sending';
    case 'failed':
      return row.nextAttemptAt && Number(row.retryCount) < Number(row.maxRetries) ? 'retrying' : 'failed';
    default:
      return row.status as DeliveryState;
  }
}

/** API view of a row: no storage keys, plus derived delivery fields. */
export const redactLinkTokens = (text: string): string =>
  text.replace(/([?&](?:token|code|key)=)[^&\s"'<>)]+/gi, '$1[redacted]');

export function serializeQueueItem(row: NotificationQueue) {
  const json: any = typeof row.toJSON === 'function' ? row.toJSON() : { ...row };
  const attachments: NotificationAttachmentRef[] = Array.isArray(json.attachments) ? json.attachments : [];
  delete json.htmlMessage;
  delete json.lockedBy;
  return {
    ...json,
    // Invitation links carry a live single-use credential; queue viewers see the email, not the key.
    message: typeof json.message === 'string' ? redactLinkTokens(json.message) : json.message,
    attachments: attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, size: a.size })),
    deliveryState: deliveryState(row),
    attempts: Number(row.retryCount || 0),
    maxAttempts: Number(row.maxRetries || 0),
    lastError: row.failureReason || null,
  };
}

export async function findLiveByDedupeKey(dedupeKey: string, transaction?: Transaction): Promise<NotificationQueue | null> {
  return NotificationQueue.findOne({
    where: { dedupeKey, status: { [Op.ne]: 'cancelled' } },
    order: [['id', 'DESC']],
    transaction,
  });
}

export async function enqueueEmail(params: EnqueueEmailParams): Promise<EnqueueResult> {
  if (params.dedupeKey && !params.force) {
    const existing = await findLiveByDedupeKey(params.dedupeKey, params.transaction);
    if (existing) return { created: false, row: existing };
  }
  const dedupeKey = params.dedupeKey
    ? (params.force ? `${params.dedupeKey}#force-${crypto.randomUUID()}` : params.dedupeKey).slice(0, 255)
    : null;
  try {
    const row = await NotificationQueue.create({
      type: 'email',
      priority: params.priority || 'high',
      status: 'pending',
      recipientId: params.recipientId,
      recipientType: params.recipientType || 'investor',
      subject: params.subject.slice(0, 255),
      message: params.text,
      htmlMessage: params.html ?? null,
      attachments: params.attachments || [],
      channel: { email: params.toEmail },
      entityType: params.entityType,
      entityId: params.entityId,
      metadata: { ...(params.metadata || {}), ...(params.force ? { forced: true } : {}) },
      maxRetries: workerConfig().maxAttempts,
      dedupeKey,
      nextAttemptAt: null,
      createdBy: params.createdBy,
    }, { transaction: params.transaction });
    return { created: true, row };
  } catch (err) {
    // Two dispatch clicks racing: the partial unique index lets exactly one insert win.
    if (err instanceof UniqueConstraintError && params.dedupeKey) {
      const existing = await findLiveByDedupeKey(params.dedupeKey, params.transaction);
      if (existing) return { created: false, row: existing };
    }
    throw err;
  }
}

/**
 * Rows stuck in processing past the visibility timeout on their final attempt: the outcome is
 * unknown (the worker died mid-send), so they go to dead_letter for a human instead of a resend.
 */
export async function deadLetterExpiredFinalAttempts(visibilityTimeoutMs: number): Promise<number> {
  const rows = await sequelize.query(
    `UPDATE ${TABLE}
        SET status = :toStatus, failed_at = now(), locked_at = NULL, locked_by = NULL, updated_at = now(),
            failure_reason = 'Worker lease expired during the final attempt; delivery outcome unknown'
      WHERE type = 'email' AND status IN (:fromStatuses) AND retry_count >= max_retries
        AND locked_at < now() - (:ms * interval '1 millisecond')
      RETURNING id`,
    { replacements: { ms: visibilityTimeoutMs, ...statusChange(['processing'], 'dead_letter') }, type: QueryTypes.SELECT },
  );
  return rows.length;
}

/** Atomically claim up to `batchSize` due rows (including expired leases) for `workerId`. */
export async function claimBatch(workerId: string, batchSize: number, visibilityTimeoutMs: number): Promise<NotificationQueue[]> {
  return sequelize.query(
    `WITH picked AS (
       SELECT id FROM ${TABLE}
        WHERE type = 'email' AND status IN (:fromStatuses) AND (
              (status = 'pending'
                 AND (scheduled_at IS NULL OR scheduled_at <= now())
                 AND (next_attempt_at IS NULL OR next_attempt_at <= now()))
           OR (status = 'failed' AND next_attempt_at IS NOT NULL AND next_attempt_at <= now()
                 AND retry_count < max_retries)
           OR (status = 'processing' AND locked_at < now() - (:ms * interval '1 millisecond')))
        ORDER BY priority DESC, COALESCE(next_attempt_at, created_at) ASC, id ASC
        LIMIT :batchSize
        FOR UPDATE SKIP LOCKED
     )
     UPDATE ${TABLE} q
        SET status = :toStatus, locked_at = now(), locked_by = :workerId,
            retry_count = q.retry_count + 1, updated_at = now()
       FROM picked
      WHERE q.id = picked.id
     RETURNING q.*`,
    {
      replacements: { ms: visibilityTimeoutMs, batchSize, workerId, ...statusChange(['pending', 'failed', 'processing'], 'processing') },
      model: NotificationQueue,
      mapToModel: true,
      type: QueryTypes.SELECT,
    },
  ) as unknown as Promise<NotificationQueue[]>;
}

/** Returns false when the lease was lost (row reclaimed by another worker). */
export async function markSent(id: number, workerId: string, meta: Record<string, any>): Promise<boolean> {
  const rows = await sequelize.query(
    `UPDATE ${TABLE}
        SET status = :toStatus, sent_at = now(), locked_at = NULL, locked_by = NULL, next_attempt_at = NULL,
            metadata = COALESCE(metadata, '{}'::jsonb) || CAST(:meta AS jsonb), updated_at = now()
      WHERE id = :id AND status IN (:fromStatuses) AND locked_by = :workerId
      RETURNING id`,
    { replacements: { id, workerId, meta: JSON.stringify(meta), ...statusChange(['processing'], 'sent') }, type: QueryTypes.SELECT },
  );
  return rows.length > 0;
}

/** Schedules the next attempt with backoff, or dead-letters after max attempts. */
export async function markFailed(
  row: Pick<NotificationQueue, 'id' | 'retryCount' | 'maxRetries'>,
  workerId: string,
  reason: string,
): Promise<{ state: 'retrying' | 'dead_letter' | 'lost_lease'; delayMs?: number }> {
  const exhausted = Number(row.retryCount) >= Number(row.maxRetries);
  const delayMs = exhausted ? undefined : backoffDelayMs(Number(row.retryCount));
  const rows = await sequelize.query(
    `UPDATE ${TABLE}
        SET status = :toStatus, failed_at = now(), failure_reason = :reason, locked_at = NULL, locked_by = NULL,
            next_attempt_at = ${exhausted ? 'NULL' : "now() + (:delayMs * interval '1 millisecond')"},
            updated_at = now()
      WHERE id = :id AND status IN (:fromStatuses) AND locked_by = :workerId
      RETURNING id`,
    {
      replacements: {
        id: row.id,
        workerId,
        ...statusChange(['processing'], exhausted ? 'dead_letter' : 'failed'),
        reason: reason.slice(0, 2000),
        delayMs: delayMs ?? 0,
      },
      type: QueryTypes.SELECT,
    },
  );
  if (rows.length === 0) return { state: 'lost_lease' };
  return exhausted ? { state: 'dead_letter' } : { state: 'retrying', delayMs };
}

/** Admin retry: failed or dead-lettered rows go back to pending with a fresh attempt budget. */
export async function retryItem(id: number, userId: number): Promise<NotificationQueue | null> {
  const row = await NotificationQueue.findByPk(id);
  if (!row || !['failed', 'dead_letter'].includes(row.status)) return null;
  const history = Array.isArray(row.metadata?.manualRetries) ? row.metadata!.manualRetries : [];
  const [count] = await NotificationQueue.update(
    {
      status: 'pending',
      retryCount: 0,
      nextAttemptAt: new Date(),
      lockedAt: null,
      lockedBy: null,
      maxRetries: workerConfig().maxAttempts,
      metadata: {
        ...(row.metadata || {}),
        manualRetries: [...history, { by: userId, at: new Date().toISOString(), previousStatus: row.status }],
      },
    },
    { where: { id, status: { [Op.in]: ['failed', 'dead_letter'] } } },
  );
  return count > 0 ? NotificationQueue.findByPk(id) : null;
}

/** Cancel a row that has not been sent and is not being sent right now. */
export async function cancelItem(id: number, userId: number): Promise<NotificationQueue | null> {
  const row = await NotificationQueue.findByPk(id);
  if (!row || !['pending', 'failed'].includes(row.status)) return null;
  const [count] = await NotificationQueue.update(
    {
      status: 'cancelled',
      nextAttemptAt: null,
      metadata: { ...(row.metadata || {}), cancelledBy: userId, cancelledAt: new Date().toISOString() },
    },
    { where: { id, status: { [Op.in]: ['pending', 'failed'] } } },
  );
  return count > 0 ? NotificationQueue.findByPk(id) : null;
}

export interface QueueListFilters {
  status?: NotificationQueueStatus;
  entityType?: string;
  entityId?: number;
  page?: number;
  pageSize?: number;
}

export async function listQueue(filters: QueueListFilters) {
  const where: Record<string, any> = { type: 'email' };
  if (filters.status && (NOTIFICATION_QUEUE_STATUSES as readonly string[]).includes(filters.status)) where.status = filters.status;
  if (filters.entityType) where.entityType = filters.entityType;
  if (filters.entityId) where.entityId = filters.entityId;
  const pageSize = Math.min(200, Math.max(1, Number(filters.pageSize || 25)));
  const page = Math.max(1, Number(filters.page || 1));
  const { rows, count } = await NotificationQueue.findAndCountAll({
    where,
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: pageSize,
    offset: (page - 1) * pageSize,
  });
  return {
    items: rows.map(serializeQueueItem),
    pagination: { page, pageSize, total: count, totalPages: Math.ceil(count / pageSize) },
  };
}

export async function queueStats() {
  const rows = await sequelize.query<{ status: string; n: string; retrying: string }>(
    `SELECT status::text AS status, COUNT(*) AS n,
            COUNT(*) FILTER (WHERE (status = 'failed' AND next_attempt_at IS NOT NULL AND retry_count < max_retries)
                                OR (status = 'pending' AND retry_count > 0)) AS retrying
       FROM ${TABLE} WHERE type = 'email' GROUP BY status`,
    { type: QueryTypes.SELECT },
  );
  const byStatus: Record<string, number> = Object.fromEntries(NOTIFICATION_QUEUE_STATUSES.map((s) => [s, 0]));
  let retrying = 0;
  for (const r of rows) {
    byStatus[r.status] = Number(r.n);
    retrying += Number(r.retrying);
  }
  const [oldest] = await sequelize.query<{ age: string | null }>(
    `SELECT EXTRACT(EPOCH FROM now() - MIN(created_at)) AS age FROM ${TABLE}
      WHERE type = 'email' AND status IN ('pending', 'processing', 'failed') AND (status <> 'failed' OR next_attempt_at IS NOT NULL)`,
    { type: QueryTypes.SELECT },
  );
  const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
  return {
    total,
    byStatus,
    retrying,
    awaitingDelivery: await countAwaitingDelivery(),
    oldestUndeliveredAgeSeconds: oldest?.age != null ? Math.round(Number(oldest.age)) : null,
  };
}

/** Rows that still need a send (pending, in flight, or waiting for a retry). */
export async function countAwaitingDelivery(): Promise<number> {
  const [row] = await sequelize.query<{ n: string }>(
    `SELECT COUNT(*) AS n FROM ${TABLE}
      WHERE type = 'email' AND (status IN ('pending', 'processing')
         OR (status = 'failed' AND next_attempt_at IS NOT NULL AND retry_count < max_retries))`,
    { type: QueryTypes.SELECT },
  );
  return Number(row?.n || 0);
}
