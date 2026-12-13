import crypto from 'crypto';
import { col, fn, UniqueConstraintError, where as sqlWhere } from 'sequelize';
import { User } from '../../models';
import { getCommonSettings, SsoCommonSettings, StratCapRole } from './ssoConfig';

/** A normalised, already cryptographically verified identity from an IdP. */
export interface SsoIdentity {
  provider: 'oidc' | 'saml';
  /** Stable IdP identifier stored on the user, e.g. `oidc:https://login.example.com`. */
  providerKey: string;
  subject: string;
  email?: string;
  emailVerified: boolean;
  firstName?: string;
  lastName?: string;
  groups: string[];
  roleMap: Record<string, StratCapRole>;
}

export type SsoErrorCategory = 'not_authorized' | 'failed' | 'expired';

/** `reason` is for logs and the audit trail only; the browser sees `category`. */
export class SsoLoginError extends Error {
  constructor(
    public readonly reason: string,
    public readonly category: SsoErrorCategory = 'not_authorized',
    public readonly userId?: number
  ) {
    super(reason);
    this.name = 'SsoLoginError';
  }
}

export type SsoLoginOutcome = 'returning' | 'linked' | 'provisioned';

const ROLE_RANK: Record<StratCapRole, number> = { viewer: 0, analyst: 1, manager: 2, admin: 3 };

/**
 * The most privileged role any of the user's groups maps to, or null when none map.
 * `admin` can only come out of here when the operator wrote it into the map.
 */
export const mapGroupsToRole = (groups: string[], roleMap: Record<string, StratCapRole>): StratCapRole | null => {
  let best: StratCapRole | null = null;
  for (const group of groups) {
    if (!Object.prototype.hasOwnProperty.call(roleMap, group)) continue;
    const role = roleMap[group];
    if (!best || ROLE_RANK[role] > ROLE_RANK[best]) best = role;
  }
  return best;
};

export const emailDomainAllowed = (email: string, allowedDomains: string[]): boolean => {
  const at = email.lastIndexOf('@');
  if (at < 1) return false;
  const domain = email.slice(at + 1).toLowerCase();
  return allowedDomains.includes(domain);
};

const findBySubject = (identity: SsoIdentity) =>
  User.findOne({ where: { ssoProvider: identity.providerKey, ssoSubject: identity.subject } });

const nameParts = (identity: SsoIdentity, email: string): { firstName: string; lastName: string } => {
  const firstName = (identity.firstName || '').trim().slice(0, 100) || email.split('@')[0].slice(0, 100);
  const lastName = (identity.lastName || '').trim().slice(0, 100);
  return { firstName, lastName };
};

/**
 * Account-linking and provisioning rules (roles are set once, at creation; later logins never
 * change a role or the LP investor link, so StratCap admins stay in charge of authorisation):
 *  1. A user already linked to this (provider, subject) signs in, if active.
 *  2. Otherwise an existing account with the same email is linked, only when the IdP vouches for
 *     the email, the account is active and not linked to another identity, and is not an admin
 *     (unless SSO_ALLOW_ADMIN_EMAIL_LINK).
 *  3. Otherwise a user is created only with SSO_JIT_PROVISIONING, a verified email in
 *     SSO_ALLOWED_EMAIL_DOMAINS, and the mapped or default role. JIT never creates LP users.
 */
export const resolveSsoUser = async (
  identity: SsoIdentity,
  settings: SsoCommonSettings = getCommonSettings()
): Promise<{ user: User; outcome: SsoLoginOutcome }> => {
  if (!identity.subject || !identity.providerKey) {
    throw new SsoLoginError('identity_missing_subject', 'failed');
  }

  const linked = await findBySubject(identity);
  if (linked) {
    if (!linked.isActive) throw new SsoLoginError('account_deactivated', 'not_authorized', linked.id);
    return { user: linked, outcome: 'returning' };
  }

  const email = (identity.email || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+$/.test(email)) {
    throw new SsoLoginError('email_missing');
  }

  const matches = await User.findAll({ where: sqlWhere(fn('lower', col('email')), email), limit: 2 });
  if (matches.length > 1) throw new SsoLoginError('email_ambiguous');

  const existing = matches[0];
  if (existing) {
    if (!identity.emailVerified) throw new SsoLoginError('email_not_verified', 'not_authorized', existing.id);
    if (existing.ssoSubject || existing.ssoProvider) {
      throw new SsoLoginError('account_linked_to_other_identity', 'not_authorized', existing.id);
    }
    if (!existing.isActive) throw new SsoLoginError('account_deactivated', 'not_authorized', existing.id);
    if (existing.role === 'admin' && !settings.allowAdminEmailLink) {
      throw new SsoLoginError('admin_email_link_forbidden', 'not_authorized', existing.id);
    }
    existing.ssoProvider = identity.providerKey;
    existing.ssoSubject = identity.subject;
    existing.ssoLinkedAt = new Date();
    try {
      await existing.save({ fields: ['ssoProvider', 'ssoSubject', 'ssoLinkedAt'] });
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        throw new SsoLoginError('identity_link_race', 'failed', existing.id);
      }
      throw error;
    }
    return { user: existing, outcome: 'linked' };
  }

  if (!settings.jitProvisioning) throw new SsoLoginError('not_provisioned');
  if (!identity.emailVerified) throw new SsoLoginError('email_not_verified');
  if (!emailDomainAllowed(email, settings.allowedEmailDomains)) {
    throw new SsoLoginError('email_domain_not_allowed');
  }

  const role = mapGroupsToRole(identity.groups, identity.roleMap) ?? settings.defaultRole;
  try {
    const user = await User.create({
      email,
      // Random secret nobody knows: bcrypt-hashed by the model hook, so password login cannot succeed.
      password: crypto.randomBytes(48).toString('base64url'),
      ...nameParts(identity, email),
      role,
      isActive: true,
      investorEntityId: null,
      ssoProvider: identity.providerKey,
      ssoSubject: identity.subject,
      ssoLinkedAt: new Date(),
    });
    return { user, outcome: 'provisioned' };
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      // A concurrent first login for the same identity won the insert.
      const winner = await findBySubject(identity);
      if (winner && winner.isActive) return { user: winner, outcome: 'returning' };
      throw new SsoLoginError('provisioning_conflict', 'failed');
    }
    throw error;
  }
};
