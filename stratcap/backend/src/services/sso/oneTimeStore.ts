import crypto from 'crypto';
import { QueryTypes } from 'sequelize';
import type { CacheItem, CacheProvider } from '@node-saml/node-saml';
import sequelize from '../../db/database';
import logger from '../../utils/logger';
import type { SsoOneTimeTokenKind } from '../../models/SsoOneTimeToken';

/** How long the SPA has to swap the code from the redirect for its session. */
export const LOGIN_CODE_TTL_MS = 60 * 1000;
const PRUNE_INTERVAL_MS = 5 * 60 * 1000;

const hashKey = (kind: SsoOneTimeTokenKind, key: string): string =>
  crypto.createHash('sha256').update(`${kind}:${key}`).digest('hex');

let lastPrune = 0;
const pruneExpired = (): void => {
  const now = Date.now();
  if (now - lastPrune < PRUNE_INTERVAL_MS) return;
  lastPrune = now;
  sequelize
    .query(`DELETE FROM "SsoOneTimeTokens" WHERE expires_at < NOW() - INTERVAL '1 hour'`)
    .catch((error: unknown) =>
      logger.warn('SSO one-time token prune failed', { error: error instanceof Error ? error.message : String(error) })
    );
};

interface StoredRow {
  value: string | null;
  user_id: number | null;
  expires_at: Date | string;
}

/**
 * Inserts the key unless a live (unexpired) row already holds it; an expired row is replaced.
 * Returns false when the key is already taken, atomically across replicas.
 */
export const putIfAbsent = async (
  kind: SsoOneTimeTokenKind,
  key: string,
  expiresAt: Date,
  value: string | null = null,
  userId: number | null = null
): Promise<boolean> => {
  pruneExpired();
  const rows = await sequelize.query<{ key_hash: string }>(
    `INSERT INTO "SsoOneTimeTokens" (key_hash, kind, value, user_id, expires_at, created_at)
     VALUES (:keyHash, :kind, :value, :userId, :expiresAt, NOW())
     ON CONFLICT (key_hash) DO UPDATE
       SET value = EXCLUDED.value, user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at, created_at = NOW()
       WHERE "SsoOneTimeTokens".expires_at < NOW()
     RETURNING key_hash`,
    {
      replacements: { keyHash: hashKey(kind, key), kind, value, userId, expiresAt },
      type: QueryTypes.SELECT,
    }
  );
  return rows.length === 1;
};

/** Deletes the key and returns what it held, only if it had not expired. Single use by construction. */
export const consume = async (kind: SsoOneTimeTokenKind, key: string): Promise<StoredRow | null> => {
  const rows = await sequelize.query<StoredRow>(
    `DELETE FROM "SsoOneTimeTokens" WHERE key_hash = :keyHash AND kind = :kind
     RETURNING value, user_id, expires_at`,
    { replacements: { keyHash: hashKey(kind, key), kind }, type: QueryTypes.SELECT }
  );
  const row = rows[0];
  if (!row || new Date(row.expires_at).getTime() <= Date.now()) return null;
  return row;
};

const peek = async (kind: SsoOneTimeTokenKind, key: string): Promise<StoredRow | null> => {
  const rows = await sequelize.query<StoredRow>(
    `SELECT value, user_id, expires_at FROM "SsoOneTimeTokens"
     WHERE key_hash = :keyHash AND kind = :kind AND expires_at > NOW()`,
    { replacements: { keyHash: hashKey(kind, key), kind }, type: QueryTypes.SELECT }
  );
  return rows[0] ?? null;
};

export const issueLoginCode = async (userId: number, provider: string): Promise<string> => {
  const code = crypto.randomBytes(32).toString('base64url');
  const stored = await putIfAbsent('login_code', code, new Date(Date.now() + LOGIN_CODE_TTL_MS), provider, userId);
  if (!stored) throw new Error('SSO login code collision');
  return code;
};

export const consumeLoginCode = async (code: string): Promise<{ userId: number; provider: string } | null> => {
  const row = await consume('login_code', code);
  if (!row || !row.user_id) return null;
  return { userId: Number(row.user_id), provider: row.value || 'sso' };
};

/**
 * node-saml cache backed by the shared table: outstanding AuthnRequest IDs (consumed once, so a
 * response is accepted for one request only) and seen assertion IDs (replay rejection until the
 * assertion expires). `boundRequestId` ties validation to the request ID sealed in this browser's
 * cookie, so a response obtained by someone else cannot be planted in another browser.
 */
export class SamlDbCacheProvider implements CacheProvider {
  public lastSavedKey: string | null = null;

  constructor(
    private readonly requestTtlMs: number,
    private readonly boundRequestId?: string
  ) {}

  private bound(key: string | null): boolean {
    return this.boundRequestId === undefined || key === this.boundRequestId;
  }

  async saveAsync(key: string, value: string): Promise<CacheItem | null> {
    const ok = await putIfAbsent('saml_request', key, new Date(Date.now() + this.requestTtlMs), value);
    if (!ok) return null;
    this.lastSavedKey = key;
    return { value, createdAt: Date.now() };
  }

  async getAsync(key: string): Promise<string | null> {
    if (!this.bound(key)) return null;
    return (await peek('saml_request', key))?.value ?? null;
  }

  async removeAsync(key: string | null): Promise<string | null> {
    if (!key || !this.bound(key)) return null;
    return (await consume('saml_request', key))?.value ?? null;
  }

  async consumeAsync(key: string): Promise<string | null> {
    if (!this.bound(key)) return null;
    return (await consume('saml_request', key))?.value ?? null;
  }

  async saveIfAbsentAsync(key: string, value: string, expiresAtMs: number): Promise<boolean> {
    return putIfAbsent('saml_assertion', key, new Date(expiresAtMs), value);
  }
}
