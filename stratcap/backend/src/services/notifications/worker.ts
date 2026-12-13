import crypto from 'crypto';
import os from 'os';
import logger from '../../utils/logger';
import { registerHealthCheck } from '../../utils/health';
import { registerShutdownHook } from '../../utils/shutdown';
import NotificationQueue from '../../models/NotificationQueue';
import { getStorageFor } from '../storage';
import { NotificationWorkerConfig, workerConfig } from './config';
import { createMailTransporter, mailFrom, TransportMode } from './mailer';
import {
  notificationsDeadLetterTotal,
  notificationsFailedTotal,
  notificationsPending,
  notificationsSentTotal,
} from './metrics';
import { claimBatch, countAwaitingDelivery, deadLetterExpiredFinalAttempts, markFailed, markSent } from './outbox';

export interface MailTransport {
  sendMail(message: Record<string, any>): Promise<any>;
}

export interface ProcessResult {
  claimed: number;
  sent: number;
  retrying: number;
  deadLettered: number;
  lostLease: number;
}

export interface NotificationWorkerOptions {
  workerId?: string;
  /** Override the transport (tests, live proofs); defaults to SMTP / jsonTransport from env. */
  transport?: () => { transporter: MailTransport; transportMode: TransportMode | string };
  config?: Partial<NotificationWorkerConfig>;
}

export class NotificationWorker {
  readonly id: string;
  private readonly options: NotificationWorkerOptions;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private current: Promise<ProcessResult> | null = null;
  lastPollAt: Date | null = null;
  lastError: string | null = null;

  constructor(options: NotificationWorkerOptions = {}) {
    this.options = options;
    this.id = options.workerId || `${os.hostname()}:${process.pid}:${crypto.randomBytes(3).toString('hex')}`;
  }

  get config(): NotificationWorkerConfig {
    return { ...workerConfig(), ...(this.options.config || {}) };
  }

  /** One poll: dead-letter expired final attempts, claim a batch, send each row. */
  async processOnce(): Promise<ProcessResult> {
    const cfg = this.config;
    const result: ProcessResult = { claimed: 0, sent: 0, retrying: 0, deadLettered: 0, lostLease: 0 };

    const expired = await deadLetterExpiredFinalAttempts(cfg.visibilityTimeoutMs);
    if (expired > 0) {
      result.deadLettered += expired;
      notificationsDeadLetterTotal.inc(expired);
      logger.warn(`Notification outbox: ${expired} row(s) dead-lettered after a lease expired on the final attempt`);
    }

    const rows = await claimBatch(this.id, cfg.batchSize, cfg.visibilityTimeoutMs);
    result.claimed = rows.length;
    if (rows.length > 0) {
      const { transporter, transportMode } = this.options.transport ? this.options.transport() : createMailTransporter();
      for (const row of rows) {
        await this.deliver(row, transporter, String(transportMode), result);
      }
    }

    this.lastPollAt = new Date();
    this.lastError = null;
    try {
      notificationsPending.set(await countAwaitingDelivery());
    } catch {
      // Gauge refresh is best effort.
    }
    return result;
  }

  private async deliver(row: NotificationQueue, transporter: MailTransport, transportMode: string, result: ProcessResult): Promise<void> {
    try {
      const to = row.channel?.email;
      if (!to) throw new Error('Notification has no email address');
      const attachments = [];
      for (const ref of row.attachments || []) {
        const content = await getStorageFor(ref.storageDriver).getBuffer(ref.storageKey);
        attachments.push({ filename: ref.filename, content, contentType: ref.contentType });
      }
      const info: any = await transporter.sendMail({
        from: mailFrom(),
        to,
        subject: row.subject,
        text: row.message,
        ...(row.htmlMessage ? { html: row.htmlMessage } : {}),
        attachments,
        // Stable per row, so a resend after an unknown outcome can be recognised downstream.
        messageId: `<stratcap-notification-${row.id}@${(mailFrom().split('@')[1] || 'stratcap.local').replace(/[^A-Za-z0-9.-]/g, '')}>`,
        headers: { 'X-StratCap-Notification-Id': String(row.id) },
      });
      const ok = await markSent(row.id, this.id, {
        transportMode,
        messageId: info?.messageId || null,
        attachmentFilenames: attachments.map((a) => a.filename),
        sentBy: this.id,
        attempt: row.retryCount,
      });
      if (ok) {
        result.sent += 1;
        notificationsSentTotal.inc();
      } else {
        result.lostLease += 1;
        logger.warn(`Notification ${row.id}: sent, but the lease had already expired and the row was reclaimed`);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      notificationsFailedTotal.inc();
      const outcome = await markFailed(row, this.id, reason);
      if (outcome.state === 'dead_letter') {
        result.deadLettered += 1;
        notificationsDeadLetterTotal.inc();
        logger.error(`Notification ${row.id} dead-lettered after ${row.retryCount} attempt(s): ${reason}`);
      } else if (outcome.state === 'retrying') {
        result.retrying += 1;
        logger.warn(`Notification ${row.id} attempt ${row.retryCount} failed (${reason}); retry in ${Math.round((outcome.delayMs || 0) / 1000)}s`);
      } else {
        result.lostLease += 1;
      }
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    logger.info(`Notification worker ${this.id} started (interval ${this.config.intervalMs}ms, batch ${this.config.batchSize})`);
    this.schedule(0);
  }

  private schedule(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.current = this.processOnce();
      this.current
        .then((r) => this.schedule(r.claimed >= this.config.batchSize ? 0 : this.config.intervalMs))
        .catch((err) => {
          this.lastError = err instanceof Error ? err.message : String(err);
          logger.error(`Notification worker poll failed: ${this.lastError}`);
          this.schedule(this.config.intervalMs);
        })
        .finally(() => {
          this.current = null;
        });
    }, delayMs);
    this.timer.unref?.();
  }

  /** Stop polling and wait for an in-flight batch to finish. */
  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.current) {
      await this.current.catch(() => undefined);
    }
    logger.info(`Notification worker ${this.id} stopped`);
  }

  isRunning(): boolean {
    return this.running;
  }
}

let singleton: NotificationWorker | null = null;

/**
 * Boot hook for src/index.ts: starts the worker when enabled and registers its health check and
 * shutdown hook. NOTIFICATION_WORKER_ENABLED defaults on outside NODE_ENV=test.
 */
export function startNotificationWorker(): NotificationWorker | null {
  const cfg = workerConfig();
  registerHealthCheck('notification_worker', async () => {
    if (!cfg.enabled) return { ok: true, detail: 'disabled on this instance' };
    if (!singleton?.isRunning()) return { ok: false, detail: 'not running' };
    const staleAfterMs = Math.max(60_000, cfg.intervalMs * 5);
    if (singleton.lastError) return { ok: false, detail: `last poll failed: ${singleton.lastError}` };
    if (!singleton.lastPollAt || Date.now() - singleton.lastPollAt.getTime() > staleAfterMs) {
      return { ok: false, detail: 'no successful poll recently' };
    }
    return { ok: true, detail: `last poll ${singleton.lastPollAt.toISOString()}` };
  }, { critical: false });

  if (!cfg.enabled) {
    logger.info('Notification worker disabled (NOTIFICATION_WORKER_ENABLED); queued notices wait for another instance');
    return null;
  }
  if (!singleton) {
    singleton = new NotificationWorker();
    registerShutdownHook(() => singleton?.stop(), 'notification-worker');
  }
  singleton.start();
  return singleton;
}
