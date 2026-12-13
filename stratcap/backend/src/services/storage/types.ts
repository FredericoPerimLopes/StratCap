import { Readable } from 'stream';

export type StorageDriverName = 'local' | 's3';

export interface PutObjectOptions {
  contentType: string;
  /** Known length of a stream body; required by S3 for non-multipart uploads of streams. */
  contentLength?: number;
  metadata?: Record<string, string>;
}

export interface StoredObjectInfo {
  driver: StorageDriverName;
  key: string;
  size: number;
  contentType: string;
  /** sha256 hex of the stored bytes (only when the body was a Buffer). */
  checksum?: string;
}

export interface SignedUrlOptions {
  /** Seconds until the URL stops working. */
  expiresInSeconds?: number;
  /** File name offered to the browser (Content-Disposition: attachment). */
  downloadFilename?: string;
  contentType?: string;
}

export interface SignedUrl {
  url: string;
  expiresAt: Date;
}

export interface HealthResult {
  ok: boolean;
  detail?: string;
}

export interface StorageDriver {
  readonly name: StorageDriverName;
  put(key: string, body: Buffer | Readable, options: PutObjectOptions): Promise<StoredObjectInfo>;
  getStream(key: string): Promise<Readable>;
  getBuffer(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  getSignedDownloadUrl(key: string, options?: SignedUrlOptions): Promise<SignedUrl>;
  healthCheck(): Promise<HealthResult>;
}

export class StorageObjectNotFoundError extends Error {
  constructor(key: string) {
    super(`Stored object not found: ${key}`);
    this.name = 'StorageObjectNotFoundError';
  }
}

export class InvalidStorageKeyError extends Error {
  constructor(message = 'Invalid storage key') {
    super(message);
    this.name = 'InvalidStorageKeyError';
  }
}
