import type { Request } from 'express';
import { AuditLog, User } from '../../models';
import { generateRefreshToken, generateToken } from '../../middleware/auth';
import logger from '../../utils/logger';
import { consumeLoginCode } from './oneTimeStore';

export interface SsoAuditEvent {
  provider: string;
  success: boolean;
  userId?: number;
  outcome?: string;
  reason?: string;
}

/**
 * Logs every SSO result; writes an AuditLog row when a user is known (the audit table requires
 * a user). Never throws: an audit outage must not turn into a login outage.
 */
export const recordSsoEvent = (req: Request, event: SsoAuditEvent): void => {
  const meta = { ...event, ip: req.ip, userAgent: req.get('user-agent') };
  if (event.success) logger.info('SSO login succeeded', meta);
  else logger.warn('SSO login refused', meta);

  if (!event.userId) return;
  AuditLog.createAuditEntry('user', event.userId, event.success ? 'login' : 'access_denied', event.userId, {
    ipAddress: req.ip || undefined,
    userAgent: req.get('user-agent') || undefined,
    metadata: {
      method: 'sso',
      provider: event.provider,
      ...(event.outcome ? { outcome: event.outcome } : {}),
      ...(event.reason ? { reason: event.reason } : {}),
    },
    description: event.success ? `SSO login via ${event.provider}` : `SSO login refused via ${event.provider}`,
  }).catch((error: unknown) =>
    logger.warn('SSO audit write failed', { error: error instanceof Error ? error.message : String(error) })
  );
};

export type SsoExchangeFailure = 'invalid_code' | 'account_deactivated';

/** Swaps a single-use code for the same session tokens password login issues. */
export const exchangeLoginCode = async (
  code: string
): Promise<{ user: User; token: string; refreshToken: string; provider: string } | { failure: SsoExchangeFailure; userId?: number }> => {
  const claim = await consumeLoginCode(code);
  if (!claim) return { failure: 'invalid_code' };
  const user = await User.findByPk(claim.userId);
  if (!user) return { failure: 'invalid_code' };
  // Re-checked here: the account may have been deactivated between callback and exchange.
  if (!user.isActive) return { failure: 'account_deactivated', userId: user.id };

  user.lastLogin = new Date();
  await user.save({ fields: ['lastLogin'] });
  return { user, token: generateToken(user), refreshToken: generateRefreshToken(user), provider: claim.provider };
};
