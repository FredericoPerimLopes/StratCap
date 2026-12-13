import { getRedis, isRedisReady } from './redis';
import logger from './logger';

/**
 * JSON cache on the shared Redis client (utils/redis.ts). Without REDIS_URL, or while Redis is
 * unreachable, every operation is a silent no-op: reads miss and writes are dropped.
 */

interface CacheConfig {
  keyPrefix: string;
  ttl: number;
}

let fallbackLogged = false;
const redisOrNull = () => {
  if (isRedisReady()) return getRedis();
  if (!fallbackLogged) {
    fallbackLogged = true;
    logger.warn('Cache disabled: Redis is not configured or not reachable; cache calls are no-ops');
  }
  return null;
};

class CacheManager {
  protected config: CacheConfig;

  constructor(config?: Partial<CacheConfig>) {
    this.config = {
      keyPrefix: process.env.REDIS_KEY_PREFIX || 'stratcap:',
      ttl: parseInt(process.env.CACHE_TTL_DEFAULT || '3600', 10),
      ...config,
    };
  }

  private k(key: string): string {
    return `${this.config.keyPrefix}${key}`;
  }

  /** Kept for API compatibility: the shared client connects on its own. */
  async connect(): Promise<void> {
    getRedis();
  }

  async disconnect(): Promise<void> {
    // The shared client is closed by closeRedis() during shutdown.
  }

  async set<T>(key: string, data: T, ttl?: number): Promise<void> {
    const redis = redisOrNull();
    if (!redis) return;
    try {
      await redis.set(this.k(key), JSON.stringify(data), 'EX', ttl || this.config.ttl);
    } catch (error: any) {
      logger.error(`Cache set error for key ${key}: ${error?.message}`);
    }
  }

  async get<T>(key: string): Promise<T | null> {
    const redis = redisOrNull();
    if (!redis) return null;
    try {
      const cached = await redis.get(this.k(key));
      return cached ? (JSON.parse(cached) as T) : null;
    } catch (error: any) {
      logger.error(`Cache get error for key ${key}: ${error?.message}`);
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    const redis = redisOrNull();
    if (!redis) return;
    try {
      await redis.del(this.k(key));
    } catch (error: any) {
      logger.error(`Cache delete error for key ${key}: ${error?.message}`);
    }
  }

  /** Deletes keys matching a glob pattern (SCAN, so it never blocks Redis like KEYS would). */
  async deletePattern(pattern: string): Promise<void> {
    const redis = redisOrNull();
    if (!redis) return;
    try {
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', this.k(pattern), 'COUNT', 500);
        cursor = next;
        if (keys.length > 0) await redis.del(...keys);
      } while (cursor !== '0');
    } catch (error: any) {
      logger.error(`Cache delete pattern error for ${pattern}: ${error?.message}`);
    }
  }

  async exists(key: string): Promise<boolean> {
    const redis = redisOrNull();
    if (!redis) return false;
    try {
      return (await redis.exists(this.k(key))) === 1;
    } catch {
      return false;
    }
  }

  async increment(key: string, amount = 1): Promise<number> {
    const redis = redisOrNull();
    if (!redis) return 0;
    try {
      return await redis.incrby(this.k(key), amount);
    } catch {
      return 0;
    }
  }

  async expire(key: string, seconds: number): Promise<void> {
    const redis = redisOrNull();
    if (!redis) return;
    try {
      await redis.expire(this.k(key), seconds);
    } catch {
      // no-op on failure, like every other cache write
    }
  }

  async mget<T>(keys: string[]): Promise<(T | null)[]> {
    const redis = redisOrNull();
    if (!redis || keys.length === 0) return keys.map(() => null);
    try {
      const results = await redis.mget(...keys.map((key) => this.k(key)));
      return results.map((result) => {
        if (!result) return null;
        try {
          return JSON.parse(result) as T;
        } catch {
          return null;
        }
      });
    } catch {
      return keys.map(() => null);
    }
  }

  async cached<T>(key: string, fn: () => Promise<T>, ttl?: number): Promise<T> {
    const hit = await this.get<T>(key);
    if (hit !== null) return hit;
    const result = await fn();
    await this.set(key, result, ttl);
    return result;
  }

  async getStats(): Promise<any> {
    const redis = redisOrNull();
    if (!redis) return null;
    try {
      return {
        connected: true,
        memory: await redis.info('memory'),
        keyspace: await redis.info('keyspace'),
        keyPrefix: this.config.keyPrefix,
      };
    } catch {
      return null;
    }
  }

  async healthCheck(): Promise<{ healthy: boolean; latency?: number; error?: string }> {
    const redis = redisOrNull();
    if (!redis) return { healthy: false, error: 'Not connected' };
    try {
      const start = Date.now();
      await redis.ping();
      return { healthy: true, latency: Date.now() - start };
    } catch (error) {
      return { healthy: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
}

export class APICache extends CacheManager {
  constructor() {
    super({
      keyPrefix: 'stratcap:api:',
      ttl: parseInt(process.env.CACHE_TTL_API || '1800', 10),
    });
  }

  generateKey(method: string, path: string, params?: any): string {
    const baseKey = `${method}:${path}`;
    if (params) {
      return `${baseKey}:${Buffer.from(JSON.stringify(params)).toString('base64')}`;
    }
    return baseKey;
  }
}

export class SessionCache extends CacheManager {
  constructor() {
    super({
      keyPrefix: 'stratcap:session:',
      ttl: parseInt(process.env.CACHE_TTL_SESSION || '7200', 10),
    });
  }

  async setUserSession(userId: string, sessionData: any): Promise<void> {
    await this.set(`user:${userId}`, sessionData);
  }

  async getUserSession(userId: string): Promise<any> {
    return this.get(`user:${userId}`);
  }

  async deleteUserSession(userId: string): Promise<void> {
    await this.delete(`user:${userId}`);
  }
}

export class PerformanceCache extends CacheManager {
  constructor() {
    super({
      keyPrefix: 'stratcap:perf:',
      ttl: parseInt(process.env.CACHE_TTL_PERFORMANCE || '3600', 10),
    });
  }

  async cacheFundPerformance(fundId: number, data: any): Promise<void> {
    await this.set(`fund:${fundId}`, data);
  }

  async getFundPerformance(fundId: number): Promise<any> {
    return this.get(`fund:${fundId}`);
  }

  async cacheInvestorPerformance(investorId: number, data: any): Promise<void> {
    await this.set(`investor:${investorId}`, data);
  }

  async getInvestorPerformance(investorId: number): Promise<any> {
    return this.get(`investor:${investorId}`);
  }
}

export const apiCache = new APICache();
export const sessionCache = new SessionCache();
export const performanceCache = new PerformanceCache();
export const cache = new CacheManager();

export const initializeCaches = async (): Promise<void> => {
  getRedis();
};

export const disconnectCaches = async (): Promise<void> => {
  // The shared Redis client is closed by closeRedis() in the shutdown sequence.
};

export default cache;
