import logger from '../../utils/logger';

export type StratCapRole = 'admin' | 'manager' | 'analyst' | 'viewer';
export const STRATCAP_ROLES: readonly StratCapRole[] = ['admin', 'manager', 'analyst', 'viewer'];

export interface SsoCommonSettings {
  jitProvisioning: boolean;
  defaultRole: Exclude<StratCapRole, 'admin'>;
  allowedEmailDomains: string[];
  allowAdminEmailLink: boolean;
  frontendUrl: string;
}

export interface OidcSettings {
  enabled: boolean;
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string;
  displayName: string;
  roleClaim: string;
  roleMap: Record<string, StratCapRole>;
  /** Treat the email claim as verified even without `email_verified` (directories such as Entra ID). */
  trustEmailClaim: boolean;
}

export interface SamlSettings {
  enabled: boolean;
  entryPoint: string;
  issuer: string;
  idpCert: string;
  idpIssuer?: string;
  callbackUrl: string;
  audience: string;
  displayName: string;
  emailAttribute: string;
  firstNameAttribute: string;
  lastNameAttribute: string;
  groupsAttribute: string;
  roleMap: Record<string, StratCapRole>;
  trustEmail: boolean;
  wantResponseSigned: boolean;
  nameIdFormat?: string;
  clockSkewMs: number;
}

const flag = (name: string, fallback = false): boolean => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
};

const str = (name: string, fallback = ''): string => (process.env[name] ?? fallback).trim();

const warned = new Set<string>();
const warnOnce = (key: string, message: string): void => {
  if (warned.has(key)) return;
  warned.add(key);
  logger.warn(message);
};

/** Parses a JSON `{ "<IdP group>": "<role>" }` map, dropping anything that is not a StratCap role. */
export const parseRoleMap = (raw: string | undefined, envName: string): Record<string, StratCapRole> => {
  if (!raw || !raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    warnOnce(`${envName}:json`, `${envName} is not valid JSON; SSO role mapping disabled`);
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    warnOnce(`${envName}:shape`, `${envName} must be a JSON object of group -> role; SSO role mapping disabled`);
    return {};
  }
  const map: Record<string, StratCapRole> = {};
  for (const [group, role] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof role === 'string' && (STRATCAP_ROLES as readonly string[]).includes(role)) {
      map[group] = role as StratCapRole;
    } else {
      warnOnce(`${envName}:${group}`, `${envName}: ignoring group "${group}" mapped to unknown role`);
    }
  }
  return map;
};

export const getCommonSettings = (): SsoCommonSettings => {
  const requestedDefault = str('SSO_DEFAULT_ROLE', 'viewer').toLowerCase();
  let defaultRole: SsoCommonSettings['defaultRole'] = 'viewer';
  if (['manager', 'analyst', 'viewer'].includes(requestedDefault)) {
    defaultRole = requestedDefault as SsoCommonSettings['defaultRole'];
  } else {
    warnOnce(
      `SSO_DEFAULT_ROLE:${requestedDefault}`,
      `SSO_DEFAULT_ROLE "${requestedDefault}" is not allowed (admin is only granted through an explicit role map); using viewer`
    );
  }
  return {
    jitProvisioning: flag('SSO_JIT_PROVISIONING'),
    defaultRole,
    allowedEmailDomains: str('SSO_ALLOWED_EMAIL_DOMAINS')
      .split(',')
      .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
      .filter(Boolean),
    allowAdminEmailLink: flag('SSO_ALLOW_ADMIN_EMAIL_LINK'),
    frontendUrl: str('FRONTEND_URL', 'http://localhost:3000').replace(/\/+$/, ''),
  };
};

export const getOidcSettings = (): OidcSettings => {
  const settings: OidcSettings = {
    enabled: flag('OIDC_ENABLED'),
    issuerUrl: str('OIDC_ISSUER_URL'),
    clientId: str('OIDC_CLIENT_ID'),
    clientSecret: str('OIDC_CLIENT_SECRET'),
    redirectUri: str('OIDC_REDIRECT_URI'),
    scopes: str('OIDC_SCOPES', 'openid email profile') || 'openid email profile',
    displayName: str('OIDC_DISPLAY_NAME', 'Single Sign-On') || 'Single Sign-On',
    roleClaim: str('OIDC_ROLE_CLAIM', 'groups') || 'groups',
    roleMap: parseRoleMap(process.env.OIDC_ROLE_MAP, 'OIDC_ROLE_MAP'),
    trustEmailClaim: flag('OIDC_TRUST_EMAIL_CLAIM'),
  };
  if (settings.enabled) {
    const missing = (['issuerUrl', 'clientId', 'redirectUri'] as const).filter((k) => !settings[k]);
    if (missing.length) {
      warnOnce('oidc:missing', `OIDC_ENABLED is set but ${missing.join(', ')} is missing; OIDC sign-in disabled`);
      settings.enabled = false;
    } else if (!settings.scopes.split(/\s+/).includes('openid')) {
      settings.scopes = `openid ${settings.scopes}`;
    }
  }
  return settings;
};

/** PEM bodies arrive in env vars with literal "\n" or without armour; normalise both. */
const normaliseCert = (raw: string): string => raw.replace(/\\n/g, '\n').trim();

export const getSamlSettings = (): SamlSettings => {
  const issuer = str('SAML_ISSUER');
  const settings: SamlSettings = {
    enabled: flag('SAML_ENABLED'),
    entryPoint: str('SAML_ENTRY_POINT'),
    issuer,
    idpCert: normaliseCert(str('SAML_IDP_CERT')),
    idpIssuer: str('SAML_IDP_ISSUER') || undefined,
    callbackUrl: str('SAML_CALLBACK_URL'),
    audience: str('SAML_AUDIENCE') || issuer,
    displayName: str('SAML_DISPLAY_NAME', 'SAML Single Sign-On') || 'SAML Single Sign-On',
    emailAttribute: str('SAML_EMAIL_ATTRIBUTE', 'email') || 'email',
    firstNameAttribute: str('SAML_FIRST_NAME_ATTRIBUTE', 'firstName') || 'firstName',
    lastNameAttribute: str('SAML_LAST_NAME_ATTRIBUTE', 'lastName') || 'lastName',
    groupsAttribute: str('SAML_GROUPS_ATTRIBUTE', 'groups') || 'groups',
    roleMap: parseRoleMap(process.env.SAML_ROLE_MAP, 'SAML_ROLE_MAP'),
    trustEmail: flag('SAML_TRUST_EMAIL'),
    wantResponseSigned: flag('SAML_WANT_RESPONSE_SIGNED'),
    nameIdFormat: str('SAML_NAMEID_FORMAT') || undefined,
    clockSkewMs: Math.max(0, Math.min(Number(str('SAML_CLOCK_SKEW_MS', '30000')) || 0, 300000)),
  };
  if (settings.enabled) {
    const missing = (['entryPoint', 'issuer', 'idpCert', 'callbackUrl'] as const).filter((k) => !settings[k]);
    if (missing.length) {
      warnOnce('saml:missing', `SAML_ENABLED is set but ${missing.join(', ')} is missing; SAML sign-in disabled`);
      settings.enabled = false;
    }
  }
  return settings;
};

export interface PublicSsoProvider {
  id: 'oidc' | 'saml';
  displayName: string;
  loginPath: string;
}

/** What the login page may know: enabled providers and their labels, nothing secret. */
export const getPublicSsoConfig = (): { enabled: boolean; providers: PublicSsoProvider[] } => {
  const providers: PublicSsoProvider[] = [];
  const oidc = getOidcSettings();
  if (oidc.enabled) {
    providers.push({ id: 'oidc', displayName: oidc.displayName, loginPath: '/auth/sso/oidc/login' });
  }
  const saml = getSamlSettings();
  if (saml.enabled) {
    providers.push({ id: 'saml', displayName: saml.displayName, loginPath: '/auth/sso/saml/login' });
  }
  return { enabled: providers.length > 0, providers };
};
