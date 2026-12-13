import { Op } from 'sequelize';
import User from '../models/User';
import RevokedToken from '../models/RevokedToken';
import { AppError } from '../middleware/errorHandler';
import { getRedis, isRedisReady } from '../utils/redis';
import logger from '../utils/logger';

/** Claims this service reads from an access or refresh JWT. */
export interface RevocableClaims {
  id: number;
  jti?: string;
  iat?: number;
  /** Millisecond issue time; `iat` has one-second resolution, too coarse for logout-all. */
  iatMs?: number;
  exp?: number;
  type?: string;
}

const REDIS_PREFIX = 'stratcap:revoked:';
const MAX_CACHE_ENTRIES = 10000;

const negativeCacheMs = (): number =>
  parseInt(process.env.TOKEN_REVOCATION_CACHE_MS || '5000', 10);

/**
 * Per-process memo for the DB fallback: revoked jtis are remembered until the token expires,
 * "not revoked" answers only for TOKEN_REVOCATION_CACHE_MS, which bounds how long another
 * replica without Redis may still accept a token after logout.
 */
const localCache = new Map<string, { revoked: boolean; until: number }>();

const remember = (jti: string, revoked: boolean, until: number): void => {
  if (localCache.size >= MAX_CACHE_ENTRIES) localCache.clear();
  localCache.set(jti, { revoked, until });
};

export const issuedAtMs = (claims: RevocableClaims): number =>
  typeof claims.iatMs === 'number' ? claims.iatMs : (claims.iat ?? 0) * 1000;

/** Copies unexpired DB revocations into Redis, covering revocations made while Redis was down. */
export const syncRevocationsToRedis = async (): Promise<number> => {
  const redis = getRedis();
  if (!redis || !isRedisReady()) return 0;
  const rows = await RevokedToken.findAll({
    where: { expiresAt: { [Op.gt]: new Date() } },
    attributes: ['jti', 'expiresAt'],
  });
  if (rows.length === 0) return 0;
  const pipeline = redis.pipeline();
  for (const row of rows) {
    const ttl = Math.ceil((row.expiresAt.getTime() - Date.now()) / 1000);
    if (ttl > 0) pipeline.set(`${REDIS_PREFIX}${row.jti}`, '1', 'EX', ttl);
  }
  await pipeline.exec();
  return rows.length;
};

let redisSyncAttached = false;
const attachRedisSync = (): void => {
  if (redisSyncAttached) return;
  const redis = getRedis();
  if (!redis) return;
  redisSyncAttached = true;
  redis.on('ready', () => {
    syncRevocationsToRedis().catch((error) =>
      logger.warn(`Could not sync token revocations to Redis: ${error?.message}`)
    );
  });
};

export const purgeExpiredRevocations = async (): Promise<number> =>
  RevokedToken.destroy({ where: { expiresAt: { [Op.lt]: new Date() } } });

/**
 * Revokes one token until it would have expired anyway. Written to Redis (shared by all replicas)
 * when reachable and always to the RevokedTokens table, which serves lookups without Redis.
 */
export const revokeToken = async (
  claims: RevocableClaims,
  tokenType: 'access' | 'refresh' = 'access'
): Promise<void> => {
  if (!claims.jti || !claims.exp) return;
  const expiresAtMs = claims.exp * 1000;
  const ttlSeconds = Math.ceil((expiresAtMs - Date.now()) / 1000);
  if (ttlSeconds <= 0) return;

  remember(claims.jti, true, expiresAtMs);
  attachRedisSync();

  const redis = getRedis();
  if (redis && isRedisReady()) {
    try {
      await redis.set(`${REDIS_PREFIX}${claims.jti}`, '1', 'EX', ttlSeconds);
    } catch (error: any) {
      logger.warn(`Redis revocation write failed, DB record still written: ${error?.message}`);
    }
  }

  await RevokedToken.bulkCreate(
    [{ jti: claims.jti, userId: claims.id ?? null, tokenType, expiresAt: new Date(expiresAtMs) }],
    { ignoreDuplicates: true }
  );
  purgeExpiredRevocations().catch((error) =>
    logger.warn(`Purging expired revocations failed: ${error?.message}`)
  );
};

export const isTokenRevoked = async (jti: string): Promise<boolean> => {
  const now = Date.now();
  const cached = localCache.get(jti);
  if (cached && cached.until > now) return cached.revoked;

  attachRedisSync();
  const redis = getRedis();
  if (redis && isRedisReady()) {
    try {
      return (await redis.exists(`${REDIS_PREFIX}${jti}`)) === 1;
    } catch (error: any) {
      logger.warn(`Redis revocation lookup failed, using DB: ${error?.message}`);
    }
  }

  const row = await RevokedToken.findByPk(jti, { attributes: ['jti', 'expiresAt'] });
  const revoked = !!row && row.expiresAt.getTime() > now;
  remember(jti, revoked, revoked ? row!.expiresAt.getTime() : now + negativeCacheMs());
  return revoked;
};

/** Invalidates every token issued to the user before now. Returns false when the user is unknown. */
export const revokeAllForUser = async (userId: number): Promise<boolean> => {
  const [count] = await User.update({ tokensInvalidBefore: new Date() }, { where: { id: userId } });
  return count > 0;
};

/** Throws a 401 AppError when the token was revoked individually or by a revoke-all. */
export const assertTokenUsable = async (claims: RevocableClaims, user: User): Promise<void> => {
  const cutoff = user.tokensInvalidBefore ? new Date(user.tokensInvalidBefore).getTime() : 0;
  if (cutoff && issuedAtMs(claims) < cutoff) {
    throw new AppError('Session has been revoked, please sign in again', 401);
  }
  // Tokens minted before jti was introduced can only be revoked through tokensInvalidBefore.
  if (claims.jti && (await isTokenRevoked(claims.jti))) {
    throw new AppError('Session has been revoked, please sign in again', 401);
  }
};

/** Test hook: forget the in-process cache. */
export const clearRevocationCache = (): void => {
  localCache.clear();
};

// Password changes/resets and deactivation invalidate every outstanding token of that user, on
// whichever code path saves the instance.
User.addHook('beforeUpdate', 'p6TokenRevocation', (user: User, options: any) => {
  const deactivated = user.changed('isActive') && user.isActive === false;
  if (user.changed('password') || deactivated) {
    user.tokensInvalidBefore = new Date();
    if (Array.isArray(options?.fields) && !options.fields.includes('tokensInvalidBefore')) {
      options.fields.push('tokensInvalidBefore');
    }
  }
});

export default {
  revokeToken,
  isTokenRevoked,
  revokeAllForUser,
  assertTokenUsable,
  purgeExpiredRevocations,
  syncRevocationsToRedis,
  issuedAtMs,
};
