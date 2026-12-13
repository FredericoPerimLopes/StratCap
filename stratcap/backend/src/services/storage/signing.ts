import crypto from 'crypto';
import logger from '../../utils/logger';

/**
 * HMAC-signed, expiring download tokens for the local driver. The token carries the key, expiry,
 * download file name and content type; the signature covers all of them, so none can be changed.
 */

export interface DownloadTokenPayload {
  k: string;
  e: number;
  f?: string;
  t?: string;
}

let cachedSecret: Buffer | null = null;

function signingSecret(): Buffer {
  if (cachedSecret) return cachedSecret;
  const explicit = process.env.STORAGE_SIGNING_SECRET;
  if (explicit && explicit.length >= 32) {
    cachedSecret = Buffer.from(explicit, 'utf8');
  } else if (process.env.JWT_SECRET) {
    // Derived, so the JWT secret itself is never usable as a download-token key.
    cachedSecret = crypto.createHmac('sha256', process.env.JWT_SECRET).update('stratcap-storage-download-v1').digest();
  } else {
    logger.warn('STORAGE_SIGNING_SECRET and JWT_SECRET are unset: local download links only work on this process');
    cachedSecret = crypto.randomBytes(32);
  }
  return cachedSecret;
}

/** For tests: forget the cached secret so a changed env var takes effect. */
export function resetSigningSecretForTests(): void {
  cachedSecret = null;
}

const b64url = (buf: Buffer): string => buf.toString('base64url');

export function signDownloadToken(payload: DownloadTokenPayload): string {
  const body = b64url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const sig = b64url(crypto.createHmac('sha256', signingSecret()).update(body).digest());
  return `${body}.${sig}`;
}

export type TokenVerification =
  | { ok: true; payload: DownloadTokenPayload }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' };

export function verifyDownloadToken(token: string, nowMs = Date.now()): TokenVerification {
  if (typeof token !== 'string' || token.length > 4096) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };
  const [body, sig] = parts;
  const expected = crypto.createHmac('sha256', signingSecret()).update(body).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, 'base64url');
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return { ok: false, reason: 'bad_signature' };
  }
  let payload: DownloadTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!payload || typeof payload.k !== 'string' || typeof payload.e !== 'number') {
    return { ok: false, reason: 'malformed' };
  }
  if (payload.e * 1000 < nowMs) return { ok: false, reason: 'expired' };
  return { ok: true, payload };
}

/** RFC 6266 / 5987 Content-Disposition with an ASCII fallback. */
export function contentDisposition(filename: string | undefined, disposition: 'attachment' | 'inline' = 'attachment'): string {
  if (!filename) return disposition;
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
