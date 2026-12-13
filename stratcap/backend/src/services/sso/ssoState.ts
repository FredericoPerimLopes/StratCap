import crypto from 'crypto';
import { config } from '../../config/config';

/** Transient login state lives in the browser, so any API replica can finish the flow it started. */
export const STATE_TTL_SECONDS = 10 * 60;
export const SSO_COOKIE_PATH = '/api/auth/sso';
export const OIDC_STATE_COOKIE = 'sc_sso_oidc';
export const SAML_STATE_COOKIE = 'sc_sso_saml';

export type StatePurpose = 'oidc' | 'saml';

const stateKey = (): Buffer => {
  const secret = process.env.SSO_STATE_SECRET || config.jwt.secret;
  return Buffer.from(crypto.hkdfSync('sha256', secret, 'stratcap-sso', 'sso-state-cookie-v1', 32));
};

/** AES-256-GCM: the cookie is both confidential (PKCE verifier, nonce) and tamper-evident. */
export const sealState = <T extends object>(purpose: StatePurpose, payload: T, ttlSeconds = STATE_TTL_SECONDS): string => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', stateKey(), iv);
  cipher.setAAD(Buffer.from(purpose));
  const body = JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds });
  const ciphertext = Buffer.concat([cipher.update(body, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
};

/** Returns null for anything missing, tampered with, sealed for another purpose or expired. */
export const unsealState = <T extends object>(purpose: StatePurpose, sealed: unknown): T | null => {
  if (typeof sealed !== 'string' || sealed.length < 40 || sealed.length > 4096) return null;
  try {
    const raw = Buffer.from(sealed, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', stateKey(), raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(raw.subarray(12, 28));
    const body = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(body) as T & { exp?: number };
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
};

/**
 * Only same-origin relative paths survive; everything else (absolute URLs, protocol-relative
 * `//host`, backslash tricks, control characters) falls back to the default.
 */
export const sanitizeReturnTo = (value: unknown, fallback = '/'): string => {
  if (typeof value !== 'string' || !value || value.length > 512) return fallback;
  if (!value.startsWith('/') || value.startsWith('//')) return fallback;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return fallback;
  try {
    const base = 'https://stratcap.invalid';
    const url = new URL(value, base);
    if (url.origin !== base) return fallback;
    const path = `${url.pathname}${url.search}${url.hash}`;
    if (path.startsWith('/auth/') || path === '/login') return fallback;
    return path;
  } catch {
    return fallback;
  }
};

export const clearStateCookieOptions = (crossSitePost = false) => {
  const production = process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    secure: production,
    // The SAML IdP answers with a cross-site form POST, which only carries a SameSite=None cookie
    // (allowed by browsers only with Secure, hence production only; dev IdPs on localhost are same-site).
    sameSite: (crossSitePost && production ? 'none' : 'lax') as 'none' | 'lax',
    path: SSO_COOKIE_PATH,
  };
};

export const stateCookieOptions = (crossSitePost = false) => ({
  ...clearStateCookieOptions(crossSitePost),
  maxAge: STATE_TTL_SECONDS * 1000,
});
