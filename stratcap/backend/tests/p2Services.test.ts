import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Decimal } from 'decimal.js';
import { xirr, DatedCashFlow } from '../src/services/PerformanceAnalyticsService';
import { toDecimalRate } from '../src/services/PreferredReturnService';
import { computeInvestmentMarks } from '../src/controllers/InvestmentController';
import DocumentService, { Document } from '../src/services/DocumentService';
import { defaultLocalRoot, resetStorageForTests } from '../src/services/storage';
import DocumentModel from '../src/models/Document';
import User from '../src/models/User';

// Pure unit suite: the Document model is replaced by an in-memory table via jest.spyOn and files are
// written under a throwaway os.tmpdir() directory, so no Postgres connection is opened.

// Stub the model registry: tests/setup.ts only touches it under RUN_DB_TESTS=true, and this suite must
// stay DB-free even then.
jest.mock('../src/models', () => ({ sequelize: { sync: jest.fn(), close: jest.fn() }, User: {} }));

const MS_PER_YEAR = 1000 * 60 * 60 * 24 * 365.25;

/** NPV of dated flows at `rate`, discounted on actual days / 365.25 like xirr. */
const npv = (flows: DatedCashFlow[], rate: number): number => {
  const t0 = new Date(flows[0].date).getTime();
  return flows.reduce(
    (sum, f) => sum + Number(f.amount) / Math.pow(1 + rate, (new Date(f.date).getTime() - t0) / MS_PER_YEAR),
    0
  );
};

describe('xirr', () => {
  it('solves a simple one-year investment', () => {
    const flows = [
      { date: '2020-01-01', amount: -1000 },
      { date: '2021-01-01', amount: 1100 },
    ];
    const rate = xirr(flows)!;
    expect(rate).toBeInstanceOf(Decimal);
    // 366 days / 365.25 is slightly over one year, so the rate is just under 10%.
    expect(rate.toNumber()).toBeCloseTo(0.0998, 4);
    expect(Math.abs(npv(flows, rate.toNumber()))).toBeLessThan(1e-6);
  });

  it('solves a multi-flow private equity J-curve', () => {
    const flows: DatedCashFlow[] = [
      { date: '2018-03-31', amount: -10_000_000 },
      { date: '2019-03-31', amount: -5_000_000 },
      { date: '2020-06-30', amount: -2_500_000 },
      { date: '2021-12-31', amount: 3_000_000 },
      { date: '2023-06-30', amount: 9_000_000 },
      { date: '2024-12-31', amount: 15_000_000 },
    ];
    const rate = xirr(flows)!;
    expect(rate).not.toBeNull();
    // 27.0M back on 17.5M called (1.54x) over ~6 years: a high-single-digit IRR.
    expect(rate.toNumber()).toBeGreaterThan(0.08);
    expect(rate.toNumber()).toBeLessThan(0.09);
    expect(Math.abs(npv(flows, rate.toNumber()))).toBeLessThan(1e-3);
  });

  it('ignores flow order and returns a negative rate for a loss', () => {
    const rate = xirr([
      { date: '2022-01-01', amount: 800 },
      { date: '2021-01-01', amount: -1000 },
    ])!;
    expect(rate.toNumber()).toBeCloseTo(-0.2, 3);
  });

  it('returns null when no IRR exists', () => {
    expect(xirr([])).toBeNull();
    expect(xirr([{ date: '2020-01-01', amount: -1000 }])).toBeNull();
    expect(
      xirr([
        { date: '2020-01-01', amount: 100 },
        { date: '2021-01-01', amount: 200 },
      ])
    ).toBeNull();
    expect(
      xirr([
        { date: 'not-a-date', amount: -100 },
        { date: '2021-01-01', amount: 0 },
      ])
    ).toBeNull();
  });
});

describe('toDecimalRate', () => {
  it.each([
    [8, '0.08'],
    [0.08, '0.08'],
    [20, '0.2'],
    ['6.5', '0.065'],
    [1, '1'],
  ])('normalizes %p to %s', (input, expected) => {
    expect(toDecimalRate(input).toString()).toBe(expected);
  });

  it('treats blank and non-finite values as zero', () => {
    expect(toDecimalRate(null).toNumber()).toBe(0);
    expect(toDecimalRate(undefined).toNumber()).toBe(0);
    expect(toDecimalRate('').toNumber()).toBe(0);
    expect(toDecimalRate(Infinity).toNumber()).toBe(0);
  });
});

describe('computeInvestmentMarks', () => {
  it('derives unrealized value, total value and MOIC from the initial cost', () => {
    expect(computeInvestmentMarks({ initialCost: '10000000', fairValue: '14000000', realizedValue: '3000000' })).toEqual({
      currentValue: '14000000.00',
      realizedValue: '3000000.00',
      unrealizedValue: '4000000.00',
      totalValue: '17000000.00',
      multiple: '1.7000',
    });
  });

  it('measures unrealized gain against the remaining cost basis after partial exits', () => {
    const marks = computeInvestmentMarks({
      initialCost: '10000000',
      costBasis: '6000000',
      fairValue: '9000000',
      realizedValue: '5000000',
    });
    expect(marks.unrealizedValue).toBe('3000000.00');
    expect(marks.totalValue).toBe('14000000.00');
    expect(marks.multiple).toBe('1.4000');
  });

  it('reports a negative unrealized value for a write-down', () => {
    const marks = computeInvestmentMarks({ initialCost: '5000000', fairValue: '2000000' });
    expect(marks.unrealizedValue).toBe('-3000000.00');
    expect(marks.multiple).toBe('0.4000');
  });

  it('returns a zero multiple when there is no cost', () => {
    expect(computeInvestmentMarks({ initialCost: 0, fairValue: '100' }).multiple).toBe('0.0000');
  });
});

describe('DocumentService', () => {
  const ENV_KEYS = ['UPLOAD_DIR', 'STORAGE_DRIVER'] as const;
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
  let storageRoot: string;
  let table: Map<string, any>;

  /** In-memory stand-in for the Postgres documents table. */
  const makeRow = (values: Record<string, any>) => {
    const row: any = { createdAt: new Date('2026-12-01T00:00:00Z'), ...values };
    row.update = jest.fn(async (changes: Record<string, any>) => Object.assign(row, changes));
    return row;
  };

  beforeEach(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stratcap-doc-test-'));
    // P6: documents go through the storage layer; the local driver's root is UPLOAD_DIR.
    process.env.UPLOAD_DIR = storageRoot;
    delete process.env.STORAGE_DRIVER;
    resetStorageForTests();

    table = new Map();
    jest.spyOn(DocumentModel, 'findByPk').mockImplementation((async (id: string) => table.get(id) ?? null) as any);
    jest.spyOn(DocumentModel, 'create').mockImplementation((async (values: Record<string, any>) => {
      const row = makeRow(values);
      table.set(values.id, row);
      return row;
    }) as any);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    resetStorageForTests();
    fs.rmSync(storageRoot, { recursive: true, force: true });
  });

  const baseDocument = (overrides: Partial<Document> = {}): Document => ({
    id: '6b1f8a43-1111-4d6e-9a55-0f2a3c4d5e6f',
    name: 'LPA.pdf',
    originalName: 'LPA.pdf',
    type: 'pdf',
    category: 'legal',
    size: 2048,
    mimeType: 'application/pdf',
    uploadDate: new Date('2026-11-15T12:00:00Z'),
    uploadedBy: 7,
    entityType: 'fund',
    entityId: 3,
    status: 'approved',
    version: 1,
    storageProvider: 'local',
    storagePath: '/var/stratcap/documents/LPA.pdf',
    accessLevel: 'confidential',
    checksum: 'abc123',
    requiresApproval: false,
    auditTrail: [{ action: 'document_uploaded', performedBy: 7, timestamp: new Date('2026-11-15T12:00:00Z') }],
    tags: ['lpa'],
    notes: 'Executed copy',
    metadata: { source: 'closing-binder' },
    ...overrides,
  });

  it('persists document metadata to the Document model and loads it back', async () => {
    const service = new DocumentService() as any;
    const doc = baseDocument();

    await service.saveDocumentMetadata(doc);

    expect(DocumentModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        id: doc.id,
        fileName: 'LPA.pdf',
        category: 'legal',
        entityType: 'fund',
        entityId: 3,
        fileSize: 2048,
        storagePath: '/var/stratcap/documents/LPA.pdf',
        accessLevel: 'confidential',
        uploadedBy: 7,
        tags: ['lpa'],
        metadata: expect.objectContaining({
          checksum: 'abc123',
          notes: 'Executed copy',
          userMetadata: { source: 'closing-binder' },
        }),
      })
    );

    const loaded: Document = await service.loadDocumentMetadata(doc.id);
    expect(loaded).toMatchObject({
      id: doc.id,
      name: 'LPA.pdf',
      type: 'pdf',
      category: 'legal',
      size: 2048,
      uploadedBy: 7,
      entityId: 3,
      checksum: 'abc123',
      storageProvider: 'local',
      notes: 'Executed copy',
      tags: ['lpa'],
      metadata: { source: 'closing-binder' },
    });
    expect(loaded.auditTrail).toHaveLength(1);
  });

  it('updates the existing row instead of inserting a duplicate', async () => {
    const service = new DocumentService() as any;
    await service.saveDocumentMetadata(baseDocument());
    await service.saveDocumentMetadata(baseDocument({ status: 'archived', notes: 'Superseded' }));

    expect(DocumentModel.create).toHaveBeenCalledTimes(1);
    const row = table.get(baseDocument().id);
    expect(row.update).toHaveBeenCalledTimes(1);
    expect(row.status).toBe('archived');
    expect((await service.loadDocumentMetadata(row.id)).notes).toBe('Superseded');
  });

  it('returns null for an unknown document', async () => {
    const service = new DocumentService() as any;
    expect(await service.loadDocumentMetadata('missing')).toBeNull();
  });

  it('uploads to the local storage driver under UPLOAD_DIR and downloads the same bytes', async () => {
    const service = new DocumentService();
    const content = Buffer.from('%PDF-1.4 capital call notice');

    const doc = await service.uploadDocument({
      file: content,
      name: 'capital-call.pdf',
      category: 'financial',
      entityType: 'fund',
      entityId: 3,
      uploadedBy: 7,
      tags: ['q4'],
    });

    expect(doc.status).toBe('approved');
    expect(doc.mimeType).toBe('application/pdf');
    expect(doc.size).toBe(content.length);
    expect(doc.storageDriver).toBe('local');
    expect(doc.storageKey).toMatch(/^documents\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.pdf$/);
    expect(doc.storagePath).toBe(`local:${doc.storageKey}`);
    expect(fs.readFileSync(path.join(storageRoot, doc.storageKey!)).equals(content)).toBe(true);
    expect(table.has(doc.id)).toBe(true);

    const { content: downloaded, document } = await service.downloadDocument(doc.id, 7);
    expect(downloaded.equals(content)).toBe(true);
    expect(document.checksum).toBe(doc.checksum);
  });

  it('stores text files under $UPLOAD_DIR/documents', async () => {
    const service = new DocumentService();

    const doc = await service.uploadDocument({
      file: Buffer.from('hello'),
      name: 'memo.txt',
      category: 'other',
      entityType: 'investor',
      entityId: 9,
      uploadedBy: 7,
    });
    expect(doc.mimeType).toBe('text/plain');
    expect(fs.existsSync(path.join(storageRoot, doc.storageKey!))).toBe(true);
    expect(path.join(storageRoot, doc.storageKey!).startsWith(path.join(storageRoot, 'documents'))).toBe(true);
  });

  it('defaults to a directory under os.tmpdir(), never the source tree', () => {
    delete process.env.UPLOAD_DIR;
    expect(defaultLocalRoot()).toBe(path.join(os.tmpdir(), 'stratcap-uploads'));
  });

  it('starts an approval workflow when approval is required', async () => {
    const service = new DocumentService();
    const doc = await service.uploadDocument({
      file: Buffer.from('%PDF-1.7 agreement'),
      name: 'side-letter.pdf',
      category: 'legal',
      entityType: 'investor',
      entityId: 4,
      uploadedBy: 7,
      requiresApproval: true,
    });
    expect(doc.status).toBe('pending');
    expect(doc.approvalWorkflow?.steps.map((s) => s.approverRole)).toEqual(['legal_counsel', 'fund_manager']);
  });

  it('rejects unsupported file types', async () => {
    const service = new DocumentService();
    await expect(
      service.uploadDocument({
        file: Buffer.from('MZ'),
        name: 'payload.exe',
        category: 'other',
        entityType: 'fund',
        entityId: 1,
        uploadedBy: 7,
      })
    ).rejects.toThrow('Unsupported file type .exe');
  });

  it('rejects a file whose bytes are not what its extension claims', async () => {
    const service = new DocumentService();
    await expect(
      service.uploadDocument({
        file: Buffer.from('MZ\x90\x00 not really a pdf'),
        name: 'statement.pdf',
        category: 'financial',
        entityType: 'fund',
        entityId: 1,
        uploadedBy: 7,
      })
    ).rejects.toThrow('File content does not match its .pdf extension');
  });

  it('denies downloads of restricted documents to non-managers', async () => {
    const service = new DocumentService();
    const doc = await service.uploadDocument({
      file: Buffer.from('%PDF-1.4 restricted'),
      name: 'kyc.pdf',
      category: 'kyc',
      entityType: 'investor',
      entityId: 4,
      uploadedBy: 7,
      accessLevel: 'restricted',
    });
    jest.spyOn(User, 'findByPk').mockResolvedValue({ id: 99, role: 'viewer' } as any);

    await expect(service.downloadDocument(doc.id, 99)).rejects.toThrow('Access denied');
  });

  it('fails to download a missing document', async () => {
    const service = new DocumentService();
    await expect(service.downloadDocument('missing', 7)).rejects.toThrow('Document not found');
  });
});
