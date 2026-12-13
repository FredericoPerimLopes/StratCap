import { Request, Response, NextFunction } from 'express';
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/** Shared Prometheus registry; other modules register their own metrics on it. */
export const metricsRegistry = new Registry();
metricsRegistry.setDefaultLabels({ service: 'stratcap-api' });
collectDefaultMetrics({ register: metricsRegistry });

export const httpRequestDuration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds, by method, route pattern and status',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [metricsRegistry],
});

export const httpRequestsTotal = new Counter({
  name: 'http_requests_total',
  help: 'HTTP requests, by method, route pattern and status',
  labelNames: ['method', 'route', 'status'] as const,
  registers: [metricsRegistry],
});

export const UNMATCHED_ROUTE = 'unmatched';
const PATTERN = Symbol('routePattern');

/**
 * The Express route pattern that handled the request (e.g. "/api/funds/:id"), or "unmatched".
 * Captured when Express assigns req.route, because req.baseUrl is already unwound by the time an
 * error handler or the 'finish' event runs.
 */
export const getRoutePattern = (req: Request): string => (req as any)[PATTERN] || UNMATCHED_ROUTE;

const capturePattern = (req: Request): void => {
  let current: any;
  Object.defineProperty(req, 'route', {
    configurable: true,
    enumerable: true,
    get: () => current,
    set: (route: any) => {
      current = route;
      if (route?.path !== undefined) {
        const path = Array.isArray(route.path) ? route.path.join('|') : String(route.path);
        (req as any)[PATTERN] = `${req.baseUrl || ''}${path === '/' && req.baseUrl ? '' : path}`;
      }
    },
  });
};

/** Records duration and count for every request once the response is sent. */
export const metricsMiddleware = (req: Request, res: Response, next: NextFunction): void => {
  const end = httpRequestDuration.startTimer();
  capturePattern(req);
  res.on('finish', () => {
    const labels = { method: req.method, route: getRoutePattern(req), status: String(res.statusCode) };
    end(labels);
    httpRequestsTotal.inc(labels);
  });
  next();
};
