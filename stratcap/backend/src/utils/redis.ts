import Redis from 'ioredis';
import logger from './logger';

let client: Redis | null = null;
let initialized = false;

const MAX_RECONNECT_DELAY_MS = 5000;

/**
 * Shared ioredis client built from REDIS_URL, created on first use. Returns null when REDIS_URL
 * is unset so callers can fall back to in-process behaviour. The client reconnects forever with a
 * capped back-off; commands issued while it is down fail fast instead of piling up.
 */
export const getRedis = (): Redis | null => {
  if (initialized) return client;
  initialized = true;

  const url = process.env.REDIS_URL;
  if (!url) {
    logger.info('REDIS_URL not set: rate limits, token revocation and cache use in-process/DB fallbacks');
    return null;
  }

  let errorLogged = false;
  client = new Redis(url, {
    lazyConnect: false,
    connectTimeout: 5000,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: (times) => Math.min(times * 200, MAX_RECONNECT_DELAY_MS),
  });

  client.on('ready', () => {
    errorLogged = false;
    logger.info('Redis connected');
  });
  client.on('error', (err: Error) => {
    // One line per outage, not one per reconnect attempt.
    if (!errorLogged) {
      errorLogged = true;
      logger.error(`Redis error: ${err.message}`);
    }
  });
  client.on('end', () => logger.warn('Redis connection closed'));

  return client;
};

export const isRedisConfigured = (): boolean => Boolean(process.env.REDIS_URL);

export const isRedisReady = (): boolean => {
  const redis = getRedis();
  return !!redis && redis.status === 'ready';
};

export const closeRedis = async (): Promise<void> => {
  if (!client) return;
  const current = client;
  client = null;
  try {
    await current.quit();
  } catch {
    current.disconnect();
  }
};
