// Who may do what. Roles rank viewer < analyst < manager < admin.
//   viewer   reads only (readOnlyViewers in auth.ts)
//   analyst  creates drafts and runs calculations
//   manager  also approves, posts, completes, cancels and deletes
//   admin    also manages users and system settings
import { NextFunction, Response } from 'express';
import { AuthRequest } from './auth';
import { AppError } from './errorHandler';

export type Role = 'viewer' | 'analyst' | 'manager' | 'admin';
export const ROLES: Role[] = ['viewer', 'analyst', 'manager', 'admin'];

export const hasRole = (role: string | undefined, minimum: Role): boolean =>
  ROLES.indexOf(role as Role) >= ROLES.indexOf(minimum);

const refusal = (minimum: Role): AppError =>
  new AppError(
    minimum === 'admin' ? 'Only an administrator can do this' : `Only a ${minimum} or a more senior role can do this`,
    403
  );

type Handler = (req: AuthRequest, res: Response, next: NextFunction) => void;

export const requireRole = (minimum: Role): Handler => (req, _res, next) => {
  if (!req.user) {
    return next(new AppError('User not authenticated', 401));
  }
  next(hasRole(req.user.role, minimum) ? undefined : refusal(minimum));
};

interface Finder {
  findByPk(id: number): Promise<{ get(field: string): unknown } | null>;
}

/**
 * An edit route anyone may use, except that changing one of `fields` (a status, an approval mark)
 * needs `minimum`. Sending the stored value back unchanged is not a change.
 */
export const requireRoleToChange = (model: Finder, fields: string[], minimum: Role = 'manager', param = 'id'): Handler =>
  async (req, _res, next) => {
    try {
      const sent = fields.filter((field) => req.body?.[field] !== undefined);
      if (sent.length === 0 || hasRole(req.user?.role, minimum)) {
        return next();
      }
      const record = await model.findByPk(Number(req.params[param]));
      const same = (stored: unknown, wanted: unknown): boolean =>
        stored instanceof Date
          ? stored.getTime() === new Date(wanted as string).getTime()
          : String(stored ?? '') === String(wanted ?? '');
      const changed = record ? sent.filter((field) => !same(record.get(field), req.body[field])) : [];
      next(changed.length === 0 ? undefined : new AppError(
        `Only a ${minimum} or a more senior role can change ${changed.join(', ')}`, 403
      ));
    } catch (error) {
      next(error);
    }
  };

/** A route open to everyone who may write, except when the request asks for more (a draft saved and posted in one step). */
export const requireRoleWhen = (asksForMore: (req: AuthRequest) => boolean, minimum: Role = 'manager'): Handler =>
  (req, _res, next) => next(asksForMore(req) && !hasRole(req.user?.role, minimum) ? refusal(minimum) : undefined);

// Routers that state the role for every write themselves.
const OWN_ROLE_CHECKS = /^\/(credit-facilities|data-analysis|general-ledger|global-entities|scenarios|admin|configuration|audit-log)(\/|$)/;
const RESERVED_ACTION = /\/(approve|reject|post|complete|finalize|cancel|reverse|terminate|close|reopen|apply|bulk|mark-paid)\/?$/;

/**
 * The floor under the per-route checks: below manager, no request may delete, and none may end in
 * a reserved verb. A route added without its own requireRole is still covered.
 */
export const reservedForManagers: Handler = (req, _res, next) => {
  const reads = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (reads || !req.user || hasRole(req.user.role, 'manager') || OWN_ROLE_CHECKS.test(req.path)) {
    return next();
  }
  next(req.method === 'DELETE' || RESERVED_ACTION.test(req.path) ? refusal('manager') : undefined);
};
