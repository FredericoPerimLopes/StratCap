import logger from '../../utils/logger';
import { registerHealthCheck } from '../../utils/health';
import { LocalStorageDriver } from './localDriver';
import { S3StorageDriver } from './s3Driver';
import { StorageDriver, StorageDriverName } from './types';

export * from './types';
export { LocalStorageDriver, LOCAL_DOWNLOAD_PATH, defaultLocalRoot } from './localDriver';
export { S3StorageDriver } from './s3Driver';
export { generateDocumentKey, generateAttachmentKey, assertValidKey } from './keys';
export { signDownloadToken, verifyDownloadToken, contentDisposition } from './signing';

const envBool = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
};

export function signedUrlTtlSeconds(): number {
  const n = Number(process.env.STORAGE_SIGNED_URL_TTL_SECONDS);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 7 * 24 * 3600) : 300;
}

let localDriver: LocalStorageDriver | null = null;
let s3Driver: S3StorageDriver | null = null;
let activeDriver: StorageDriver | null = null;
let injectedDriver: StorageDriver | null = null;

function getLocalDriver(): LocalStorageDriver {
  if (!localDriver) {
    localDriver = new LocalStorageDriver({
      publicBaseUrl: process.env.STORAGE_LOCAL_PUBLIC_URL || '',
      defaultExpirySeconds: signedUrlTtlSeconds(),
    });
  }
  return localDriver;
}

function buildS3Driver(): S3StorageDriver | null {
  const bucket = process.env.S3_BUCKET;
  if (!bucket) return null;
  return new S3StorageDriver({
    bucket,
    region: process.env.S3_REGION || 'us-east-1',
    endpoint: process.env.S3_ENDPOINT || undefined,
    publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || undefined,
    accessKeyId: process.env.S3_ACCESS_KEY_ID || undefined,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || undefined,
    forcePathStyle: envBool(process.env.S3_FORCE_PATH_STYLE, Boolean(process.env.S3_ENDPOINT)),
    defaultExpirySeconds: signedUrlTtlSeconds(),
    createBucket: envBool(process.env.S3_CREATE_BUCKET, false),
  });
}

/** The driver new objects are written to (STORAGE_DRIVER, default local). */
export function getStorage(): StorageDriver {
  if (activeDriver) return activeDriver;
  const wanted = (process.env.STORAGE_DRIVER || 'local').trim().toLowerCase();
  if (wanted === 's3') {
    s3Driver = s3Driver || buildS3Driver();
    if (s3Driver) {
      activeDriver = s3Driver;
      logger.info(`Object storage: s3 bucket "${s3Driver.bucket}"`);
      return activeDriver;
    }
    logger.error('STORAGE_DRIVER=s3 but S3_BUCKET is not set; falling back to local disk storage');
  } else if (wanted !== 'local') {
    logger.error(`Unknown STORAGE_DRIVER "${wanted}"; falling back to local disk storage`);
  }
  activeDriver = getLocalDriver();
  logger.info(`Object storage: local disk at ${getLocalDriver().root}`);
  return activeDriver;
}

/**
 * The driver an existing object lives in. Rows remember their driver, so objects written before a
 * STORAGE_DRIVER switch stay readable.
 */
export function getStorageFor(driver: StorageDriverName | string | null | undefined): StorageDriver {
  if (injectedDriver) return injectedDriver;
  if (driver === 'local') return getLocalDriver();
  if (driver === 's3') {
    s3Driver = s3Driver || buildS3Driver();
    if (!s3Driver) throw new Error('Object stored in S3 but S3_BUCKET is not configured');
    return s3Driver;
  }
  return getStorage();
}

/** For tests: drop cached drivers so changed env vars take effect, or inject a fake driver. */
export function resetStorageForTests(driver?: StorageDriver): void {
  localDriver = null;
  s3Driver = null;
  activeDriver = driver || null;
  injectedDriver = driver || null;
}

// Non-critical by default: an object-store blip should degrade uploads, not pull every replica out
// of the load balancer. STORAGE_HEALTH_CRITICAL=true makes /ready fail with it.
registerHealthCheck('storage', () => getStorage().healthCheck(), {
  critical: envBool(process.env.STORAGE_HEALTH_CRITICAL, false),
});
