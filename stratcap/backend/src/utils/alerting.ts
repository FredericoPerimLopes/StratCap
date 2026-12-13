import os from 'os';
import logger from './logger';

/**
 * Error alerts to ALERT_WEBHOOK_URL (Slack/Teams/generic JSON webhook). Fire-and-forget: never
 * blocks the caller, never throws. Identical alerts are sent at most once per
 * ALERT_DEDUP_WINDOW_MS (the next one reports how many were suppressed), and at most
 * ALERT_MAX_PER_MINUTE alerts leave the process per minute, so an error storm sends a handful.
 */

export interface AlertInput {
  kind: 'http_5xx' | 'unhandled_rejection' | 'uncaught_exception' | string;
  message: string;
  status?: number;
  method?: string;
  route?: string;
  errorName?: string;
}

const MAX_MESSAGE_LENGTH = 300;

const env = () => ({
  url: process.env.ALERT_WEBHOOK_URL || '',
  dedupMs: parseInt(process.env.ALERT_DEDUP_WINDOW_MS || '600000', 10),
  maxPerMinute: parseInt(process.env.ALERT_MAX_PER_MINUTE || '5', 10),
  timeoutMs: parseInt(process.env.ALERT_TIMEOUT_MS || '5000', 10),
});

const lastSent = new Map<string, { at: number; suppressed: number }>();
let windowStart = 0;
let sentInWindow = 0;
const inFlight = new Set<Promise<unknown>>();

/** Strips bearer tokens, JWTs, URL credentials and key=value secrets from free text. */
export const redact = (text: string): string =>
  text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[jwt]')
    .replace(/\/\/([^:/@\s]+):([^@\s]+)@/g, '//$1:[redacted]@')
    .replace(/((?:password|secret|token|api[_-]?key)\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1[redacted]')
    .slice(0, MAX_MESSAGE_LENGTH);

/** Ids and numbers vary between otherwise identical errors; ignore them for deduplication. */
const fingerprint = (alert: AlertInput): string =>
  [alert.kind, alert.route || '', alert.errorName || '', alert.message.replace(/\d+/g, '#').slice(0, 120)].join('|');

export const alertingEnabled = (): boolean => Boolean(env().url);

export const sendAlert = (alert: AlertInput): void => {
  const { url, dedupMs, maxPerMinute, timeoutMs } = env();
  if (!url) return;

  const now = Date.now();
  const key = fingerprint(alert);
  const previous = lastSent.get(key);
  if (previous && now - previous.at < dedupMs) {
    previous.suppressed += 1;
    return;
  }
  if (now - windowStart >= 60000) {
    windowStart = now;
    sentInWindow = 0;
  }
  if (sentInWindow >= maxPerMinute) {
    if (previous) previous.suppressed += 1;
    return;
  }
  sentInWindow += 1;
  if (lastSent.size > 1000) lastSent.clear();
  lastSent.set(key, { at: now, suppressed: 0 });

  const message = redact(alert.message || '');
  const where = alert.route ? ` ${alert.method || ''} ${alert.route}`.trimEnd() : '';
  const payload = {
    text: `[stratcap-api ${process.env.NODE_ENV || 'development'}] ${alert.kind}${where}: ${message}`,
    service: 'stratcap-api',
    environment: process.env.NODE_ENV || 'development',
    host: os.hostname(),
    kind: alert.kind,
    status: alert.status,
    method: alert.method,
    route: alert.route,
    errorName: alert.errorName,
    message,
    suppressedSinceLast: previous?.suppressed ?? 0,
    timestamp: new Date(now).toISOString(),
  };

  const request = fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
    .then((res) => {
      if (!res.ok) logger.warn(`Alert webhook answered ${res.status}`);
    })
    .catch((error) => {
      logger.warn(`Alert webhook failed: ${error?.message}`);
    })
    .finally(() => inFlight.delete(request));
  inFlight.add(request);
};

/** Waits (bounded) for alerts still being delivered, e.g. before the process exits. */
export const flushAlerts = async (maxWaitMs = 3000): Promise<void> => {
  if (inFlight.size === 0) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.allSettled(Array.from(inFlight)),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, maxWaitMs);
    }),
  ]);
  if (timer) clearTimeout(timer);
};

/** Test hook. */
export const resetAlertState = (): void => {
  lastSent.clear();
  windowStart = 0;
  sentInWindow = 0;
};
