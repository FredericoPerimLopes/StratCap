import { Request } from 'express';
import { Transaction, WhereOptions } from 'sequelize';
import SubscriptionApplication from '../../models/SubscriptionApplication';
import { AppError } from '../../middleware/errorHandler';

/** GP staff who run subscriptions (open, review, approve, countersign). */
export const GP_ACTION_ROLES = ['admin', 'manager'] as const;
/** GP staff who may read the pipeline. */
export const GP_READ_ROLES = ['admin', 'manager', 'analyst'] as const;

export interface Actor {
  id: number;
  role: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  investorEntityId: number | null;
  isGp: boolean;
  canAct: boolean;
}

export function actorFrom(req: Request): Actor {
  const user = (req as any).user;
  if (!user) throw new AppError('User not authenticated', 401);
  const role = String(user.role || '');
  const isGp = (GP_READ_ROLES as readonly string[]).includes(role);
  return {
    id: Number(user.id),
    role,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    investorEntityId: user.investorEntityId ? Number(user.investorEntityId) : null,
    isGp,
    canAct: (GP_ACTION_ROLES as readonly string[]).includes(role),
  };
}

/** Rows this actor may see: everything for GP staff, only its own investor's rows for an LP. */
export function scopeWhere(actor: Actor): WhereOptions {
  if (actor.isGp) return {};
  if (!actor.investorEntityId) {
    throw new AppError('User account is not linked to an investor entity', 403);
  }
  return { investorEntityId: actor.investorEntityId };
}

export function requireGpAction(actor: Actor): void {
  if (!actor.canAct) throw new AppError('Only GP administrators and managers may do this', 403);
}

/** LP users act on their own investor's application; GP staff are refused LP-only actions. */
export function requireLpOwner(actor: Actor, app: SubscriptionApplication): void {
  if (actor.isGp || !actor.investorEntityId || Number(app.investorEntityId) !== actor.investorEntityId) {
    throw new AppError('Only the investor may do this', 403);
  }
}

/**
 * Loads an application inside the actor's scope. Another investor's application is a 404 for an
 * LP, so its existence is not revealed.
 */
export async function loadScopedApplication(
  actor: Actor,
  id: number,
  options: { transaction?: Transaction; lock?: boolean } = {},
): Promise<SubscriptionApplication> {
  if (!Number.isInteger(id) || id <= 0) throw new AppError('id must be a positive integer', 400);
  const app = await SubscriptionApplication.findOne({
    where: { ...(scopeWhere(actor) as object), id },
    transaction: options.transaction,
    lock: options.lock && options.transaction ? options.transaction.LOCK.UPDATE : undefined,
  });
  if (!app) throw new AppError('Subscription application not found', 404);
  return app;
}
