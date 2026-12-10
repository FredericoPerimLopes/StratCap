import request from 'supertest';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { CapitalActivity, Commitment, Fund, FundFamily, InvestorClass, InvestorEntity, User, WaterfallCalculation } from '../src/models';
import { JournalEntry } from '../src/models/JournalEntry';

const SETTING = '/configuration/system/approvals.requireSecondApprover';
const bearer: Record<string, string> = {};
const ids: Record<string, number> = {};
let fundId: number;
let investorId: number;
let commitmentId: number;
let calls = 0;

const send = (role: string, method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) =>
  request(app)[method](`/api${path}`).set('Authorization', bearer[role]).send(body);

const newCall = async (role: string): Promise<number> => {
  const reply = await send(role, 'post', '/capital-activities/capital-calls', {
    fundId, eventNumber: `CC-${++calls}`, eventDate: '2024-02-01', dueDate: '2024-03-01',
    description: 'Call', totalAmount: '1000.00', allocationMethod: 'pro_rata',
  });
  expect([reply.status, reply.body.error ?? reply.body.errors]).toEqual([201, undefined]);
  return reply.body.capitalActivity.id;
};

beforeAll(async () => {
  for (const [name, role] of [['admin', 'admin'], ['manager', 'manager'], ['second', 'manager'], ['analyst', 'analyst'], ['viewer', 'viewer']]) {
    const user: any = await User.create({
      email: `${name}.roles@example.com`, password: 'password123', firstName: name, lastName: 'User', role,
    } as any);
    bearer[name] = `Bearer ${generateToken(user)}`;
    ids[name] = user.id;
  }
  const family: any = await FundFamily.create({ name: 'F', code: 'ROL', managementCompany: 'M' } as any);
  const fund: any = await Fund.create({
    fundFamilyId: family.id, name: 'Fund', code: 'ROL1', type: 'master', vintage: 2024, targetSize: '1000000',
    managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD',
  } as any);
  fundId = fund.id;
  const investorClass: any = await InvestorClass.create({
    fundId, name: 'A', code: 'A', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08',
  } as any);
  const investor: any = await InvestorEntity.create({ name: 'I', legalName: 'I', type: 'institution', domicile: 'US' } as any);
  investorId = investor.id;
  const commitment: any = await Commitment.create({
    fundId, investorEntityId: investor.id, investorClassId: investorClass.id,
    commitmentAmount: '100000', unfundedCommitment: '100000', commitmentDate: new Date('2024-01-01'), status: 'active',
  } as any);
  commitmentId = commitment.id;
});

describe('what an analyst may not do and a manager may', () => {
  // A manager's request gets past the role check: whatever answers is the handler (200, 400, 404), never 403.
  it.each([
    ['post', '/capital-activities/999999/approve'],
    ['put', '/capital-activities/999999/approve'],
    ['put', '/capital-activities/999999/cancel'],
    ['post', '/capital-activities/999999/complete'],
    ['delete', '/capital-activities/999999'],
    ['post', '/fees/calculations/999999/post'],
    ['post', '/fees/calculations/999999/reverse'],
    ['post', '/fees/offsets/999999/approve'],
    ['post', '/waterfall/999999/approve'],
    ['put', '/waterfall/distribution/999999/status'],
    ['patch', '/commitments/999999/status'],
    ['delete', '/funds/999999'],
    ['patch', '/funds/999999/status'],
    ['delete', '/investors/999999'],
    ['patch', '/investors/999999/kyc-status'],
    ['patch', '/investors/999999/aml-status'],
    ['delete', '/fund-families/999999'],
    ['delete', '/investments/999999'],
    ['post', '/transactions/999999/reverse'],
    ['post', '/general-ledger/journal-entries/999999/post'],
    ['delete', '/general-ledger/journal-entries/999999'],
    ['post', '/fees/calculations/999999/mark-paid'],
    ['delete', '/closings/999999'],
    ['post', '/closings/999999/finalize'],
    ['post', '/closings/999999/reopen'],
    ['post', '/investor-transfers/999999/approve'],
    ['post', '/investor-transfers/999999/complete'],
    ['post', '/investor-transfers/999999/cancel'],
    ['post', '/credit-facilities/999999/terminate'],
    ['post', '/credit-facilities/drawdowns/999999/approve'],
    // No such route: the floor under the per-route checks still refuses the verb.
    ['post', '/anything-new/999999/approve'],
    ['post', '/anything-new/999999/mark-paid'],
    ['delete', '/anything-new/999999'],
  ] as Array<['post' | 'put' | 'patch' | 'delete', string]>)('%s %s', async (method, path) => {
    const refused = await send('analyst', method, path, {});
    expect(refused.status).toBe(403);
    const allowed = await send('manager', method, path, {});
    expect(allowed.status).not.toBe(403);
    expect(allowed.status).not.toBe(401);
  });

  it('keeps users and system settings for administrators', async () => {
    for (const role of ['analyst', 'manager']) {
      await send(role, 'get', '/admin/users').expect(403);
      await send(role, 'post', `/admin/users/${ids.viewer}/disable`).expect(403);
      await send(role, 'put', SETTING, { value: true }).expect(403);
      await send(role, 'post', '/fund-families/1/users', { userId: ids.viewer }).expect(403);
    }
    await send('admin', 'get', '/admin/users').expect(200);
  });

  it('lets an analyst draft a capital call, which only a manager can approve, cancel or delete', async () => {
    const id = await newCall('analyst');
    const stored: any = await CapitalActivity.findByPk(id);
    expect(stored.status).toBe('draft');
    expect(stored.createdBy).toBe(ids.analyst);

    const refused = await send('analyst', 'post', `/capital-activities/${id}/approve`).expect(403);
    expect(refused.body.error).toBe('Only a manager or a more senior role can do this');
    await send('analyst', 'delete', `/capital-activities/${id}`).expect(403);
    await send('viewer', 'post', `/capital-activities/${id}/approve`).expect(403);

    await send('manager', 'post', `/capital-activities/${id}/approve`).expect(200);
    await stored.reload();
    expect(stored).toMatchObject({ status: 'approved', createdBy: ids.analyst, approvedBy: ids.manager });
    await send('analyst', 'put', `/capital-activities/${id}/cancel`).expect(403);
    await send('manager', 'put', `/capital-activities/${id}/cancel`).expect(200);
  });

  it('lets an analyst draft a journal entry, which only a manager can post or delete', async () => {
    await send('analyst', 'post', '/general-ledger/accounts/setup', { fundId }).expect(403);
    await send('manager', 'post', '/general-ledger/accounts/setup', { fundId }).expect(200);
    const accounts = (await send('analyst', 'get', `/general-ledger/accounts?fundId=${fundId}`).expect(200)).body.data;
    const entry = {
      fundId, entryDate: '2024-03-31', description: 'Accrue audit fee',
      lineItems: [{ glAccountId: accounts[0].id, debitAmount: '250.00' }, { glAccountId: accounts[1].id, creditAmount: '250.00' }],
    };
    const inOneStep = await send('analyst', 'post', '/general-ledger/journal-entries', { ...entry, post: true }).expect(403);
    expect(inOneStep.body.error).toBe('Only a manager or a more senior role can do this');
    await send('viewer', 'post', '/general-ledger/journal-entries', entry).expect(403);

    const draft = await send('analyst', 'post', '/general-ledger/journal-entries', entry).expect(201);
    const id = draft.body.data.id;
    expect(draft.body.data).toMatchObject({ status: 'draft', createdBy: ids.analyst });
    await send('analyst', 'patch', `/general-ledger/journal-entries/${id}`, { ...entry, description: 'Accrue audit fee, Q1' }).expect(200);
    await send('analyst', 'post', `/general-ledger/journal-entries/${id}/post`).expect(403);
    await send('analyst', 'delete', `/general-ledger/journal-entries/${id}`).expect(403);

    await send('manager', 'post', `/general-ledger/journal-entries/${id}/post`).expect(200);
    expect((await JournalEntry.findByPk(id)) as any).toMatchObject({ status: 'posted', createdBy: ids.analyst, postedBy: ids.manager });
  });

  it('lets an analyst edit a record but not decide its status', async () => {
    await send('analyst', 'patch', `/investors/${investorId}`, { notes: 'Called twice', kycStatus: 'pending' }).expect(200);
    const kyc = await send('analyst', 'patch', `/investors/${investorId}`, { kycStatus: 'approved' }).expect(403);
    expect(kyc.body.error).toBe('Only a manager or a more senior role can change kycStatus');
    await send('manager', 'patch', `/investors/${investorId}`, { kycStatus: 'approved' }).expect(200);

    await send('analyst', 'patch', `/funds/${fundId}`, { name: 'Fund One', status: 'fundraising' }).expect(200);
    await send('analyst', 'patch', `/funds/${fundId}`, { status: 'closed' }).expect(403);
    expect(((await Fund.findByPk(fundId)) as any).status).toBe('fundraising');

    await send('analyst', 'patch', `/commitments/${commitmentId}`, { notes: 'Side letter pending', status: 'active' }).expect(200);
    await send('analyst', 'patch', `/commitments/${commitmentId}`, { status: 'suspended' }).expect(403);
    await send('analyst', 'patch', `/commitments/${commitmentId}/status`, { status: 'suspended' }).expect(403);
    await send('manager', 'patch', `/commitments/${commitmentId}/status`, { status: 'suspended', reason: 'Dispute' }).expect(200);
    await send('manager', 'patch', `/commitments/${commitmentId}/status`, { status: 'active' }).expect(200);
  });
});

describe('requiring a second approver', () => {
  const turn = (value: boolean) => send('admin', 'put', SETTING, { value }).expect(200);
  const secondApproverMessage = /^A second approver is required: you created this /;

  afterAll(() => turn(false));

  it('is off by default, so one person can create and approve', async () => {
    const settings = await send('analyst', 'get', '/configuration/system').expect(200);
    expect(settings.body.data).toEqual([expect.objectContaining({
      key: 'approvals.requireSecondApprover', label: 'Require a second approver', value: false, defaultValue: false,
    })]);
    const id = await newCall('manager');
    await send('manager', 'post', `/capital-activities/${id}/approve`).expect(200);
    expect((await CapitalActivity.findByPk(id)) as any).toMatchObject({ createdBy: ids.manager, approvedBy: ids.manager });
  });

  it('is switched on by an administrator with a true or false value', async () => {
    await send('admin', 'put', SETTING, { value: 'yes' }).expect(400);
    await send('admin', 'put', SETTING, {}).expect(400);
    await send('admin', 'put', '/configuration/system/no.such.setting', { value: true }).expect(404);
    const reply = await turn(true);
    expect(reply.body.data).toMatchObject({ value: true, updatedBy: expect.objectContaining({ id: ids.admin }) });
  });

  it('then refuses the creator of a capital call, administrators included, and takes another manager', async () => {
    const id = await newCall('manager');
    const refused = await send('manager', 'post', `/capital-activities/${id}/approve`).expect(403);
    expect(refused.body.error).toBe(
      'A second approver is required: you created this capital activity, so another manager or administrator must approve it'
    );
    await send('manager', 'put', `/capital-activities/${id}/approve`).expect(403);
    expect(((await CapitalActivity.findByPk(id)) as any).status).toBe('draft');

    const own = await newCall('admin');
    await send('admin', 'post', `/capital-activities/${own}/approve`).expect(403);

    await send('second', 'post', `/capital-activities/${id}/approve`).expect(200);
    expect((await CapitalActivity.findByPk(id)) as any).toMatchObject({
      status: 'approved', createdBy: ids.manager, approvedBy: ids.second,
    });
  });

  it('holds for distributions, waterfall calculations and journal entries', async () => {
    const distribution: any = await CapitalActivity.create({
      fundId, eventType: 'distribution', eventNumber: 'D-1', eventDate: new Date('2024-06-01'),
      description: 'Distribution', totalAmount: '500', metadata: { createdBy: ids.manager },
    } as any);
    expect(distribution.createdBy).toBe(ids.manager);
    const calculation: any = await WaterfallCalculation.create({
      fundId, calculationType: 'distribution', calculationDate: new Date('2024-06-01'), totalDistribution: '500',
      totalDistributed: '500', returnOfCapital: '0', capitalGains: '0', preferredReturnAccrued: '0', preferredReturnPaid: '0',
      catchUpAmount: '0', carriedInterestAmount: '0', cumulativeDistributions: '0',
      cumulativeReturned: '0', remainingCapital: '0', status: 'calculated', tierResults: {}, allocationResults: {},
      auditTrail: {}, calculationInputs: {}, createdBy: ids.manager,
    } as any);
    const entry: any = await JournalEntry.create({
      entryNumber: 'JE-ROLES-1', entryDate: new Date('2024-06-01'), description: 'Accrual', sourceType: 'manual',
      status: 'draft', totalDebitAmount: '10', totalCreditAmount: '10', fundId, createdBy: ids.manager,
    } as any);

    const paths = [
      `/capital-activities/${distribution.id}/approve`,
      `/waterfall/${calculation.id}/approve`,
      `/general-ledger/journal-entries/${entry.id}/post`,
    ];
    for (const path of paths) {
      const own = await send('manager', 'post', path);
      expect([path, own.status]).toEqual([path, 403]);
      expect(own.body.error).toMatch(secondApproverMessage);
      const other = await send('second', 'post', path);
      expect([path, other.status === 403 ? other.body.error : 'past the check']).toEqual([path, 'past the check']);
    }

    const posted = await send('manager', 'post', '/general-ledger/journal-entries', {
      fundId, entryDate: '2024-06-01', description: 'One step', post: true,
      lineItems: [{ glAccountId: 1, debitAmount: '5' }, { glAccountId: 2, creditAmount: '5' }],
    }).expect(403);
    expect(posted.body.error).toMatch(/save the entry as a draft/);
  });

  it('stops applying when switched off again', async () => {
    await turn(false);
    const id = await newCall('manager');
    await send('manager', 'post', `/capital-activities/${id}/approve`).expect(200);
  });
});
