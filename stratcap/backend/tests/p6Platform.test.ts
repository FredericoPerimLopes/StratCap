import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { registerHealthCheck, runHealthChecks, unregisterHealthCheck } from '../src/utils/health';
import { metricsMiddleware, metricsRegistry } from '../src/utils/metrics';
import { redact, resetAlertState, sendAlert, flushAlerts } from '../src/utils/alerting';
import { registerShutdownHook, runShutdownHooks } from '../src/utils/shutdown';
import { cache } from '../src/utils/cache';
import { FailoverRateLimitStore } from '../src/middleware/rateLimiter';
import { metricsAccessAllowed } from '../src/routes/platform';
import { generateToken, generateRefreshToken } from '../src/middleware/auth';
import { config } from '../src/config/config';
import RevokedToken from '../src/models/RevokedToken';
import User from '../src/models/User';
import {
  assertTokenUsable,
  clearRevocationCache,
  isTokenRevoked,
  revokeAllForUser,
  revokeToken,
} from '../src/services/TokenRevocationService';

type HookFn = (instance: unknown, options: unknown) => void;

describe('P6 platform hardening (no database, no Redis)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  describe('health checks', () => {
    afterEach(() => {
      ['critical-ok', 'critical-bad', 'optional-bad', 'slow', 'database', 'redis'].forEach(unregisterHealthCheck);
    });

    it('fails readiness only for critical checks and times out slow ones', async () => {
      // The platform router registers the real DB check on import; take it out of this run.
      unregisterHealthCheck('database');
      process.env.READINESS_CHECK_TIMEOUT_MS = '50';
      registerHealthCheck('critical-ok', async () => ({ ok: true }));
      registerHealthCheck('optional-bad', async () => ({ ok: false, detail: 'degraded' }), { critical: false });
      let report = await runHealthChecks();
      expect(report.ok).toBe(true);
      expect(report.checks.find((c) => c.name === 'optional-bad')).toMatchObject({ ok: false, critical: false });

      registerHealthCheck('slow', () => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 500)));
      registerHealthCheck('critical-bad', async () => {
        throw new Error('connection refused');
      });
      report = await runHealthChecks();
      expect(report.ok).toBe(false);
      expect(report.checks.find((c) => c.name === 'slow')).toMatchObject({ ok: false, detail: 'timed out after 50ms' });
      expect(report.checks.find((c) => c.name === 'critical-bad')).toMatchObject({ ok: false, detail: 'connection refused' });
      report.checks.forEach((c) => expect(typeof c.durationMs).toBe('number'));
    });
  });

  describe('metrics', () => {
    it('labels requests by route pattern, collapsing unknown paths', async () => {
      const app = express();
      app.use(metricsMiddleware);
      const router = express.Router();
      router.get('/:id', (_req, res) => {
        res.json({ ok: true });
      });
      router.get('/:id/boom', (_req, _res, next) => next(new Error('boom')));
      app.use('/api/widgets', router);
      app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        res.status(500).json({ error: err.message });
      });

      await request(app).get('/api/widgets/123').expect(200);
      await request(app).get('/api/widgets/456').expect(200);
      await request(app).get('/api/widgets/7/boom').expect(500);
      await request(app).get('/no/such/path/999').expect(404);

      const text = await metricsRegistry.metrics();
      expect(text).toMatch(/http_requests_total\{[^}]*route="\/api\/widgets\/:id"[^}]*status="200"[^}]*\} 2/);
      expect(text).toMatch(/route="\/api\/widgets\/:id\/boom"[^}]*status="500"/);
      expect(text).toMatch(/route="unmatched"[^}]*status="404"/);
      expect(text).not.toContain('/api/widgets/123');
      expect(text).toContain('http_request_duration_seconds_bucket');
      expect(text).toContain('db_pool_connections_size');
    });

    it('guards /metrics with METRICS_TOKEN, or private callers in production', () => {
      const req = (headers: Record<string, string>, remoteAddress: string) =>
        ({ headers, socket: { remoteAddress } }) as unknown as express.Request;

      process.env.METRICS_TOKEN = 'scrape-secret';
      expect(metricsAccessAllowed(req({ authorization: 'Bearer scrape-secret' }, '8.8.8.8'))).toBe(true);
      expect(metricsAccessAllowed(req({ authorization: 'Bearer wrong' }, '127.0.0.1'))).toBe(false);

      delete process.env.METRICS_TOKEN;
      process.env.NODE_ENV = 'production';
      expect(metricsAccessAllowed(req({}, '10.1.2.3'))).toBe(true);
      expect(metricsAccessAllowed(req({}, '::ffff:172.18.0.4'))).toBe(true);
      expect(metricsAccessAllowed(req({}, '8.8.8.8'))).toBe(false);
      expect(metricsAccessAllowed(req({ 'x-forwarded-for': '10.0.0.1' }, '127.0.0.1'))).toBe(false);
    });
  });

  describe('alerting', () => {
    it('redacts secrets and throttles an error storm to a handful of webhook calls', async () => {
      process.env.ALERT_WEBHOOK_URL = 'https://hooks.example.test/alert';
      process.env.ALERT_MAX_PER_MINUTE = '3';
      resetAlertState();
      const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
      (global as any).fetch = fetchMock;

      for (let i = 0; i < 50; i += 1) {
        sendAlert({ kind: 'http_5xx', status: 500, route: '/api/funds/:id', message: `fund ${i} failed` });
      }
      for (let i = 0; i < 20; i += 1) {
        sendAlert({ kind: 'http_5xx', status: 500, route: `/api/r${i}`, message: 'distinct' });
      }
      await flushAlerts();

      expect(fetchMock).toHaveBeenCalledTimes(3);
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body).toMatchObject({ kind: 'http_5xx', route: '/api/funds/:id', status: 500 });
      expect(redact('auth Bearer abc.def password=hunter2 postgres://u:pw@db/x')).toBe(
        'auth Bearer [redacted] password=[redacted] postgres://u:[redacted]@db/x'
      );
    });

    it('does nothing without ALERT_WEBHOOK_URL', () => {
      delete process.env.ALERT_WEBHOOK_URL;
      const fetchMock = jest.fn();
      (global as any).fetch = fetchMock;
      sendAlert({ kind: 'uncaught_exception', message: 'x' });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it('runs shutdown hooks last-in-first-out and survives a failing hook', async () => {
    const order: string[] = [];
    registerShutdownHook(() => {
      order.push('db');
    }, 'db');
    registerShutdownHook(() => {
      throw new Error('worker stuck');
    }, 'broken');
    registerShutdownHook(async () => {
      order.push('worker');
    }, 'worker');
    await runShutdownHooks();
    expect(order).toEqual(['worker', 'db']);
  });

  it('cache and rate-limit store degrade to no-op / memory without Redis', async () => {
    delete process.env.REDIS_URL;
    await cache.set('k', { a: 1 });
    expect(await cache.get('k')).toBeNull();

    const store = new FailoverRateLimitStore('stratcap:rl:test:');
    store.init({ windowMs: 60000 } as any);
    expect((await store.increment('ip')).totalHits).toBe(1);
    expect((await store.increment('ip')).totalHits).toBe(2);
    await store.resetKey('ip');
    expect((await store.increment('ip')).totalHits).toBe(1);
    store.shutdown();
  });

  describe('token revocation (DB fallback)', () => {
    const user = { id: 42, email: 'a@b.c', role: 'admin', tokensInvalidBefore: null } as unknown as User;

    beforeEach(() => clearRevocationCache());

    it('mints access and refresh tokens with a jti and millisecond issue time', () => {
      const access = jwt.verify(generateToken(user), config.jwt.secret) as any;
      const refresh = jwt.verify(generateRefreshToken(user), config.jwt.refreshSecret) as any;
      expect(access.jti).toMatch(/^[0-9a-f-]{36}$/);
      expect(refresh.jti).toMatch(/^[0-9a-f-]{36}$/);
      expect(access.jti).not.toBe(refresh.jti);
      expect(refresh.type).toBe('refresh');
      expect(Math.abs(access.iatMs - Date.now())).toBeLessThan(5000);
    });

    it('records a revoked jti in the table and rejects it afterwards', async () => {
      const bulkCreate = jest.spyOn(RevokedToken, 'bulkCreate').mockResolvedValue([] as any);
      jest.spyOn(RevokedToken, 'destroy').mockResolvedValue(0);
      const findByPk = jest.spyOn(RevokedToken, 'findByPk').mockResolvedValue(null);
      const claims = jwt.verify(generateToken(user), config.jwt.secret) as any;

      await expect(assertTokenUsable(claims, user)).resolves.toBeUndefined();
      clearRevocationCache();

      await revokeToken(claims, 'access');
      findByPk.mockClear();
      expect(bulkCreate).toHaveBeenCalledWith(
        [expect.objectContaining({ jti: claims.jti, userId: 42, tokenType: 'access' })],
        { ignoreDuplicates: true }
      );
      await expect(assertTokenUsable(claims, user)).rejects.toMatchObject({ statusCode: 401 });
      // The revoking process knows without asking the database.
      expect(findByPk).not.toHaveBeenCalled();
    });

    it('looks the jti up in the table once, then serves it from the in-process cache', async () => {
      const findByPk = jest
        .spyOn(RevokedToken, 'findByPk')
        .mockResolvedValue({ jti: 'j1', expiresAt: new Date(Date.now() + 60000) } as any);
      expect(await isTokenRevoked('j1')).toBe(true);
      expect(await isTokenRevoked('j1')).toBe(true);
      expect(findByPk).toHaveBeenCalledTimes(1);

      findByPk.mockResolvedValue(null);
      expect(await isTokenRevoked('j2')).toBe(false);
    });

    it('applies tokensInvalidBefore to new and legacy (jti-less) tokens', async () => {
      jest.spyOn(RevokedToken, 'findByPk').mockResolvedValue(null);
      const cutoff = new Date();
      const revokedUser = { ...user, tokensInvalidBefore: cutoff } as unknown as User;

      const legacyOld = { id: 42, iat: Math.floor(cutoff.getTime() / 1000) - 60 };
      const legacyNew = { id: 42, iat: Math.floor(cutoff.getTime() / 1000) + 60 };
      await expect(assertTokenUsable(legacyOld, revokedUser)).rejects.toMatchObject({ statusCode: 401 });
      await expect(assertTokenUsable(legacyNew, revokedUser)).resolves.toBeUndefined();
      await expect(assertTokenUsable({ id: 42, iat: 1 }, user)).resolves.toBeUndefined();

      // Same-second tokens are ordered by iatMs.
      const before = { id: 42, jti: 'a', iat: Math.floor(cutoff.getTime() / 1000), iatMs: cutoff.getTime() - 1 };
      const after = { id: 42, jti: 'b', iat: Math.floor(cutoff.getTime() / 1000), iatMs: cutoff.getTime() + 1 };
      await expect(assertTokenUsable(before, revokedUser)).rejects.toMatchObject({ statusCode: 401 });
      await expect(assertTokenUsable(after, revokedUser)).resolves.toBeUndefined();
    });

    it('revokeAllForUser stamps tokensInvalidBefore and reports unknown users', async () => {
      const update = jest.spyOn(User, 'update').mockResolvedValueOnce([1] as any).mockResolvedValueOnce([0] as any);
      expect(await revokeAllForUser(42)).toBe(true);
      expect(await revokeAllForUser(999)).toBe(false);
      expect(update.mock.calls[0][0]).toMatchObject({ tokensInvalidBefore: expect.any(Date) });
    });

    it('stamps tokensInvalidBefore when a password changes or the user is deactivated', async () => {
      const hooks = (User as any).options.hooks.beforeUpdate as Array<HookFn | { fn?: HookFn }>;
      const hook = hooks
        .map((h: any) => (typeof h === 'function' ? h : h.fn))
        .find((fn: HookFn) => fn && fn.length === 2 && /tokensInvalidBefore/.test(fn.toString()));
      expect(hook).toBeDefined();

      const make = (changedFields: string[], isActive = true) => ({
        isActive,
        tokensInvalidBefore: null as Date | null,
        changed: (field: string) => changedFields.includes(field),
      });
      const pw = make(['password']);
      const options = { fields: ['password'] };
      hook!(pw, options);
      expect(pw.tokensInvalidBefore).toBeInstanceOf(Date);
      expect(options.fields).toContain('tokensInvalidBefore');

      const off = make(['isActive'], false);
      hook!(off, {});
      expect(off.tokensInvalidBefore).toBeInstanceOf(Date);

      const rename = make(['firstName']);
      hook!(rename, {});
      expect(rename.tokensInvalidBefore).toBeNull();
    });
  });
});
