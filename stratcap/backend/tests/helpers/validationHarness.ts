import express, { Router } from 'express';
import { errorHandler } from '../../src/middleware/errorHandler';

// Builds an app from the routers that validate requests, with sign-in and every controller replaced
// so that a request which passes validation answers 200 { reached: true }. What a caller sees is
// then decided by the validation alone. CapitalActivityController checks its own validation result
// for two routes, so it stays real and its services are replaced.

export const ROUTERS: Array<[string, string]> = [
  ['/api', 'capitalActivity'],
  ['/api/closings', 'closing'],
  ['/api/investor-transfers', 'investorTransfer'],
  ['/api/fees', 'fees'],
  ['/api/documents', 'document'],
  ['/api/audit', 'audit'],
  ['/api/governance', 'governance'],
  ['/api/notifications', 'notifications'],
  ['/api/storage', 'storage'],
];

export const stubController = () => {
  const handler = (_req: express.Request, res: express.Response) => {
    res.status(200).json({ reached: true });
  };
  const passThrough = (_req: express.Request, _res: express.Response, next: express.NextFunction) => next();
  const instance: Record<string, unknown> = new Proxy(
    {},
    { get: (_t, key) => (key === 'getUploadMiddleware' ? () => passThrough : key === 'then' ? undefined : handler) }
  );
  function Controller() {
    return instance;
  }
  return new Proxy(Controller, {
    get: (_target, key) => (key === '__esModule' ? true : key === 'default' ? new Proxy(Controller, { get: (_t, k) => (k === 'prototype' ? {} : instance[k as string]) }) : instance[key as string]),
  });
};

export const buildApp = (routerFor: (name: string) => Router): express.Express => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request).user = { id: 1, role: 'admin' } as never;
    next();
  });
  for (const [prefix, name] of ROUTERS) app.use(prefix, routerFor(name));
  app.use(errorHandler);
  return app;
};
