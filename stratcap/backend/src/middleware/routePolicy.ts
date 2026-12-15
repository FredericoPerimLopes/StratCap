import { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Every route declares who may call it. The declaration rides on the middleware itself (a tag), so
 * the access table is read from the running app rather than kept in a second place.
 *
 *   protect               -> 'session'  the caller is signed in
 *   authorize(...roles)   -> 'roles'    the caller holds one of these roles
 *   callerScoped(reason)  -> 'caller'   any signed-in caller; the handler confines itself to the caller's own records
 *   publicRoute(reason)   -> 'public'   no session at all
 *
 * `assertRoutePolicies(app)` runs when the app is built and refuses to start when a route has no
 * declaration, so an unguarded route cannot be registered by accident.
 */
export type Role = 'admin' | 'manager' | 'analyst' | 'viewer';

export type RoutePolicy =
  | { kind: 'session' }
  | { kind: 'roles'; roles: readonly Role[] }
  | { kind: 'caller'; reason: string }
  | { kind: 'public'; reason: string };

const POLICY = Symbol('routePolicy');

type Tagged = { [POLICY]?: RoutePolicy };

/** Attach a policy to a middleware. Returns the same function. */
export const withPolicy = <T extends object>(handler: T, policy: RoutePolicy): T => {
  (handler as Tagged)[POLICY] = policy;
  return handler;
};

const policyOf = (handler: unknown): RoutePolicy | undefined =>
  typeof handler === 'function' ? (handler as Tagged)[POLICY] : undefined;

const passThrough = (): RequestHandler => (_req: Request, _res: Response, next: NextFunction) => next();

/** A route with no session: sign-in, invitation links, signed downloads, probes. Say why. */
export const publicRoute = (reason: string): RequestHandler =>
  withPolicy(passThrough(), { kind: 'public', reason });

/**
 * A write any signed-in caller may make because the handler only touches the caller's own account or
 * the records tied to it (sign-out, own preferences, an investor's own application). Say what
 * confines it.
 */
export const callerScoped = (reason: string): RequestHandler =>
  withPolicy(passThrough(), { kind: 'caller', reason });

export interface RouteAccess {
  method: string;
  path: string;
  /** 'public', 'signed-in', 'caller', or the role list. */
  access: string;
  /** Why the route is unacceptable as declared; empty when it is fine. */
  problems: string[];
}

interface Layer {
  name: string;
  regexp: RegExp & { fast_slash?: boolean };
  handle: { stack?: Layer[] } & ((...args: unknown[]) => unknown);
  route?: { path: string | string[]; stack: Array<{ method?: string; handle: unknown }> };
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** The literal path an `app.use(path, ...)` layer was mounted at. Throws on anything it cannot read back. */
const mountPath = (layer: Layer): string => {
  if (layer.regexp.fast_slash) return '';
  const match = /^\^((?:\\\/[\w.~-]+)+)\\\/\?\(\?=\\\/\|\$\)$/.exec(layer.regexp.source);
  if (!match) {
    throw new Error(`routePolicy: cannot read the mount path of ${layer.regexp}. Mount routers on literal paths.`);
  }
  return match[1].replace(/\\\//g, '/');
};

const within = (path: string, prefix: string): boolean =>
  prefix === '' || path === prefix || path.startsWith(`${prefix}/`);

const join = (prefix: string, path: string): string => `${prefix}${path === '/' ? '' : path}` || '/';

const judge = (method: string, policies: RoutePolicy[]): { access: string; problems: string[] } => {
  const session = policies.some((p) => p.kind === 'session');
  const open = policies.find((p) => p.kind === 'public');
  const caller = policies.find((p) => p.kind === 'caller');
  const roleSets = policies.flatMap((p) => (p.kind === 'roles' ? [p.roles] : []));
  const roles = roleSets.length
    ? roleSets.reduce<readonly Role[]>((kept, next) => kept.filter((r) => next.includes(r)), roleSets[0])
    : undefined;

  const problems: string[] = [];
  if (open && (session || roles || caller)) problems.push('declared public and guarded at the same time');
  if (!open && !session) problems.push('no session check: add protect, or publicRoute(reason)');
  if (roles && caller) problems.push('declared both authorize(...) and callerScoped(...)');
  if (roles && roles.length === 0) problems.push('its authorize(...) checks share no role, so nobody can call it');
  if (!open && session && WRITE_METHODS.has(method) && !roles && !caller) {
    problems.push('a write with no role: add authorize(...roles), or callerScoped(reason)');
  }

  let access = 'signed-in';
  if (open) access = 'public';
  else if (roles) access = [...roles].sort().join(', ');
  else if (caller) access = 'caller';
  return { access, problems };
};

/** Every route of the app with the access its middleware declares, in registration order. */
export const describeRoutes = (app: { _router?: { stack: Layer[] } }): RouteAccess[] => {
  const routes: RouteAccess[] = [];

  const walk = (stack: Layer[], prefix: string, inherited: Array<{ prefix: string; policy: RoutePolicy }>) => {
    const scoped = [...inherited];
    for (const layer of stack) {
      if (layer.route) {
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        const methods = [...new Set(layer.route.stack.map((h) => (h.method || 'all').toUpperCase()))];
        for (const path of paths) {
          const full = join(prefix, path);
          for (const method of methods) {
            const own = layer.route.stack
              .filter((h) => (h.method || 'all').toUpperCase() === method)
              .flatMap((h) => policyOf(h.handle) ?? []);
            const above = scoped.filter((s) => within(full, s.prefix)).map((s) => s.policy);
            routes.push({ method, path: full, ...judge(method, [...above, ...own]) });
          }
        }
        continue;
      }
      const at = join(prefix, mountPath(layer) || '/').replace(/\/$/, '');
      if (layer.name === 'router' && layer.handle.stack) {
        walk(layer.handle.stack, at, scoped);
        continue;
      }
      const policy = policyOf(layer.handle);
      if (policy) scoped.push({ prefix: at, policy });
    }
  };

  walk(app._router?.stack ?? [], '', []);
  return routes;
};

/** Refuse to build an app that has a route without an access declaration. */
export const assertRoutePolicies = (app: { _router?: { stack: Layer[] } }): void => {
  const bad = describeRoutes(app).filter((r) => r.problems.length);
  if (bad.length === 0) return;
  const lines = bad.map((r) => `  ${r.method} ${r.path}: ${r.problems.join('; ')}`);
  throw new Error(`${bad.length} route(s) have no valid access declaration:\n${lines.join('\n')}`);
};
