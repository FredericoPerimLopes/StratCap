import rateLimit, {
  MemoryStore,
  Options as RateLimitOptions,
  Store,
  IncrementResponse,
  ClientRateLimitInfo,
} from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { Request, Response } from 'express';
import { getRedis, isRedisReady } from '../utils/redis';
import logger from '../utils/logger';

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  message: string;
  /** Distinct per limiter; becomes the Redis key prefix `stratcap:rl:<name>:`. */
  name?: string;
  standardHeaders?: boolean;
  legacyHeaders?: boolean;
  skipSuccessfulRequests?: boolean;
  skipFailedRequests?: boolean;
}

let storeErrorLogged = false;

/**
 * Counts hits in Redis when it is reachable, so every replica shares one budget, and in process
 * memory otherwise (no REDIS_URL, or Redis down). A Redis outage therefore degrades limits to
 * per-replica instead of failing requests.
 */
export class FailoverRateLimitStore implements Store {
  readonly localKeys = false;
  readonly prefix: string;
  private readonly memory = new MemoryStore();
  private redis?: RedisStore;

  constructor(prefix: string) {
    this.prefix = prefix;
  }

  init(options: RateLimitOptions): void {
    this.memory.init(options);
    const client = getRedis();
    if (!client) return;
    this.redis = new RedisStore({
      prefix: this.prefix,
      sendCommand: (...args: string[]) =>
        isRedisReady()
          ? (client.call(args[0], ...args.slice(1)) as Promise<any>)
          : Promise.reject(new Error('Redis not ready')),
    });
    // The store preloads its Lua scripts at construction; it reloads them on first use when that
    // failed, so the early rejection only needs a handler to avoid an unhandled rejection.
    this.redis.incrementScriptSha.catch(() => undefined);
    (this.redis as any).getScriptSha?.catch?.(() => undefined);
    this.redis.init(options);
  }

  private useRedis(): RedisStore | undefined {
    return this.redis && isRedisReady() ? this.redis : undefined;
  }

  private onRedisError(error: unknown): void {
    if (!storeErrorLogged) {
      storeErrorLogged = true;
      logger.warn(`Rate limiter falling back to memory store: ${(error as Error)?.message}`);
    }
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    const redis = this.useRedis();
    if (redis) {
      try {
        return await redis.get(key);
      } catch (error) {
        this.onRedisError(error);
      }
    }
    return this.memory.get(key);
  }

  async increment(key: string): Promise<IncrementResponse> {
    const redis = this.useRedis();
    if (redis) {
      try {
        const result = await redis.increment(key);
        storeErrorLogged = false;
        return result;
      } catch (error) {
        this.onRedisError(error);
      }
    }
    return this.memory.increment(key);
  }

  async decrement(key: string): Promise<void> {
    await this.memory.decrement(key);
    const redis = this.useRedis();
    if (redis) await redis.decrement(key).catch((error) => this.onRedisError(error));
  }

  async resetKey(key: string): Promise<void> {
    await this.memory.resetKey(key);
    const redis = this.useRedis();
    if (redis) await redis.resetKey(key).catch((error) => this.onRedisError(error));
  }

  shutdown(): void {
    this.memory.shutdown();
  }
}

const usedNames = new Map<string, number>();

/** Stable across replicas because limiters are created in the same order at module load. */
const limiterName = (options: RateLimiterOptions): string => {
  const base = options.name || `w${options.windowMs}-m${options.max}`;
  const seen = usedNames.get(base) ?? 0;
  usedNames.set(base, seen + 1);
  return seen === 0 ? base : `${base}-${seen}`;
};

export const createRateLimitStore = (name: string): FailoverRateLimitStore =>
  new FailoverRateLimitStore(`stratcap:rl:${name}:`);

const clientKey = (req: Request): string => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const userId = req.user?.id || 'anonymous';
  return `${ip}:${userId}`;
};

/**
 * Create a rate limiter with the specified options
 */
export function rateLimiter(options: RateLimiterOptions) {
  return rateLimit({
    windowMs: options.windowMs,
    max: options.max,
    store: createRateLimitStore(limiterName(options)),
    passOnStoreError: true,
    message: {
      success: false,
      message: options.message,
      retryAfter: Math.ceil(options.windowMs / 1000),
    },
    standardHeaders: options.standardHeaders ?? true,
    legacyHeaders: options.legacyHeaders ?? false,
    skipSuccessfulRequests: options.skipSuccessfulRequests ?? false,
    skipFailedRequests: options.skipFailedRequests ?? false,
    keyGenerator: clientKey,
    handler: (_req: Request, res: Response) => {
      res.status(429).json({
        success: false,
        message: options.message,
        retryAfter: Math.ceil(options.windowMs / 1000),
        limit: options.max,
        windowMs: options.windowMs,
      });
    },
  });
}

/**
 * Strict rate limiter for sensitive operations (login, password reset, etc.)
 */
export const strictRateLimiter = rateLimiter({
  name: 'strict',
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many attempts. Please try again in 15 minutes.',
});

/**
 * Moderate rate limiter for API endpoints
 */
export const moderateRateLimiter = rateLimiter({
  name: 'moderate',
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: 'Too many requests. Please try again later.',
});

/**
 * Lenient rate limiter for general API usage
 */
export const generalRateLimiter = rateLimiter({
  name: 'general',
  windowMs: 15 * 60 * 1000,
  max: 1000,
  message: 'Rate limit exceeded. Please try again later.',
});

/**
 * Special rate limiter for MFA attempts
 */
export const mfaRateLimiter = rateLimiter({
  name: 'mfa',
  windowMs: 5 * 60 * 1000,
  max: 10,
  message: 'Too many MFA attempts. Please try again in 5 minutes.',
});

/**
 * Rate limiter for password change attempts
 */
export const passwordChangeRateLimiter = rateLimiter({
  name: 'password-change',
  windowMs: 60 * 60 * 1000,
  max: 3,
  message: 'Too many password changes. Please try again in 1 hour.',
});

/**
 * Rate limiter for account creation
 */
export const registrationRateLimiter = rateLimiter({
  name: 'registration',
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: 'Too many registration attempts. Please try again later.',
});

/**
 * Advanced rate limiter that adjusts based on user behavior
 */
export function adaptiveRateLimiter(baseOptions: RateLimiterOptions) {
  return rateLimit({
    ...baseOptions,
    store: createRateLimitStore(`adaptive-${limiterName(baseOptions)}`),
    passOnStoreError: true,
    keyGenerator: clientKey,
    skip: (req: Request) => {
      const trustedIPs = process.env.TRUSTED_IPS?.split(',') || [];
      const clientIP = req.ip || req.socket?.remoteAddress || '';
      if (trustedIPs.includes(clientIP)) {
        return true;
      }
      if (process.env.NODE_ENV === 'development' && req.user?.role === 'admin') {
        return true;
      }
      return false;
    },
    max: (req: Request) => {
      const user = req.user;
      if (user) {
        if (user.role === 'admin') {
          return baseOptions.max * 5;
        }
        return baseOptions.max * 2;
      }
      return baseOptions.max;
    },
  });
}

/**
 * Rate limiter specifically for API endpoints based on endpoint sensitivity
 */
export function createEndpointRateLimiter(endpoint: string) {
  const sensitiveEndpoints = ['/login', '/register', '/password-reset', '/mfa', '/admin'];
  const moderateEndpoints = ['/funds', '/investments', '/transactions', '/reports'];

  if (sensitiveEndpoints.some((path) => endpoint.includes(path))) {
    return strictRateLimiter;
  } else if (moderateEndpoints.some((path) => endpoint.includes(path))) {
    return moderateRateLimiter;
  }
  return generalRateLimiter;
}

/**
 * Fixed-window limiter with a JSON 429 body and a warning log line per rejection.
 */
export function slidingWindowRateLimiter(
  options: RateLimiterOptions & {
    slidingWindow?: boolean;
    store?: Store;
  }
) {
  return rateLimit({
    ...options,
    store: options.store || createRateLimitStore(`window-${limiterName(options)}`),
    passOnStoreError: true,
    handler: (req: Request, res: Response) => {
      logger.warn(`Rate limit exceeded for ${req.ip} on ${req.path}`);
      res.status(429).json({
        error: 'Too many requests from this IP, please try again later.',
        retryAfter: Math.ceil(options.windowMs / 1000),
      });
    },
  });
}

export default rateLimiter;
