/** Notification outbox / worker settings, read from the environment each time they are needed. */

const intEnv = (name: string, fallback: number, min: number, max: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
};

export interface NotificationWorkerConfig {
  enabled: boolean;
  intervalMs: number;
  batchSize: number;
  maxAttempts: number;
  visibilityTimeoutMs: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
}

export function workerConfig(): NotificationWorkerConfig {
  const rawEnabled = process.env.NOTIFICATION_WORKER_ENABLED;
  const enabled = rawEnabled === undefined || rawEnabled === ''
    ? process.env.NODE_ENV !== 'test'
    : ['1', 'true', 'yes', 'on'].includes(rawEnabled.trim().toLowerCase());
  return {
    enabled,
    intervalMs: intEnv('NOTIFICATION_WORKER_INTERVAL_MS', 5000, 100, 3_600_000),
    batchSize: intEnv('NOTIFICATION_WORKER_BATCH_SIZE', 20, 1, 500),
    // NotificationQueue.max_retries is validated to at most 10.
    maxAttempts: intEnv('NOTIFICATION_MAX_ATTEMPTS', 5, 1, 10),
    visibilityTimeoutMs: intEnv('NOTIFICATION_VISIBILITY_TIMEOUT_MS', 300_000, 1000, 86_400_000),
    backoffBaseMs: intEnv('NOTIFICATION_BACKOFF_BASE_MS', 30_000, 10, 86_400_000),
    backoffMaxMs: intEnv('NOTIFICATION_BACKOFF_MAX_MS', 3_600_000, 10, 7 * 86_400_000),
  };
}

/**
 * Delay before attempt N+1 after N failed attempts: exponential, capped, with "equal jitter"
 * (half fixed, half random) so many failed rows do not all retry in the same tick.
 */
export function backoffDelayMs(failedAttempts: number, cfg = workerConfig(), random = Math.random): number {
  const exp = Math.min(cfg.backoffMaxMs, cfg.backoffBaseMs * 2 ** Math.max(0, failedAttempts - 1));
  return Math.round(exp / 2 + random() * (exp / 2));
}
