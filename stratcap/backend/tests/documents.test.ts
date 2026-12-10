import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { User, FundFamily, Fund, InvestorEntity } from '../src/models';

const testUploadDir = path.join(os.tmpdir(), `stratcap-doc-test-${Date.now()}`);
process.env.STRATCAP_UPLOAD_DIR = testUploadDir;

let managerAuth: string;
let analystAuth: string;
let viewerAuth: string;
let fundId: number;
let investorId: number;

beforeAll(async () => {
  const manager = await User.create({
    email: 'doc-manager@example.com',
    password: 'password123',
    firstName: 'Doc',
    lastName: 'Manager',
    role: 'manager',
  } as any);
  const analyst = await User.create({
    email: 'doc-analyst@example.com',
    password: 'password123',
    firstName: 'Doc',
    lastName: 'Analyst',
    role: 'analyst',
  } as any);
  const viewer = await User.create({
    email: 'doc-viewer@example.com',
    password: 'password123',
    firstName: 'Doc',
    lastName: 'Viewer',
    role: 'viewer',
  } as any);

  managerAuth = `Bearer ${generateToken(manager)}`;
  analystAuth = `Bearer ${generateToken(analyst)}`;
  viewerAuth = `Bearer ${generateToken(viewer)}`;

  const family = await FundFamily.create({
    name: 'Doc Test Family',
    code: 'DTF',
    managementCompany: 'Doc GP',
  } as any);
  const fund = await Fund.create({
    fundFamilyId: family.id,
    name: 'Doc Test Fund',
    code: 'DTF1',
    type: 'master',
    vintage: 2024,
    targetSize: '5000000',
    managementFeeRate: '0.02',
    carriedInterestRate: '0.20',
    preferredReturnRate: '0.08',
    currency: 'USD',
  } as any);
  fundId = fund.id;

  const investor = await InvestorEntity.create({
    name: 'Beacon Pension Fund',
    legalName: 'Beacon Public Employees Pension Fund',
    type: 'institution',
    domicile: 'US',
  } as any);
  investorId = investor.id;
});

afterAll(async () => {
  fs.rmSync(testUploadDir, { recursive: true, force: true });
});

describe('Investor Documents API (upload, search, download, approvals, delete)', () => {
  const samplePdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'utf8');
  const sampleTxtBytes = Buffer.from('KYC Verification Summary for Beacon Pension Fund\nStatus: Verified\n', 'utf8');

  let fundDocId: string;
  let fundDocFileName: string;
  let investorDocId: string;

  it('refuses viewer uploads with 403', async () => {
    await request(app)
      .post('/api/documents/upload')
      .set('Authorization', viewerAuth)
      .attach('document', samplePdfBytes, { filename: 'lpa.pdf', contentType: 'application/pdf' })
      .field('category', 'legal')
      .field('entityType', 'fund')
      .field('entityId', String(fundId))
      .expect(403);
  });

  it('uploads real files, persists records & bytes, and populates entity names', async () => {
    const res1 = await request(app)
      .post('/api/documents/upload')
      .set('Authorization', analystAuth)
      .attach('document', samplePdfBytes, { filename: 'Fund-LPA-Signed.pdf', contentType: 'application/pdf' })
      .field('category', 'legal')
      .field('entityType', 'fund')
      .field('entityId', String(fundId))
      .field('accessLevel', 'confidential')
      .field('requiresApproval', 'true')
      .field('tags', 'lpa,signed')
      .field('notes', 'Executed LPA')
      .expect(201);

    expect(res1.body.success).toBe(true);
    expect(res1.body.data).toMatchObject({
      originalName: 'Fund-LPA-Signed.pdf',
      category: 'legal',
      entityType: 'fund',
      entityId: fundId,
      entityName: 'Doc Test Fund (DTF1)',
      fileSize: samplePdfBytes.length,
      mimeType: 'application/pdf',
      status: 'pending',
      requiresApproval: true,
      tags: ['lpa', 'signed'],
    });
    expect(res1.body.data.storagePath).toBeUndefined();
    fundDocId = res1.body.data.id;
    fundDocFileName = res1.body.data.fileName;
    expect(fs.existsSync(path.join(testUploadDir, fundDocFileName))).toBe(true);

    const res2 = await request(app)
      .post('/api/documents/upload')
      .set('Authorization', analystAuth)
      .attach('document', sampleTxtBytes, { filename: 'Beacon-KYC.txt', contentType: 'text/plain' })
      .field('category', 'kyc')
      .field('entityType', 'investor')
      .field('entityId', String(investorId))
      .field('requiresApproval', 'false')
      .expect(201);

    expect(res2.body.data).toMatchObject({
      originalName: 'Beacon-KYC.txt',
      category: 'kyc',
      entityType: 'investor',
      entityId: investorId,
      entityName: 'Beacon Pension Fund',
      status: 'approved',
      requiresApproval: false,
    });
    investorDocId = res2.body.data.id;
  });

  it('routes static endpoints before /:documentId and supports list/search filters', async () => {
    const allRes = await request(app).get('/api/documents').set('Authorization', viewerAuth).expect(200);
    expect(allRes.body.data.length).toBeGreaterThanOrEqual(2);
    expect(allRes.body.pagination.total).toBeGreaterThanOrEqual(2);

    const searchRes = await request(app)
      .get('/api/documents/search?category=kyc&q=Beacon')
      .set('Authorization', viewerAuth)
      .expect(200);
    expect(searchRes.body.data).toHaveLength(1);
    expect(searchRes.body.data[0].id).toBe(investorDocId);
    expect(searchRes.body.data[0].entityName).toBe('Beacon Pension Fund');

    const statsRes = await request(app).get('/api/documents/statistics').set('Authorization', viewerAuth).expect(200);
    expect(statsRes.body.data.total).toBeGreaterThanOrEqual(2);
    expect(statsRes.body.data.pendingApprovals).toBe(1);

    const byEntity = await request(app)
      .get(`/api/documents/entity/fund/${fundId}`)
      .set('Authorization', viewerAuth)
      .expect(200);
    expect(byEntity.body.data.map((d: any) => d.id)).toContain(fundDocId);
  });

  it('downloads the exact uploaded bytes with attachment headers', async () => {
    const res = await request(app)
      .get(`/api/documents/${fundDocId}/download`)
      .set('Authorization', viewerAuth)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);

    expect(res.headers['content-type']).toMatch(/application\/pdf/);
    expect(res.headers['content-disposition']).toContain('attachment; filename="Fund-LPA-Signed.pdf"');
    expect(Buffer.compare(res.body as Buffer, samplePdfBytes)).toBe(0);
  });

  it('enforces manager role on approval and supports pending list, approve, and reject', async () => {
    // Pending list includes fundDocId
    const pendingBefore = await request(app)
      .get('/api/documents/approvals/pending')
      .set('Authorization', analystAuth)
      .expect(200);
    expect(pendingBefore.body.data.map((d: any) => d.id)).toContain(fundDocId);

    // Analyst is refused 403 on approve
    await request(app)
      .post(`/api/documents/${fundDocId}/approve`)
      .set('Authorization', analystAuth)
      .send({ decision: 'approve' })
      .expect(403);

    // Manager approves -> 200
    const approved = await request(app)
      .post(`/api/documents/${fundDocId}/approve`)
      .set('Authorization', managerAuth)
      .send({ decision: 'approve', comments: 'Verified executed copy' })
      .expect(200);
    expect(approved.body.data.status).toBe('approved');
    expect(approved.body.data.approverName).toBe('Doc Manager');

    // No longer in pending approvals
    const pendingAfter = await request(app)
      .get('/api/documents/approvals/pending')
      .set('Authorization', managerAuth)
      .expect(200);
    expect(pendingAfter.body.data.map((d: any) => d.id)).not.toContain(fundDocId);

    // Upload another pending doc and reject it
    const toReject = await request(app)
      .post('/api/documents/upload')
      .set('Authorization', analystAuth)
      .attach('document', sampleTxtBytes, { filename: 'Draft-AML.txt', contentType: 'text/plain' })
      .field('category', 'aml')
      .field('entityType', 'investor')
      .field('entityId', String(investorId))
      .field('requiresApproval', 'true')
      .expect(201);

    const rejected = await request(app)
      .post(`/api/documents/${toReject.body.data.id}/approve`)
      .set('Authorization', managerAuth)
      .send({ decision: 'reject', comments: 'Missing signature page' })
      .expect(200);
    expect(rejected.body.data.status).toBe('rejected');
    expect(rejected.body.data.rejectionReason).toBe('Missing signature page');
  });

  it('enforces manager role on delete and removes both DB record and disk file', async () => {
    // Analyst cannot delete -> 403
    await request(app)
      .delete(`/api/documents/${fundDocId}`)
      .set('Authorization', analystAuth)
      .expect(403);

    // Manager deletes -> 200
    await request(app)
      .delete(`/api/documents/${fundDocId}`)
      .set('Authorization', managerAuth)
      .expect(200);

    // Record is gone (404) and file is removed from disk
    await request(app)
      .get(`/api/documents/${fundDocId}`)
      .set('Authorization', managerAuth)
      .expect(404);
    expect(fs.existsSync(path.join(testUploadDir, fundDocFileName))).toBe(false);
  });
});
