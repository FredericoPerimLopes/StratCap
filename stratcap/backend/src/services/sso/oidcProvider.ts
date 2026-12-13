import type { IncomingMessage } from 'http';
import { BaseClient, custom, errors, generators, Issuer } from 'openid-client';
import logger from '../../utils/logger';
import { SsoIdentity, SsoLoginError } from './accountLinking';
import { getOidcSettings, OidcSettings } from './ssoConfig';

custom.setHttpOptionsDefaults({ timeout: 8000 });

/** Sealed into the browser cookie between /oidc/login and /oidc/callback. */
export interface OidcLoginState {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
}

let cached: { fingerprint: string; client: BaseClient } | null = null;

const fingerprint = (s: OidcSettings): string => [s.issuerUrl, s.clientId, s.clientSecret, s.redirectUri].join('|');

/** Discovery runs on first use and is retried on the next login if the IdP was unreachable. */
export const getOidcClient = async (settings: OidcSettings = getOidcSettings()): Promise<BaseClient> => {
  const fp = fingerprint(settings);
  if (cached && cached.fingerprint === fp) return cached.client;
  let issuer: Issuer<BaseClient>;
  try {
    issuer = await Issuer.discover(settings.issuerUrl);
  } catch (error) {
    logger.error('OIDC discovery failed', {
      issuer: settings.issuerUrl,
      error: error instanceof Error ? error.message : String(error),
    });
    throw new SsoLoginError('idp_discovery_failed', 'failed');
  }
  const client = new issuer.Client({
    client_id: settings.clientId,
    ...(settings.clientSecret ? { client_secret: settings.clientSecret } : {}),
    redirect_uris: [settings.redirectUri],
    response_types: ['code'],
    token_endpoint_auth_method: settings.clientSecret ? 'client_secret_basic' : 'none',
  });
  cached = { fingerprint: fp, client };
  return client;
};

export const resetOidcClientCache = (): void => {
  cached = null;
};

export const buildOidcLoginRequest = async (
  returnTo: string
): Promise<{ url: string; loginState: OidcLoginState }> => {
  const settings = getOidcSettings();
  const client = await getOidcClient(settings);
  const loginState: OidcLoginState = {
    state: generators.state(),
    nonce: generators.nonce(),
    codeVerifier: generators.codeVerifier(),
    returnTo,
  };
  const url = client.authorizationUrl({
    scope: settings.scopes,
    redirect_uri: settings.redirectUri,
    response_type: 'code',
    state: loginState.state,
    nonce: loginState.nonce,
    code_challenge: generators.codeChallenge(loginState.codeVerifier),
    code_challenge_method: 'S256',
  });
  return { url, loginState };
};

const toStringList = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  if (typeof value === 'string' && value) return value.split(/[,\s]+/).filter(Boolean);
  return [];
};

const isVerified = (value: unknown): boolean => value === true || value === 'true';

export const identityFromOidcClaims = (
  issuer: string,
  claims: Record<string, unknown>,
  settings: OidcSettings
): SsoIdentity => {
  const email = typeof claims.email === 'string' ? claims.email : undefined;
  const fullName = typeof claims.name === 'string' ? claims.name.trim() : '';
  const [nameFirst, ...nameRest] = fullName ? fullName.split(/\s+/) : [];
  return {
    provider: 'oidc',
    providerKey: `oidc:${issuer}`,
    subject: typeof claims.sub === 'string' ? claims.sub : '',
    email,
    emailVerified: !!email && (isVerified(claims.email_verified) || settings.trustEmailClaim),
    firstName: typeof claims.given_name === 'string' ? claims.given_name : nameFirst,
    lastName: typeof claims.family_name === 'string' ? claims.family_name : nameRest.join(' '),
    groups: toStringList(claims[settings.roleClaim]),
    roleMap: settings.roleMap,
  };
};

/**
 * Validates the callback (state, PKCE, ID token signature/issuer/audience/expiry, nonce) and
 * returns the verified identity. Errors carry a log reason; the browser only sees a category.
 */
export const completeOidcLogin = async (
  req: IncomingMessage,
  loginState: OidcLoginState
): Promise<SsoIdentity> => {
  const settings = getOidcSettings();
  const client = await getOidcClient(settings);
  const params = client.callbackParams(req);

  if (params.error) {
    throw new SsoLoginError(`idp_error:${String(params.error).slice(0, 64)}`, 'failed');
  }
  if (typeof params.state !== 'string' || params.state !== loginState.state) {
    throw new SsoLoginError('state_mismatch', 'failed');
  }

  let claims: Record<string, unknown>;
  try {
    const tokenSet = await client.callback(settings.redirectUri, params, {
      state: loginState.state,
      nonce: loginState.nonce,
      code_verifier: loginState.codeVerifier,
      response_type: 'code',
    });
    if (!tokenSet.id_token) throw new SsoLoginError('id_token_missing', 'failed');
    claims = { ...tokenSet.claims() };

    const needsUserinfo = !claims.email || claims[settings.roleClaim] === undefined;
    if (needsUserinfo && client.issuer.metadata.userinfo_endpoint && tokenSet.access_token) {
      try {
        // openid-client rejects a userinfo `sub` that differs from the ID token's.
        const userinfo = await client.userinfo(tokenSet);
        claims = { ...userinfo, ...claims };
      } catch (error) {
        logger.warn('OIDC userinfo lookup failed', { error: error instanceof Error ? error.message : String(error) });
      }
    }
  } catch (error) {
    if (error instanceof SsoLoginError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof errors.RPError && /nonce/i.test(message)) throw new SsoLoginError('nonce_mismatch', 'failed');
    if (error instanceof errors.RPError && /state/i.test(message)) throw new SsoLoginError('state_mismatch', 'failed');
    if (error instanceof errors.OPError) throw new SsoLoginError(`token_endpoint_error:${error.error}`, 'failed');
    throw new SsoLoginError(`id_token_invalid:${message.slice(0, 120)}`, 'failed');
  }

  return identityFromOidcClaims(client.issuer.metadata.issuer, claims, settings);
};
