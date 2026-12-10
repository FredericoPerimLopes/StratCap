import request from 'supertest';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { CapitalActivity, Commitment, Fund, FundFamily, InvestorClass, InvestorEntity, User } from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';

const bearer: Record<string, string> = {};
let familyId: number;
let investors: number[];
let fundId: number; // hard cap 1,000,000
let classA: number; // min 50,000, max 600,000
let classB: number;

const send = (method: 'post' | 'patch' | 'get' | 'put', path: string, body?: object, role = 'admin') =>
  request(app)[method](`/api${path}`).set('Authorization', bearer[role]).send(body);

const newFund = async (code: string, extra: object = {}): Promise<number> =>
  ((await Fund.create({
    fundFamilyId: familyId, name: `Fund ${code}`, code, type: 'master', vintage: 2024, targetSize: '500000',
    managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD', ...extra,
  } as any)) as any).id;

const newClass = async (fund: number, code: string, extra: object = {}): Promise<number> =>
  ((await InvestorClass.create({
    fundId: fund, name: code, code, managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', ...extra,
  } as any)) as any).id;

const commit = (body: object) =>
  send('post', '/commitments', { fundId, investorClassId: classA, commitmentDate: '2024-01-15', ...body });

const refused = async (pending: request.Test, message: string | RegExp, status = 400) => {
  const reply = await pending.expect(status);
  expect(reply.body.error).toMatch(message);
};

beforeAll(async () => {
  for (const role of ['admin', 'viewer'] as const) {
    const user: any = await User.create({
      email: `${role}@commitments.test`, password: 'password123', firstName: role, lastName: 'User', role,
    } as any);
    bearer[role] = `Bearer ${generateToken(user)}`;
  }
  familyId = ((await FundFamily.create({ name: 'F', code: 'CMT', managementCompany: 'M' } as any)) as any).id;
  fundId = await newFund('CAP', { hardCap: '1000000' });
  classA = await newClass(fundId, 'A', { minCommitment: '50000', maxCommitment: '600000' });
  classB = await newClass(fundId, 'B');
  investors = [];
  for (const name of ['One', 'Two', 'Three', 'Four']) {
    const investor: any = await InvestorEntity.create({ name, legalName: name, type: 'institution', domicile: 'US' } as any);
    investors.push(investor.id);
  }
});

describe('creating a commitment', () => {
  it('records the commitment as active and wholly unfunded, taking only the fields it knows', async () => {
    const reply = await commit({
      investorEntityId: investors[0], commitmentAmount: '400000', capitalCalled: '999', status: 'terminated', id: 9000,
    }).expect(201);
    expect(reply.body.data).toMatchObject({
      fundId, investorEntityId: investors[0], investorClassId: classA, status: 'active',
      commitmentAmount: '400000.00', unfundedCommitment: '400000.00', capitalCalled: '0.00',
      fund: { code: 'CAP' }, investorEntity: { name: 'One' }, investorClass: { code: 'A' },
    });
    expect(reply.body.data.id).not.toBe(9000);

    const list = await send('get', `/commitments?fundId=${fundId}`).expect(200);
    expect(list.body.data.commitments).toEqual([expect.objectContaining({ id: reply.body.data.id, calledAmount: '0.00' })]);
  });

  it('refuses an amount that is not a positive figure in whole cents', async () => {
    const body = { investorEntityId: investors[1] };
    await refused(commit({ ...body, commitmentAmount: '0' }), 'Commitment amount must be greater than zero');
    await refused(commit({ ...body, commitmentAmount: '0.00' }), 'Commitment amount must be greater than zero');
    for (const commitmentAmount of ['-100000', '1e6', '100000.999', 'lots']) {
      await refused(commit({ ...body, commitmentAmount }), /commitmentAmount must be a plain amount/);
    }
    await refused(commit(body), '"commitmentAmount" is required');
    expect(await Commitment.count({ where: { investorEntityId: investors[1] } })).toBe(0);
  });

  it('refuses a fund, investor or class that does not fit', async () => {
    const body = { investorEntityId: investors[1], commitmentAmount: '100000' };
    await refused(commit({ ...body, fundId: 99999 }), 'Fund not found', 404);
    await refused(commit({ ...body, investorEntityId: 99999 }), 'Investor not found', 404);
    const elsewhere = await newClass(await newFund('OTHER'), 'X');
    await refused(commit({ ...body, investorClassId: elsewhere }), 'Investor class not found for this fund', 404);
    await refused(commit({ ...body, closingId: 99999 }), 'Closing not found for this fund');
  });

  it('refuses a closed fund', async () => {
    const closed = await newFund('SHUT', { status: 'closed' });
    await refused(
      commit({ fundId: closed, investorClassId: await newClass(closed, 'A'), investorEntityId: investors[1], commitmentAmount: '100000' }),
      'Fund SHUT is closed and takes no new commitments'
    );
  });

  it('refuses a second open commitment for the same investor, fund and class', async () => {
    await refused(
      commit({ investorEntityId: investors[0], commitmentAmount: '100000' }),
      'This investor already has a commitment to this fund in class A (400,000.00, active). Change that commitment instead of adding another.'
    );
    // Another class is another commitment.
    await commit({ investorEntityId: investors[0], investorClassId: classB, commitmentAmount: '100000' }).expect(201);
  });

  it('holds the amount within the class minimum and maximum', async () => {
    const body = { investorEntityId: investors[1] };
    await refused(commit({ ...body, commitmentAmount: '49999.99' }), 'Commitment of 49,999.99 is below the minimum of 50,000.00 for class A');
    await refused(commit({ ...body, commitmentAmount: '600000.01' }), 'Commitment of 600,000.01 is above the maximum of 600,000.00 for class A');
  });

  it('holds the fund under its hard cap, and lets it pass its target size', async () => {
    // 400,000 + 100,000 are committed against a cap of 1,000,000.
    await refused(
      commit({ investorEntityId: investors[1], commitmentAmount: '500000.01' }),
      'Commitment of 500,000.01 would take Fund CAP to 1,000,000.01, above its hard cap of 1,000,000.00. 500,000.00 is still open.'
    );
    await commit({ investorEntityId: investors[1], commitmentAmount: '500000' }).expect(201);

    const uncapped = await newFund('TARGET', { targetSize: '1000' });
    const reply = await commit({ fundId: uncapped, investorClassId: await newClass(uncapped, 'A'), investorEntityId: investors[1], commitmentAmount: '750000' });
    expect(reply.status).toBe(201);
  });

  it('uses the default class when none is named', async () => {
    const body = { investorClassId: undefined, investorEntityId: investors[2], commitmentAmount: '100000' };

    const bare = await newFund('BARE', { managementFeeRate: '0.015' });
    const first = await commit({ ...body, fundId: bare }).expect(201);
    expect(first.body.data.investorClass).toMatchObject({ name: 'Standard', code: 'STD', isDefault: true, managementFeeRate: '0.0150' });
    const second = await commit({ ...body, fundId: bare, investorEntityId: investors[3] }).expect(201);
    expect(second.body.data.investorClassId).toBe(first.body.data.investorClassId);

    const two = await newFund('TWO');
    await newClass(two, 'A');
    await newClass(two, 'B');
    await refused(commit({ ...body, fundId: two }), 'Fund TWO has 2 investor classes and none is the default. Choose the class for this commitment.');
    const preferred = await newClass(two, 'C', { isDefault: true });
    expect((await commit({ ...body, fundId: two }).expect(201)).body.data.investorClassId).toBe(preferred);
  });

  it('is closed to viewers', async () => {
    await send('post', '/commitments', { fundId, investorEntityId: investors[3], commitmentAmount: '100000', commitmentDate: '2024-01-15' }, 'viewer').expect(403);
    await send('get', `/commitments?fundId=${fundId}`, undefined, 'viewer').expect(200);
  });
});

describe('changing a commitment', () => {
  let own: any; // investor One, class A, 400,000; the fund is full at 1,000,000
  const patch = (body: object, role = 'admin') => send('patch', `/commitments/${own.id}`, body, role);

  beforeAll(async () => {
    own = await Commitment.findOne({ where: { fundId, investorEntityId: investors[0], investorClassId: classA } });
  });

  it('changes the amount and keeps the unfunded balance in step', async () => {
    const reply = await patch({ commitmentAmount: '300000', notes: 'Reduced by side letter', lastUpdated: '2001-01-01' }).expect(200);
    expect(reply.body.data).toMatchObject({ commitmentAmount: '300000.00', unfundedCommitment: '300000.00', notes: 'Reduced by side letter' });
    expect(new Date(reply.body.data.lastUpdated).getFullYear()).toBeGreaterThan(2001);
    await refused(patch({}), /^Nothing to change/);
    await refused(patch({ fundId }), /^Nothing to change/);
    // The values it already has are accepted and write nothing.
    const same = await patch({ status: 'active', commitmentAmount: '300000.00' }).expect(200);
    expect(same.body.data.updatedAt).toBe(reply.body.data.updatedAt);
  });

  it('refuses a move to another fund, investor or class, and edits to calculated figures', async () => {
    const other = await newFund('MOVE');
    await refused(patch({ fundId: other }), 'The fund of a commitment cannot be changed. Terminate this commitment and create a new one instead.');
    await refused(patch({ investorEntityId: investors[3] }), /^The investor of a commitment cannot be changed/);
    await refused(patch({ investorClassId: classB }), /^The investor class of a commitment cannot be changed/);
    await refused(patch({ capitalCalled: '5' }), 'capitalCalled cannot be edited: it follows capital calls and distributions');
    await refused(patch({ unfundedCommitment: '5' }), /^unfundedCommitment cannot be edited/);
    await refused(patch({ commitmentAmount: '-1' }), /commitmentAmount must be a plain amount/);
    await refused(patch({ commitmentAmount: '0' }), 'Commitment amount must be greater than zero');
    await refused(patch({ status: 'done' }), /"status" must be one of/);
    // The record sent back whole, with nothing moved, is fine.
    await patch({ fundId, investorEntityId: investors[0], investorClassId: classA, notes: 'Same parties' }).expect(200);
    await patch({ notes: 'x' }, 'viewer').expect(403);
    await refused(send('patch', '/commitments/99999', { notes: 'x' }), 'Commitment not found', 404);
  });

  it('applies the class limits and the hard cap to a new amount', async () => {
    await refused(patch({ commitmentAmount: '40000' }), /is below the minimum of 50,000.00 for class A/);
    // The others hold 600,000 of the 1,000,000 cap.
    await refused(patch({ commitmentAmount: '400000.01' }), /above its hard cap of 1,000,000.00. 400,000.00 is still open/);
    await patch({ commitmentAmount: '400000' }).expect(200);
  });

  it('refuses an amount below the capital already called', async () => {
    const activity: any = await CapitalActivity.create({
      fundId, eventType: 'capital_call', eventNumber: 'CC-1', eventDate: new Date('2024-02-01'),
      description: 'call', totalAmount: '100000', baseAmount: '100000', status: 'approved',
    } as any);
    const allocation: any = await CapitalAllocation.create({
      capitalActivityId: activity.id, commitmentId: own.id, fundId, investorEntityId: investors[0], investorClassId: classA,
      allocationAmount: '100000', status: 'notified', percentageOfCommitment: '0.25', percentageOfTotal: '1',
      allocationDate: new Date('2024-02-01'), dueDate: new Date('2024-03-01'),
    } as any);
    // 60,000 of the call is paid, written the way recording a payment leaves it.
    await allocation.update({ paidAmount: '60000', status: 'partial' });
    await Commitment.update({ capitalCalled: '60000', unfundedCommitment: '340000' }, { where: { id: own.id } });

    await refused(
      patch({ commitmentAmount: '99999.99' }),
      'Commitment cannot be lowered to 99,999.99: 100,000.00 of capital has already been called (60,000.00 paid in)'
    );
    const reply = await patch({ commitmentAmount: '100000' }).expect(200);
    expect(reply.body.data).toMatchObject({ commitmentAmount: '100000.00', capitalCalled: '60000.00', unfundedCommitment: '40000.00' });

    const list = await send('get', `/commitments?fundId=${fundId}&investorEntityId=${investors[0]}`).expect(200);
    expect(list.body.data.commitments.find((c: any) => c.id === own.id)).toMatchObject({ calledAmount: '100000.00', capitalCalled: '60000.00' });
  });

  it('changes status, and checks a reopened commitment like a new one', async () => {
    const status = (body: object) => send('patch', `/commitments/${own.id}/status`, body);
    await refused(status({ status: 'done' }), /"status" must be one of/);
    await refused(status({}), '"status" is required');
    await send('patch', `/commitments/${own.id}/status`, { status: 'suspended' }, 'viewer').expect(403);

    // The open partial allocation from CC-1 blocks termination until settled (409).
    await refused(status({ status: 'terminated', reason: 'Too early' }), /unpaid allocation/, 409);
    await CapitalAllocation.update({ paidAmount: '100000', status: 'paid' }, { where: { commitmentId: own.id } });

    const ended = await status({ status: 'terminated', reason: 'Investor withdrew' }).expect(200);
    expect(ended.body.data.status).toBe('terminated');
    expect(ended.body.data.notes).toContain('Status change to terminated: Investor withdrew');

    // Terminated, it no longer blocks a new commitment from the same investor in the same class.
    const replacement = await commit({ investorEntityId: investors[0], commitmentAmount: '200000' }).expect(201);
    await refused(status({ status: 'active' }), 'This investor already has a commitment to this fund in class A (200,000.00, active)');

    // With the replacement gone the duplicate rule passes, and a full fund still stops the reopening.
    await send('patch', `/commitments/${replacement.body.data.id}/status`, { status: 'terminated' }).expect(200);
    const filler = await commit({ investorEntityId: investors[3], investorClassId: classB, commitmentAmount: '350000' }).expect(201);
    await refused(status({ status: 'active' }), /above its hard cap of 1,000,000.00. 50,000.00 is still open/);
    await send('patch', `/commitments/${filler.body.data.id}`, { status: 'terminated' }).expect(200);
    expect((await status({ status: 'active' }).expect(200)).body.data.status).toBe('active');
  });

  it('freezes the amount once the fund is closed', async () => {
    const fund = await newFund('LATER');
    const created = await commit({ fundId: fund, investorClassId: await newClass(fund, 'A'), investorEntityId: investors[0], commitmentAmount: '100000' }).expect(201);
    await Fund.update({ status: 'closed' }, { where: { id: fund } });
    const path = `/commitments/${created.body.data.id}`;
    await refused(send('patch', path, { commitmentAmount: '200000' }), 'Fund LATER is closed, so a commitment to it cannot be resized');
    await send('patch', path, { status: 'terminated', notes: 'Wound up' }).expect(200);
    await refused(send('patch', `${path}/status`, { status: 'active' }), 'Fund LATER is closed, so a commitment to it cannot be reopened');
  });
});

describe('commitment routes that used to fail', () => {
  it('answers /attention and /workflow/steps instead of reading them as an id', async () => {
    const attention = await send('get', `/commitments/attention?fundId=${fundId}`).expect(200);
    expect(Array.isArray(attention.body.data)).toBe(true);
    const steps = await send('get', '/commitments/workflow/steps').expect(200);
    expect(steps.body.data).toHaveLength(5);
  });

  it('runs the handlers that need the controller instance', async () => {
    const fund = await newFund('BOUND');
    const created = await commit({ fundId: fund, investorClassId: await newClass(fund, 'A'), investorEntityId: investors[0], commitmentAmount: '100000' }).expect(201);
    const path = `/commitments/${created.body.data.id}`;
    await send('get', `${path}/analytics`).expect(200);
  });

  it('offers safe single-commitment recalculation from allocations while keeping legacy bulk/side-letter routes unmounted', async () => {
    const fund = await newFund('NORECALC');
    const created = await commit({ fundId: fund, investorClassId: await newClass(fund, 'A'), investorEntityId: investors[0], commitmentAmount: '100000' }).expect(201);
    const recalc = await send('post', `/commitments/${created.body.data.id}/recalculate`, { reason: 'check' }).expect(200);
    expect(recalc.body.data).toMatchObject({ capitalCalled: '0.00', capitalReturned: '0.00', unfundedCommitment: '100000.00' });
    await send('post', `/commitments/fund/${fund}/bulk-recalculate`, {}).expect(404);
    await send('put', `/commitments/${created.body.data.id}/side-letter-terms`, {}).expect(404);
  });
});
