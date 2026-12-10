import request from 'supertest';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { auditWritesSettled, describeRequest, withoutSecrets } from '../src/middleware/auditTrail';
import { AuditLog, Fund, FundFamily, InvestorEntity, User } from '../src/models';

const bearer: Record<string, string> = {};
const ids: Record<string, number> = {};
let familyId: number;

const send = (role: string, method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) =>
  request(app)[method](`/api${path}`).set('Authorization', bearer[role]).send(body);

const fundBody = (code: string, extra: object = {}) => ({
  fundFamilyId: familyId, name: `Fund ${code}`, code, type: 'master', vintage: 2024, targetSize: '500000',
  managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', ...extra,
});

const rows = async (where: Record<string, any> = {}): Promise<any[]> => {
  await auditWritesSettled();
  return (await AuditLog.findAll({ where, order: [['id', 'ASC']] })).map((row) => row.toJSON());
};

beforeAll(async () => {
  for (const role of ['admin', 'manager', 'analyst', 'viewer']) {
    const user: any = await User.create({
      email: `${role}.audit@example.com`, password: 'password123', firstName: role, lastName: 'User', role,
    } as any);
    bearer[role] = `Bearer ${generateToken(user)}`;
    ids[role] = user.id;
  }
  familyId = ((await FundFamily.create({ name: 'F', code: 'AUD', managementCompany: 'M' } as any)) as any).id;
});

describe('naming what a request did', () => {
  it.each([
    ['POST', '/api/funds', { data: { id: 4 } }, 'create', 'fund', 4],
    ['PATCH', '/api/funds/4', undefined, 'update', 'fund', 4],
    ['DELETE', '/api/investors/9', undefined, 'delete', 'investor', 9],
    ['POST', '/api/capital-activities/capital-calls', { capitalActivity: { id: 7 } }, 'create', 'capital_activity', 7],
    ['PUT', '/api/capital-activities/7/approve', undefined, 'approve', 'capital_activity', 7],
    ['POST', '/api/capital-activities/7/notifications', undefined, 'add_notification', 'capital_activity', 7],
    ['PUT', '/api/capital-allocations/5/payment', undefined, 'payment', 'capital_allocation', 5],
    ['PATCH', '/api/commitments/3/status', undefined, 'status', 'commitment', 3],
    ['PATCH', '/api/investors/3/kyc-status', undefined, 'kyc_status', 'investor', 3],
    ['POST', '/api/fees/calculations/9/post', undefined, 'post', 'fee_calculation', 9],
    ['POST', '/api/fees/funds/2/management-fees/calculate', undefined, 'calculate', 'fund', 2],
    ['POST', '/api/waterfall/calculate', { data: { calculation: { id: 6 } } }, 'calculate', 'waterfall_calculation', 6],
    ['POST', '/api/waterfall/6/approve', undefined, 'approve', 'waterfall_calculation', 6],
    ['POST', '/api/general-ledger/journal-entries', { data: { id: 8 } }, 'create', 'journal_entry', 8],
    ['POST', '/api/general-ledger/journal-entries/8/post', undefined, 'post', 'journal_entry', 8],
    ['POST', '/api/credit-facilities/drawdowns/4/approve', undefined, 'approve', 'credit_drawdown', 4],
    ['DELETE', '/api/fund-families/2/users/9', undefined, 'remove_user', 'fund_family', 2],
    ['POST', '/api/admin/users/5/approve', undefined, 'approve', 'user', 5],
    ['POST', '/api/auth/login', undefined, 'login', 'account', null],
    ['POST', '/api/auth/password/forgot?x=1', undefined, 'password_forgot', 'account', null],
  ])('%s %s', (method, path, reply, action, entityType, entityId) => {
    expect(describeRequest(method, path, reply)).toEqual({ action, entityType, entityId });
  });

  it('blanks secrets at any depth and leaves the rest', () => {
    expect(withoutSecrets({
      email: 'a@b.c', password: 'p', newPassword: 'n', mfaToken: '123456', refreshToken: 'r',
      nested: [{ apiSecret: 's', amount: '10.00' }], notes: null,
    })).toEqual({
      email: 'a@b.c', password: '[removed]', newPassword: '[removed]', mfaToken: '[removed]', refreshToken: '[removed]',
      nested: [{ apiSecret: '[removed]', amount: '10.00' }], notes: null,
    });
  });
});

describe('the audit trail', () => {
  let fundId: number;

  it('records a successful write with who, what, the body and the status', async () => {
    const before = new Date();
    const created = await send('manager', 'post', '/funds', fundBody('AUD1')).expect(201);
    fundId = created.body.data.id;
    await send('manager', 'patch', `/funds/${fundId}`, { name: 'Renamed' }).expect(200);

    const written = await rows({ entityType: 'fund', entityId: fundId });
    expect(written).toEqual([
      expect.objectContaining({
        userId: ids.manager, action: 'create', entityType: 'fund', entityId: fundId,
        newValues: expect.objectContaining({ code: 'AUD1', targetSize: '500000' }),
        metadata: { method: 'POST', path: '/api/funds', statusCode: 201 },
      }),
      expect.objectContaining({
        userId: ids.manager, action: 'update', newValues: { name: 'Renamed' },
        metadata: { method: 'PATCH', path: `/api/funds/${fundId}`, statusCode: 200 },
      }),
    ]);
    expect(new Date(written[0].timestamp).getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
  });

  it('writes nothing for a read or for a write that failed', async () => {
    const count = (await rows()).length;
    await send('manager', 'get', '/funds').expect(200);
    await send('manager', 'post', '/funds', { name: 'No code' }).expect(400);
    await send('viewer', 'post', '/funds', fundBody('AUD2')).expect(403);
    await send('analyst', 'delete', `/funds/${fundId}`).expect(403);
    await send('manager', 'patch', '/funds/999999', { name: 'Nobody' }).expect(404);
    await request(app).post('/api/funds').send(fundBody('AUD3')).expect(401);
    expect((await rows()).length).toBe(count);
  });

  it('keeps passwords and tokens out of the row', async () => {
    await request(app).post('/api/auth/register')
      .send({ email: 'joiner.audit@example.com', password: 'supersecret1', firstName: 'J', lastName: 'Oiner' }).expect(201);
    const signedIn = await request(app).post('/api/auth/login').send({ email: 'anyone@example.com', password: 'supersecret2' }).expect(200);
    await request(app).post('/api/auth/password/reset').send({ token: 'not-a-real-token', password: 'supersecret3' }).expect(400);

    const written = await rows({ entityType: 'account' });
    expect(written.map((row) => [row.action, row.userId])).toEqual([['register', null], ['login', signedIn.body.data.user.id]]);
    expect(written[0].newValues).toEqual({ email: 'joiner.audit@example.com', password: '[removed]', firstName: 'J', lastName: 'Oiner' });
    expect(JSON.stringify(await rows())).not.toMatch(/supersecret/);
  });

  it('never fails the request when the row cannot be written', async () => {
    const create = jest.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('audit table is down'));
    const created = await send('manager', 'post', '/funds', fundBody('AUD4')).expect(201);
    await auditWritesSettled();
    expect(create).toHaveBeenCalledTimes(1);
    create.mockRestore();
    expect(await Fund.findByPk(created.body.data.id)).not.toBeNull();
    expect(await rows({ entityType: 'fund', entityId: created.body.data.id })).toEqual([]);
  });

  it('is searched by user, record and date by managers and administrators', async () => {
    await send('admin', 'patch', `/funds/${fundId}`, { name: 'Renamed again' }).expect(200);
    await auditWritesSettled();
    await send('analyst', 'get', '/audit-log').expect(403);
    await send('viewer', 'get', '/audit-log').expect(403);

    const all = await send('manager', 'get', '/audit-log').expect(200);
    expect(all.body.pagination.total).toBe(all.body.data.length);
    expect(all.body.entityTypes).toEqual(expect.arrayContaining(['account', 'fund']));
    expect(all.body.data[0]).toMatchObject({
      action: 'update', entityType: 'fund', entityId: fundId,
      user: { id: ids.admin, email: 'admin.audit@example.com', firstName: 'admin', lastName: 'User' },
    });

    const byUser = await send('admin', 'get', `/audit-log?userId=${ids.admin}`).expect(200);
    expect(byUser.body.data.map((row: any) => row.userId)).toEqual([ids.admin]);
    const byRecord = await send('manager', 'get', `/audit-log?entityType=fund&entityId=${fundId}`).expect(200);
    expect(byRecord.body.data.map((row: any) => row.action)).toEqual(['update', 'update', 'create']);
    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    expect((await send('manager', 'get', `/audit-log?from=${tomorrow}`).expect(200)).body.data).toEqual([]);
    expect((await send('manager', 'get', `/audit-log?to=${tomorrow}&limit=1`).expect(200)).body).toMatchObject({
      data: [expect.any(Object)], pagination: { page: 1, limit: 1, total: all.body.pagination.total + 0 },
    });
    await send('manager', 'get', '/audit-log?from=yesterday').expect(400);
  });

  it('gives one record\'s history to whoever can read the record', async () => {
    const history = await send('viewer', 'get', `/audit-log/history/fund/${fundId}`).expect(200);
    expect(history.body.data.map((row: any) => [row.action, row.user.firstName])).toEqual([
      ['update', 'admin'], ['update', 'manager'], ['create', 'manager'],
    ]);
    await send('analyst', 'get', `/audit-log/history/user/${ids.admin}`).expect(403);
    await send('manager', 'get', `/audit-log/history/user/${ids.admin}`).expect(200);
  });
});

describe('input checks on funds and investors', () => {
  it('creates a fund from the fields it knows and refuses bad values', async () => {
    const created = await send('manager', 'post', '/funds', fundBody('CHK1', { id: 9000, createdAt: '2001-01-01', nonsense: true })).expect(201);
    expect(created.body.data.id).not.toBe(9000);
    expect(created.body.data).toMatchObject({ code: 'CHK1', currency: 'USD', status: 'fundraising' });
    expect(new Date(created.body.data.createdAt).getFullYear()).toBeGreaterThan(2001);

    const refused = await send('manager', 'post', '/funds', fundBody('CHK2', { managementFeeRate: '2.0', vintage: 'soon' })).expect(400);
    expect(refused.body.error).toContain('"managementFeeRate" must be a fraction between 0 and 1');
    expect(refused.body.error).toContain('"vintage" must be a number');
    expect(await Fund.findOne({ where: { code: 'CHK2' } })).toBeNull();
  });

  it('strips unknown fields from a fund update and checks the rest', async () => {
    const fund: any = await Fund.findOne({ where: { code: 'CHK1' } });
    const path = `/funds/${fund.id}`;
    const reply = await send('manager', 'patch', path, {
      name: 'Checked', hardCap: '750000', id: 9001, createdAt: '2001-01-01', isAdmin: true,
    }).expect(200);
    expect(reply.body.data).toMatchObject({ id: fund.id, name: 'Checked', hardCap: '750000.00' });
    await fund.reload();
    expect(fund.id).not.toBe(9001);
    expect(new Date(fund.createdAt).getFullYear()).toBeGreaterThan(2001);

    for (const [body, message] of [
      [{ status: 'liquidated' }, '"status" must be one of'],
      [{ type: 'umbrella' }, '"type" must be one of'],
      [{ targetSize: 'lots' }, '"targetSize" must be a plain amount'],
      [{ carriedInterestRate: '20' }, '"carriedInterestRate" must be a fraction between 0 and 1'],
      [{ vintage: 1492 }, '"vintage" must be greater than or equal to 1900'],
      [{ currency: 'DOLLARS' }, '"currency" length must be 3'],
    ] as Array<[object, string]>) {
      const refused = await send('manager', 'patch', path, body).expect(400);
      expect(refused.body.error).toContain(message);
    }
    expect(((await fund.reload()) as any).name).toBe('Checked');
    await send('manager', 'patch', `${path}/status`, { status: 'liquidated' }).expect(400);
    await send('manager', 'patch', `${path}/status`, { status: 'investing' }).expect(200);
  });

  it('does the same for investors, where null clears an optional field', async () => {
    const created = await send('analyst', 'post', '/investors', {
      name: 'Inv', legalName: 'Inv LLC', type: 'institution', domicile: 'US', city: 'Boston', id: 7000, nonsense: 1,
    }).expect(201);
    const id = created.body.data.id;
    expect(id).not.toBe(7000);
    await send('analyst', 'post', '/investors', { name: 'Bad', legalName: 'Bad', type: 'alien', domicile: 'USA' }).expect(400);

    const edited = await send('analyst', 'patch', `/investors/${id}`, { city: null, primaryEmail: 'ir@inv.example.com', id: 7001, createdAt: '2001-01-01' }).expect(200);
    expect(edited.body.data).toMatchObject({ id, city: null, primaryEmail: 'ir@inv.example.com' });
    expect(new Date(((await InvestorEntity.findByPk(id)) as any).createdAt).getFullYear()).toBeGreaterThan(2001);
    const refused = await send('analyst', 'patch', `/investors/${id}`, { primaryEmail: 'not-an-email', type: 'alien' }).expect(400);
    expect(refused.body.error).toContain('"primaryEmail" must be a valid email');
    await send('manager', 'patch', `/investors/${id}/kyc-status`, { kycStatus: 'maybe' }).expect(400);
  });
});

describe('user preferences', () => {
  it('start at the defaults and keep what each user saves', async () => {
    const first = await send('viewer', 'get', '/configuration/preferences').expect(200);
    expect(first.body.data.values).toEqual({ dateFormat: 'medium', rowsPerPage: 25 });
    expect(first.body.data.definitions.map((item: any) => item.key)).toEqual(['dateFormat', 'rowsPerPage']);

    const saved = await send('viewer', 'put', '/configuration/preferences', { values: { dateFormat: 'iso', rowsPerPage: 50 } }).expect(200);
    expect(saved.body.data.values).toEqual({ dateFormat: 'iso', rowsPerPage: 50 });
    await send('viewer', 'put', '/configuration/preferences', { values: { rowsPerPage: 10 } }).expect(200);
    expect((await send('viewer', 'get', '/configuration/preferences').expect(200)).body.data.values).toEqual({ dateFormat: 'iso', rowsPerPage: 10 });
    expect((await send('analyst', 'get', '/configuration/preferences').expect(200)).body.data.values).toEqual({ dateFormat: 'medium', rowsPerPage: 25 });
  });

  it('refuse a value that is not offered or a preference that does not exist', async () => {
    await send('analyst', 'put', '/configuration/preferences', { values: { rowsPerPage: 7 } }).expect(400);
    await send('analyst', 'put', '/configuration/preferences', { values: { dateFormat: 5 } }).expect(400);
    await send('analyst', 'put', '/configuration/preferences', { values: { theme: 'dark' } }).expect(404);
    await send('analyst', 'put', '/configuration/preferences', { dateFormat: 'iso' }).expect(400);
  });
});
