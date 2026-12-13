import { Transaction } from 'sequelize';
import SubscriptionApplication, { SubscriptionStatus } from '../../models/SubscriptionApplication';
import SubscriptionSignature from '../../models/SubscriptionSignature';
import logger from '../../utils/logger';
import { computeDataHash } from './sensitive';
import { LP_EDITABLE_STATUSES, recordTransition } from './stateMachine';

/** Moves the application to `to` (refusing illegal moves) and records who, when and why. */
export function transition(
  app: SubscriptionApplication,
  to: SubscriptionStatus,
  by: number | null,
  comment?: string | null,
): void {
  app.statusHistory = recordTransition(app.statusHistory, app.status, to, by, comment);
  app.status = to;
}

/**
 * Recomputes the data fingerprint after a change. When it moved, every still-valid signature is
 * invalidated and the prepared agreement discarded, so the investor has to sign the new version.
 * Returns the number of signatures invalidated.
 */
export async function afterDataChange(
  app: SubscriptionApplication,
  reason: string,
  transaction?: Transaction,
): Promise<number> {
  const next = computeDataHash(app);
  if (next === app.dataHash) return 0;
  app.dataHash = next;
  app.preparedDocument = null;
  if (!app.id) return 0;
  const [count] = await SubscriptionSignature.update(
    { status: 'invalidated', invalidatedAt: new Date(), invalidatedReason: reason },
    { where: { applicationId: app.id, status: 'valid' }, transaction },
  );
  if (count > 0) logger.info(`Subscription ${app.id}: ${count} signature(s) invalidated (${reason})`);
  return count;
}

/** Lazily expires an application whose deadline passed while it waited on the investor. */
export async function expireIfDue(app: SubscriptionApplication, transaction?: Transaction): Promise<boolean> {
  if (!app.expiresAt || new Date(app.expiresAt).getTime() > Date.now()) return false;
  if (!(LP_EDITABLE_STATUSES as readonly string[]).includes(app.status)) return false;
  transition(app, 'expired', null, 'Application deadline passed');
  await app.save({ transaction });
  return true;
}

/** JSONB columns must be reassigned (not mutated in place) for Sequelize to persist them. */
export function setDataSection(app: SubscriptionApplication, key: string, value: unknown): void {
  app.data = { ...(app.data || {}), [key]: value };
}
