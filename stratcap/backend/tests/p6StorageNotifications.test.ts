import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough, Readable } from 'stream';
import { S3Client } from '@aws-sdk/client-s3';
import { UniqueConstraintError } from 'sequelize';

jest.mock('../src/services/notifications/outbox', () => {
  const actual = jest.requireActual('../src/services/notifications/outbox');
  return {
    ...actual,
    claimBatch: jest.fn(),
    markSent: jest.fn(),
    markFailed: jest.fn(),
    deadLetterExpiredFinalAttempts: jest.fn(async () => 0),
    countAwaitingDelivery: jest.fn(async () => 0),
  };
});

import NotificationQueue from '../src/models/NotificationQueue';
import DocumentModel from '../src/models/Document';
import User from '../src/models/User';
import Commitment from '../src/models/Commitment';
import {
  LocalStorageDriver,
  S3StorageDriver,
  resetStorageForTests,
  signDownloadToken,
  verifyDownloadToken,
  InvalidStorageKeyError,
} from '../src/services/storage';
import { serveSignedLocalDownload } from '../src/services/storage/downloadHandler';
import { sanitizeFilename, validateUpload, UploadValidationError } from '../src/services/storage/uploadValidation';
import { escapeHtml, renderActivityNoticeEmail, renderK1DeliveryEmail } from '../src/services/notifications/templates';
import { backoffDelayMs } from '../src/services/notifications/config';
import * as outbox from '../src/services/notifications/outbox';
import { NotificationWorker } from '../src/services/notifications/worker';
import DocumentService from '../src/services/DocumentService';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const mockRes = () => {
  const res: any = new PassThrough();
  res.statusCode = 200;
  res.headers = {} as Record<string, string>;
  res.status = jest.fn((code: number) => { res.statusCode = code; return res; });
  res.json = jest.fn((body: any) => { res.body = body; return res; });
  res.setHeader = jest.fn((k: string, v: string) => { res.headers[k.toLowerCase()] = v; });
  return res;
};

const collect = async (stream: NodeJS.ReadableStream): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const c of stream as any) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
};

describe('P6 upload validation', () => {
  it('accepts files whose magic bytes match the extension and derives the MIME type itself', () => {
    expect(validateUpload(PDF, 'Capital Call.pdf')).toMatchObject({ extension: 'pdf', mimeType: 'application/pdf' });
    expect(validateUpload(PNG, 'logo.PNG')).toMatchObject({ extension: 'png', mimeType: 'image/png' });
    expect(validateUpload(Buffer.from('a,b\n1,2\n'), 'rows.csv').mimeType).toBe('text/csv');
    const docx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....[Content_Types].xml....word/document.xml')]);
    expect(validateUpload(docx, 'memo.docx').extension).toBe('docx');
  });

  it('rejects content that is not what the extension claims, unknown types, empties and oversize files', () => {
    expect(() => validateUpload(Buffer.from('MZ\x90\x00'), 'invoice.pdf')).toThrow('does not match its .pdf extension');
    expect(() => validateUpload(PDF, 'invoice.png')).toThrow(UploadValidationError);
    const xlsxAsDocx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('[Content_Types].xml xl/workbook.xml')]);
    expect(() => validateUpload(xlsxAsDocx, 'memo.docx')).toThrow('does not match');
    expect(() => validateUpload(Buffer.from([0, 1, 2, 0]), 'notes.txt')).toThrow('does not match');
    expect(() => validateUpload(PDF, 'payload.exe')).toThrow('Unsupported file type .exe');
    expect(() => validateUpload(Buffer.alloc(0), 'a.pdf')).toThrow('empty');
    const saved = process.env.DOCUMENT_MAX_UPLOAD_MB;
    process.env.DOCUMENT_MAX_UPLOAD_MB = '0.00001';
    try {
      expect(() => validateUpload(PDF, 'big.pdf')).toThrow(expect.objectContaining({ statusCode: 413 }));
    } finally {
      if (saved === undefined) delete process.env.DOCUMENT_MAX_UPLOAD_MB;
      else process.env.DOCUMENT_MAX_UPLOAD_MB = saved;
    }
  });

  it('sanitizes file names: no directories, control characters, quotes or leading dots', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('C:\\Users\\lp\\K-1 "2025".pdf')).toBe('K-1 _2025_.pdf');
    expect(sanitizeFilename('.env')).toBe('env');
    expect(sanitizeFilename('a\r\nb<script>.pdf')).toBe('ab_script_.pdf');
    expect(sanitizeFilename('')).toBe('document');
    expect(sanitizeFilename(`${'x'.repeat(300)}.pdf`)).toHaveLength(200);
  });
});

describe('P6 local storage driver and signed links', () => {
  let root: string;
  let driver: LocalStorageDriver;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-storage-'));
    driver = new LocalStorageDriver({ root, defaultExpirySeconds: 60 });
    resetStorageForTests(driver);
  });

  afterEach(() => {
    resetStorageForTests();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('round-trips buffers and streams, reports existence and deletes', async () => {
    const info = await driver.put('documents/2026/12/a.pdf', PDF, { contentType: 'application/pdf' });
    expect(info).toMatchObject({ driver: 'local', size: PDF.length });
    expect((await driver.getBuffer('documents/2026/12/a.pdf')).equals(PDF)).toBe(true);
    await driver.put('documents/b.txt', Readable.from([Buffer.from('hello '), Buffer.from('world')]), { contentType: 'text/plain' });
    expect((await collect(await driver.getStream('documents/b.txt'))).toString()).toBe('hello world');
    expect(await driver.exists('documents/b.txt')).toBe(true);
    await driver.delete('documents/b.txt');
    expect(await driver.exists('documents/b.txt')).toBe(false);
    expect((await driver.healthCheck()).ok).toBe(true);
  });

  it('refuses keys that could escape the root', async () => {
    for (const key of ['../x', 'a/../../x', '/etc/passwd', 'a//b', './a', 'a\\..\\b', '%2e%2e/x', '']) {
      await expect(driver.put(key, PDF, { contentType: 'application/pdf' })).rejects.toBeInstanceOf(InvalidStorageKeyError);
    }
    expect(() => driver.resolvePath('documents/../../../etc/passwd')).toThrow(InvalidStorageKeyError);
  });

  it('signs expiring links; expired and tampered tokens are refused', async () => {
    const { url, expiresAt } = await driver.getSignedDownloadUrl('documents/a.pdf', { downloadFilename: 'K-1.pdf', contentType: 'application/pdf' });
    expect(url).toMatch(/^\/api\/storage\/download\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    const token = url.split('/').pop()!;
    expect(verifyDownloadToken(token)).toMatchObject({ ok: true, payload: { k: 'documents/a.pdf', f: 'K-1.pdf' } });
    expect(verifyDownloadToken(token, Date.now() + 61_000)).toEqual({ ok: false, reason: 'expired' });

    const [body, sig] = token.split('.');
    const forgedBody = Buffer.from(JSON.stringify({ k: 'documents/other.pdf', e: 9999999999 })).toString('base64url');
    expect(verifyDownloadToken(`${forgedBody}.${sig}`)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyDownloadToken(`${body}.${sig.slice(0, -2)}AA`)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyDownloadToken('garbage')).toEqual({ ok: false, reason: 'malformed' });
  });

  it('serves a valid token, 410 for an expired one, 403 for a forged one', async () => {
    await driver.put('documents/a.pdf', PDF, { contentType: 'application/pdf' });
    const good = signDownloadToken({ k: 'documents/a.pdf', e: Math.floor(Date.now() / 1000) + 30, f: 'Notice "Q4".pdf', t: 'application/pdf' });
    const res = mockRes();
    await serveSignedLocalDownload({ params: { token: good } } as any, res);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toContain('attachment; filename="Notice _Q4_.pdf"');
    expect((await collect(res)).equals(PDF)).toBe(true);

    const expired = signDownloadToken({ k: 'documents/a.pdf', e: Math.floor(Date.now() / 1000) - 1 });
    const res2 = mockRes();
    await serveSignedLocalDownload({ params: { token: expired } } as any, res2);
    expect(res2.statusCode).toBe(410);

    const res3 = mockRes();
    await serveSignedLocalDownload({ params: { token: `${good.split('.')[0]}.AAAA` } } as any, res3);
    expect(res3.statusCode).toBe(403);

    const traversal = signDownloadToken({ k: '../../etc/passwd', e: Math.floor(Date.now() / 1000) + 30 });
    const res4 = mockRes();
    await serveSignedLocalDownload({ params: { token: traversal } } as any, res4);
    expect(res4.statusCode).toBe(404);
  });
});

describe('P6 S3 driver', () => {
  afterEach(() => jest.restoreAllMocks());

  it('puts objects and presigns against the public endpoint with a download file name', async () => {
    const send = jest.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
    const driver = new S3StorageDriver({
      bucket: 'stratcap-docs',
      region: 'us-east-1',
      endpoint: 'http://minio:9000',
      publicEndpoint: 'http://localhost:9100',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'secret-example',
      forcePathStyle: true,
    });
    const info = await driver.put('documents/x.pdf', PDF, { contentType: 'application/pdf' });
    expect(info).toMatchObject({ driver: 's3', size: PDF.length });
    const putInput = (send.mock.calls[0][0] as any).input;
    expect(putInput).toMatchObject({ Bucket: 'stratcap-docs', Key: 'documents/x.pdf', ContentType: 'application/pdf' });

    const { url } = await driver.getSignedDownloadUrl('documents/x.pdf', { expiresInSeconds: 120, downloadFilename: 'K-1 2025.pdf' });
    const parsed = new URL(url);
    expect(parsed.host).toBe('localhost:9100');
    expect(parsed.pathname).toBe('/stratcap-docs/documents/x.pdf');
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('120');
    expect(parsed.searchParams.get('response-content-disposition')).toContain("filename*=UTF-8''K-1%202025.pdf");
    await expect(driver.put('../escape', PDF, { contentType: 'application/pdf' })).rejects.toBeInstanceOf(InvalidStorageKeyError);
  });

  it('maps a missing object to StorageObjectNotFoundError and reports health failures', async () => {
    jest.spyOn(S3Client.prototype, 'send').mockRejectedValue(Object.assign(new Error('nope'), { name: 'NoSuchKey' }) as never);
    const driver = new S3StorageDriver({ bucket: 'b', region: 'us-east-1' });
    await expect(driver.getBuffer('documents/missing.pdf')).rejects.toThrow('Stored object not found');
    expect((await driver.healthCheck()).ok).toBe(false);
  });
});

describe('P6 email templates', () => {
  it('escapes every interpolated value in the HTML part and keeps subjects single-line', () => {
    const email = renderActivityNoticeEmail({
      eventType: 'capital_call',
      fundName: 'Fund <b>One</b>',
      fundCode: 'F1\r\nBcc: evil@example.com',
      currency: 'USD',
      eventNumber: 'CC-1',
      eventDate: '2026-01-15',
      dueDate: '2026-01-30',
      investorName: '<script>alert(1)</script> & "Co"',
      amount: '1,000.00',
    });
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Co&quot;');
    expect(email.html).toContain('Fund &lt;b&gt;One&lt;/b&gt;');
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.text).toContain('Payment due: 2026-01-30');
    expect(email.text).toContain('<script>'); // plain text is not HTML

    const dist = renderActivityNoticeEmail({ eventType: 'distribution', fundName: 'F', fundCode: 'F', currency: 'EUR', eventNumber: 'D-1', eventDate: '2026-01-01', investorName: 'LP', amount: '5' });
    expect(dist.subject).toBe('F - Distribution Notice D-1');
    const k1 = renderK1DeliveryEmail({ fundName: 'F', fundCode: 'F', taxYear: 2025, investorName: "O'Neil" });
    expect(k1.html).toContain('O&#39;Neil');
    expect(escapeHtml(null)).toBe('');
  });
});

describe('P6 outbox', () => {
  afterEach(() => jest.restoreAllMocks());

  it('backs off exponentially with jitter and a cap', () => {
    const cfg = { enabled: true, intervalMs: 1000, batchSize: 10, maxAttempts: 5, visibilityTimeoutMs: 60000, backoffBaseMs: 1000, backoffMaxMs: 8000 };
    expect(backoffDelayMs(1, cfg, () => 0)).toBe(500);
    expect(backoffDelayMs(1, cfg, () => 1)).toBe(1000);
    expect(backoffDelayMs(3, cfg, () => 1)).toBe(4000);
    expect(backoffDelayMs(10, cfg, () => 1)).toBe(8000);
    expect(backoffDelayMs(10, cfg, () => 0)).toBe(4000);
  });

  it('derives the delivery state shown in the UI', () => {
    const s = (status: any, retryCount = 0, nextAttemptAt: Date | null = null) =>
      outbox.deliveryState({ status, retryCount, maxRetries: 5, nextAttemptAt } as any);
    expect(s('pending')).toBe('queued');
    expect(s('pending', 2)).toBe('retrying');
    expect(s('processing', 1)).toBe('sending');
    expect(s('failed', 2, new Date())).toBe('retrying');
    expect(s('failed', 1, null)).toBe('failed');
    expect(s('dead_letter', 5)).toBe('dead_letter');
    expect(s('sent', 1)).toBe('sent');
  });

  it('never shows live invitation tokens to queue viewers', () => {
    const token = 'a'.repeat(64);
    const row = {
      id: 9, status: 'sent', retryCount: 1, maxRetries: 5,
      message: `Accept: https://app.example.com/accept-invitation?token=${token}\nThanks`,
      htmlMessage: `<a href="https://app.example.com/accept-invitation?token=${token}">Accept</a>`,
    } as any;
    const view = outbox.serializeQueueItem(row);
    expect(JSON.stringify(view)).not.toContain(token);
    expect(view.message).toContain('accept-invitation?token=[redacted]');
    expect(view.message).toContain('Thanks');
  });

  it('does not enqueue the same notice twice unless forced, including when two inserts race', async () => {
    const existing = { id: 5, status: 'sent' } as any;
    const findOne = jest.spyOn(NotificationQueue, 'findOne').mockResolvedValueOnce(existing);
    const create = jest.spyOn(NotificationQueue, 'create');
    const params = { recipientId: 1, toEmail: 'lp@example.com', subject: 'S', text: 'T', createdBy: 1, dedupeKey: 'k1:1:2025:1:lp@example.com' };

    await expect(outbox.enqueueEmail(params)).resolves.toEqual({ created: false, row: existing });
    expect(create).not.toHaveBeenCalled();

    create.mockImplementationOnce((async (v: any) => ({ id: 6, ...v })) as any);
    const forced = await outbox.enqueueEmail({ ...params, force: true });
    expect(forced.created).toBe(true);
    expect((forced.row as any).dedupeKey).toMatch(/^k1:1:2025:1:lp@example\.com#force-/);

    findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 7, status: 'pending' } as any);
    create.mockRejectedValueOnce(new UniqueConstraintError({}));
    await expect(outbox.enqueueEmail(params)).resolves.toMatchObject({ created: false, row: { id: 7 } });
  });
});

describe('P6 notification worker', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-worker-'));
    resetStorageForTests(new LocalStorageDriver({ root }));
  });
  afterEach(() => {
    resetStorageForTests();
    fs.rmSync(root, { recursive: true, force: true });
    jest.clearAllMocks();
  });

  const row = (over: Record<string, any> = {}) => ({
    id: 11,
    retryCount: 1,
    maxRetries: 3,
    subject: 'F1 - Capital Call Notice CC-1',
    message: 'text body',
    htmlMessage: '<p>html</p>',
    channel: { email: 'lp@example.com' },
    attachments: [{ storageDriver: 'local', storageKey: 'notifications/a.pdf', filename: 'a.pdf', contentType: 'application/pdf' }],
    ...over,
  });

  it('sends claimed rows with their stored attachment and marks them sent', async () => {
    await new LocalStorageDriver({ root }).put('notifications/a.pdf', PDF, { contentType: 'application/pdf' });
    (outbox.claimBatch as jest.Mock).mockResolvedValue([row()]);
    (outbox.markSent as jest.Mock).mockResolvedValue(true);
    const sendMail = jest.fn(async () => ({ messageId: '<m1>' }));
    const worker = new NotificationWorker({ workerId: 'w1', transport: () => ({ transporter: { sendMail }, transportMode: 'json' }) });

    const result = await worker.processOnce();
    expect(result).toMatchObject({ claimed: 1, sent: 1 });
    const message = (sendMail.mock.calls[0] as any[])[0];
    expect(message).toMatchObject({ to: 'lp@example.com', text: 'text body', html: '<p>html</p>' });
    expect(message.attachments[0].content.equals(PDF)).toBe(true);
    expect(message.messageId).toMatch(/^<stratcap-notification-11@/);
    expect(outbox.markSent).toHaveBeenCalledWith(11, 'w1', expect.objectContaining({ transportMode: 'json', attachmentFilenames: ['a.pdf'] }));
  });

  it('records failures for backoff / dead-letter and never throws out of the loop', async () => {
    (outbox.claimBatch as jest.Mock).mockResolvedValue([row({ id: 12, retryCount: 3 }), row({ id: 13, attachments: [] })]);
    (outbox.markFailed as jest.Mock)
      .mockResolvedValueOnce({ state: 'dead_letter' })
      .mockResolvedValueOnce({ state: 'retrying', delayMs: 1000 });
    const sendMail = jest.fn(async () => { throw new Error('connect ECONNREFUSED'); });
    const worker = new NotificationWorker({ workerId: 'w2', transport: () => ({ transporter: { sendMail }, transportMode: 'smtp' }) });

    const result = await worker.processOnce();
    // Row 12's attachment is missing from storage, which fails it before SMTP is even tried.
    expect(result).toMatchObject({ claimed: 2, sent: 0, deadLettered: 1, retrying: 1 });
    expect(outbox.markFailed).toHaveBeenCalledWith(expect.objectContaining({ id: 12 }), 'w2', expect.stringContaining('not found'));
    expect(outbox.markFailed).toHaveBeenCalledWith(expect.objectContaining({ id: 13 }), 'w2', 'connect ECONNREFUSED');
  });
});

describe('P6 document access stays investor-scoped', () => {
  afterEach(() => jest.restoreAllMocks());

  const docRow = (over: Record<string, any>) => ({
    id: 'd1', fileName: 'x.pdf', originalName: 'x.pdf', category: 'financial', entityType: 'investor', entityId: 7,
    fileSize: 10, mimeType: 'application/pdf', storagePath: 'local:documents/x.pdf', storageDriver: 'local',
    storageKey: 'documents/x.pdf', accessLevel: 'public', uploadedBy: 1, status: 'approved', version: 1,
    requiresApproval: false, tags: [], metadata: {}, createdAt: new Date(), ...over,
  });

  const lpUser = { id: 50, role: 'viewer', investorEntityId: 7 };

  it('lets an LP read its own investor and committed-fund documents, nothing else, and no signed URL for others', async () => {
    jest.spyOn(User, 'findByPk').mockResolvedValue(lpUser as any);
    jest.spyOn(Commitment, 'findAll').mockResolvedValue([{ fundId: 3 }] as any);
    const service = new DocumentService();
    const cases: Array<[Record<string, any>, boolean]> = [
      [{}, true],
      [{ entityId: 8 }, false],
      [{ entityType: 'fund', entityId: 3 }, true],
      [{ entityType: 'fund', entityId: 4 }, false],
      [{ accessLevel: 'internal' }, false],
      [{ status: 'rejected' }, false],
      [{ accessLevel: 'confidential' }, false],
      [{ entityType: 'commitment', entityId: 7 }, false],
    ];
    for (const [over, allowed] of cases) {
      jest.spyOn(DocumentModel, 'findByPk').mockResolvedValue(docRow(over) as any);
      const attempt = service.getDownloadLink('d1', lpUser.id);
      if (allowed) await expect(attempt).resolves.toHaveProperty('url');
      else await expect(attempt).rejects.toThrow('Access denied');
    }
  });

  it('keeps the existing rule for staff: internal documents readable, restricted ones only for admin/manager', async () => {
    const service = new DocumentService();
    jest.spyOn(Commitment, 'findAll').mockResolvedValue([] as any);
    jest.spyOn(DocumentModel, 'findByPk').mockResolvedValue(docRow({ accessLevel: 'internal', entityType: 'fund', entityId: 99 }) as any);
    jest.spyOn(User, 'findByPk').mockResolvedValue({ id: 60, role: 'analyst', investorEntityId: null } as any);
    await expect(service.getDocument('d1', 60)).resolves.toBeTruthy();
    jest.spyOn(DocumentModel, 'findByPk').mockResolvedValue(docRow({ accessLevel: 'restricted' }) as any);
    await expect(service.getDocument('d1', 60)).rejects.toThrow('Access denied');
    jest.spyOn(User, 'findByPk').mockResolvedValue({ id: 61, role: 'manager' } as any);
    await expect(service.getDocument('d1', 61)).resolves.toBeTruthy();
  });
});
