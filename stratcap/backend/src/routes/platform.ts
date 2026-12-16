import crypto from 'crypto';
import net from 'net';
import { Router, Request, Response } from 'express';
import { Gauge } from 'prom-client';
import sequelize from '../db/database';
import { publicRoute } from '../middleware/routePolicy';
import { registerHealthCheck, runHealthChecks } from '../utils/health';
import { metricsRegistry } from '../utils/metrics';
import { getRedis, isRedisConfigured } from '../utils/redis';
import { sendError, sendOk } from '../utils/respond';

/**
 * Operational endpoints, mounted at the root (not under /api, and not proxied by nginx):
 *   GET /health  liveness: the process answers; touches no dependency
 *   GET /ready   readiness: registered dependency checks, 503 when a critical one fails
 *   GET /metrics Prometheus exposition
 */
const router = Router();

registerHealthCheck('database', async () => {
  await sequelize.query('SELECT 1');
  return { ok: true };
});

if (isRedisConfigured()) {
  registerHealthCheck('redis', async () => {
    const redis = getRedis();
    if (!redis || redis.status !== 'ready') {
      return { ok: false, detail: `redis ${redis?.status ?? 'not configured'}` };
    }
    await redis.ping();
    return { ok: true };
  });
}

const poolStat = (stat: 'size' | 'available' | 'using' | 'waiting') => (): number => {
  const pool = (sequelize as any).connectionManager?.pool;
  const value = pool?.[stat];
  return typeof value === 'number' ? value : 0;
};

for (const [stat, help] of [
  ['size', 'Open connections in the Sequelize pool'],
  ['available', 'Idle connections in the Sequelize pool'],
  ['using', 'Connections checked out of the Sequelize pool'],
  ['waiting', 'Requests waiting for a Sequelize pool connection'],
] as const) {
  const read = poolStat(stat);
  new Gauge({
    name: `db_pool_connections_${stat}`,
    help,
    registers: [metricsRegistry],
    collect() {
      this.set(read());
    },
  });
}

router.get('/health', publicRoute('liveness probe'), (_req, res) => {
  sendOk(res, { timestamp: new Date().toISOString() }, { message: 'Server is running' });
});

router.get('/ready', publicRoute('readiness probe'), async (_req, res) => {
  const report = await runHealthChecks();
  const body = { status: report.ok ? 'ready' : 'not_ready', checks: report.checks, timestamp: new Date().toISOString() };
  if (report.ok) sendOk(res, body);
  else sendError(res, 503, 'Not ready', body);
});

const isPrivateAddress = (raw: string | undefined): boolean => {
  if (!raw) return false;
  const address = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (address === '::1') return true;
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const lower = address.toLowerCase();
  return lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
};

const tokensMatch = (presented: string, expected: string): boolean => {
  const a = crypto.createHash('sha256').update(presented).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
};

/**
 * With METRICS_TOKEN set a matching bearer token is required. Without it, production only serves
 * direct private-network callers: the socket address is used (X-Forwarded-For can be forged) and
 * anything that came through a proxy is refused.
 */
export const metricsAccessAllowed = (req: Request): boolean => {
  const expected = process.env.METRICS_TOKEN;
  if (expected) {
    const header = req.headers.authorization || '';
    return header.startsWith('Bearer ') && tokensMatch(header.slice(7), expected);
  }
  if (process.env.NODE_ENV !== 'production') return true;
  return !req.headers['x-forwarded-for'] && isPrivateAddress(req.socket.remoteAddress);
};

router.get('/metrics', publicRoute('no session; metricsAccessAllowed checks METRICS_TOKEN or a private address'), async (req: Request, res: Response) => {
  if (!metricsAccessAllowed(req)) {
    sendError(res, process.env.METRICS_TOKEN ? 401 : 403, 'Forbidden');
    return;
  }
  res.set('Content-Type', metricsRegistry.contentType);
  res.send(await metricsRegistry.metrics());
});

export default router;
