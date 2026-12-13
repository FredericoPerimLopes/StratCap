import crypto from 'crypto';
import fs, { promises as fsp } from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { assertValidKey } from './keys';
import { signDownloadToken } from './signing';
import {
  HealthResult,
  InvalidStorageKeyError,
  PutObjectOptions,
  SignedUrl,
  SignedUrlOptions,
  StorageDriver,
  StorageObjectNotFoundError,
  StoredObjectInfo,
} from './types';

export const LOCAL_DOWNLOAD_PATH = '/api/storage/download';

export function defaultLocalRoot(): string {
  return path.resolve(process.env.UPLOAD_DIR || path.join(os.tmpdir(), 'stratcap-uploads'));
}

export interface LocalDriverOptions {
  root?: string;
  /** Prefix for signed URLs, e.g. https://api.example.com. Empty means a same-origin relative URL. */
  publicBaseUrl?: string;
  defaultExpirySeconds?: number;
}

export class LocalStorageDriver implements StorageDriver {
  readonly name = 'local' as const;
  readonly root: string;
  private readonly publicBaseUrl: string;
  private readonly defaultExpirySeconds: number;

  constructor(options: LocalDriverOptions = {}) {
    this.root = path.resolve(options.root || defaultLocalRoot());
    this.publicBaseUrl = (options.publicBaseUrl || '').replace(/\/+$/, '');
    this.defaultExpirySeconds = options.defaultExpirySeconds || 300;
  }

  /** Absolute path of a key; refuses anything that would resolve outside the root. */
  resolvePath(key: string): string {
    assertValidKey(key);
    const full = path.resolve(this.root, key);
    const rel = path.relative(this.root, full);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new InvalidStorageKeyError();
    }
    return full;
  }

  async put(key: string, body: Buffer | Readable, options: PutObjectOptions): Promise<StoredObjectInfo> {
    const target = this.resolvePath(key);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    // Write beside the target and rename, so a reader never sees a half-written file.
    const tmp = `${target}.${crypto.randomBytes(6).toString('hex')}.partial`;
    try {
      if (Buffer.isBuffer(body)) {
        await fsp.writeFile(tmp, body, { mode: 0o640 });
      } else {
        await pipeline(body, fs.createWriteStream(tmp, { mode: 0o640 }));
      }
      await fsp.rename(tmp, target);
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
    const stat = await fsp.stat(target);
    return {
      driver: 'local',
      key,
      size: stat.size,
      contentType: options.contentType,
      checksum: Buffer.isBuffer(body) ? crypto.createHash('sha256').update(body).digest('hex') : undefined,
    };
  }

  async getStream(key: string): Promise<Readable> {
    const target = this.resolvePath(key);
    try {
      await fsp.access(target, fs.constants.R_OK);
    } catch {
      throw new StorageObjectNotFoundError(key);
    }
    return fs.createReadStream(target);
  }

  async getBuffer(key: string): Promise<Buffer> {
    const target = this.resolvePath(key);
    try {
      return await fsp.readFile(target);
    } catch (err: any) {
      if (err?.code === 'ENOENT') throw new StorageObjectNotFoundError(key);
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await fsp.rm(this.resolvePath(key), { force: true });
  }

  async exists(key: string): Promise<boolean> {
    try {
      const stat = await fsp.stat(this.resolvePath(key));
      return stat.isFile();
    } catch (err) {
      if (err instanceof InvalidStorageKeyError) throw err;
      return false;
    }
  }

  async getSignedDownloadUrl(key: string, options: SignedUrlOptions = {}): Promise<SignedUrl> {
    assertValidKey(key);
    const ttl = Math.max(1, Math.floor(options.expiresInSeconds || this.defaultExpirySeconds));
    const exp = Math.floor(Date.now() / 1000) + ttl;
    const token = signDownloadToken({ k: key, e: exp, f: options.downloadFilename, t: options.contentType });
    return { url: `${this.publicBaseUrl}${LOCAL_DOWNLOAD_PATH}/${token}`, expiresAt: new Date(exp * 1000) };
  }

  async healthCheck(): Promise<HealthResult> {
    try {
      await fsp.mkdir(this.root, { recursive: true });
      await fsp.access(this.root, fs.constants.R_OK | fs.constants.W_OK);
      return { ok: true, detail: `local:${this.root}` };
    } catch (err) {
      return { ok: false, detail: `local root not writable: ${(err as Error).message}` };
    }
  }
}
