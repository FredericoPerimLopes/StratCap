import crypto from 'crypto';
import { Readable } from 'stream';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { assertValidKey } from './keys';
import { contentDisposition } from './signing';
import {
  HealthResult,
  PutObjectOptions,
  SignedUrl,
  SignedUrlOptions,
  StorageDriver,
  StorageObjectNotFoundError,
  StoredObjectInfo,
} from './types';

export interface S3DriverOptions {
  bucket: string;
  region: string;
  /** Endpoint the API talks to, e.g. http://minio:9000. Empty for AWS S3. */
  endpoint?: string;
  /** Endpoint written into presigned URLs handed to browsers, e.g. http://localhost:9000. */
  publicEndpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle?: boolean;
  defaultExpirySeconds?: number;
  /** Create the bucket on first use when it does not exist (development / MinIO). */
  createBucket?: boolean;
}

const isNotFound = (err: any): boolean =>
  err?.name === 'NoSuchKey' || err?.name === 'NotFound' || err?.$metadata?.httpStatusCode === 404;

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export class S3StorageDriver implements StorageDriver {
  readonly name = 's3' as const;
  readonly bucket: string;
  private readonly client: S3Client;
  private readonly presignClient: S3Client;
  private readonly defaultExpirySeconds: number;
  private readonly createBucket: boolean;
  private bucketReady: Promise<void> | null = null;

  constructor(options: S3DriverOptions) {
    this.bucket = options.bucket;
    this.defaultExpirySeconds = options.defaultExpirySeconds || 300;
    this.createBucket = Boolean(options.createBucket);
    const base: S3ClientConfig = {
      region: options.region,
      forcePathStyle: Boolean(options.forcePathStyle),
      // S3-compatible stores (MinIO and older gateways) do not all accept the newer default checksums.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      ...(options.accessKeyId && options.secretAccessKey
        ? { credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey } }
        : {}),
    };
    this.client = new S3Client({ ...base, ...(options.endpoint ? { endpoint: options.endpoint } : {}) });
    const publicEndpoint = options.publicEndpoint || options.endpoint;
    // Presigning is offline, so a second client pointed at the public host signs URLs a browser can reach.
    this.presignClient = publicEndpoint === options.endpoint
      ? this.client
      : new S3Client({ ...base, ...(publicEndpoint ? { endpoint: publicEndpoint } : {}) });
  }

  private async ensureBucket(): Promise<void> {
    if (!this.createBucket) return;
    if (!this.bucketReady) {
      this.bucketReady = (async () => {
        try {
          await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
        } catch (err) {
          if (!isNotFound(err)) throw err;
          await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
        }
      })().catch((err) => {
        this.bucketReady = null;
        throw err;
      });
    }
    await this.bucketReady;
  }

  async put(key: string, body: Buffer | Readable, options: PutObjectOptions): Promise<StoredObjectInfo> {
    assertValidKey(key);
    await this.ensureBucket();
    // PutObject needs a known length; streams of unknown length are buffered (uploads are size-capped).
    const payload = Buffer.isBuffer(body) || options.contentLength !== undefined ? body : await streamToBuffer(body);
    const size = Buffer.isBuffer(payload) ? payload.length : Number(options.contentLength);
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: payload,
      ContentType: options.contentType,
      ContentLength: size,
      Metadata: options.metadata,
    }));
    return {
      driver: 's3',
      key,
      size,
      contentType: options.contentType,
      checksum: Buffer.isBuffer(payload) ? crypto.createHash('sha256').update(payload).digest('hex') : undefined,
    };
  }

  async getStream(key: string): Promise<Readable> {
    assertValidKey(key);
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return res.Body as Readable;
    } catch (err) {
      if (isNotFound(err)) throw new StorageObjectNotFoundError(key);
      throw err;
    }
  }

  async getBuffer(key: string): Promise<Buffer> {
    return streamToBuffer(await this.getStream(key));
  }

  async delete(key: string): Promise<void> {
    assertValidKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async exists(key: string): Promise<boolean> {
    assertValidKey(key);
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch (err) {
      if (isNotFound(err)) return false;
      throw err;
    }
  }

  async getSignedDownloadUrl(key: string, options: SignedUrlOptions = {}): Promise<SignedUrl> {
    assertValidKey(key);
    const expiresIn = Math.max(1, Math.min(7 * 24 * 3600, Math.floor(options.expiresInSeconds || this.defaultExpirySeconds)));
    const url = await getSignedUrl(
      this.presignClient,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: contentDisposition(options.downloadFilename),
        ...(options.contentType ? { ResponseContentType: options.contentType } : {}),
      }),
      { expiresIn },
    );
    return { url, expiresAt: new Date(Date.now() + expiresIn * 1000) };
  }

  async healthCheck(): Promise<HealthResult> {
    try {
      await this.ensureBucket();
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return { ok: true, detail: `s3:${this.bucket}` };
    } catch (err: any) {
      return { ok: false, detail: `s3 bucket ${this.bucket} unreachable: ${err?.name || err?.message || 'error'}` };
    }
  }
}
