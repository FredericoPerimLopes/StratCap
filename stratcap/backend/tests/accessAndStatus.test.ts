import request from 'supertest';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { CapitalActivity, Commitment, Fund, FundFamily, InvestorClass, InvestorEntity, User } from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';

const bearer: Record<string, string> = {};
let fundId: number;
let owner: { commitmentId: number; fundId: number; investorEntityId: number; investorClassId: number };

beforeAll(async () => {
  for (const role of ['admin', 'viewer'] as const) {
    const user: any = await User.create({
      email: `${role}@access.test`, password: 'password123', firstName: role, lastName: 'User', role,
    } as any);
    bearer[role] = `Bearer ${generateToken(user)}`;
  }
  const family: any = await FundFamily.create({ name: 'F', code: 'ACC', managementCompany: 'M' } as any);
  const fund: any = await Fund.create({
    fundFamilyId: family.id, name: 'Fund', code: 'ACC1', type: 'master', vintage: 2024, targetSize: '1000000',
    managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD',
  } as any);
  fundId = fund.id;
  const investorClass: any = await InvestorClass.create({
    fundId, name: 'A', code: 'A', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08',
  } as any);
  const investor: any = await InvestorEntity.create({ name: 'I', legalName: 'I', type: 'institution', domicile: 'US' } as any);
  const commitment: any = await Commitment.create({
    fundId, investorEntityId: investor.id, investorClassId: investorClass.id,
    commitmentAmount: '100000', commitmentDate: new Date('2024-01-01'),
  } as any);
  owner = { commitmentId: commitment.id, fundId, investorEntityId: investor.id, investorClassId: investorClass.id };
});

describe('who may call the API', () => {
  it.each([
    '/api/funds', '/api/investors', '/api/commitments', '/api/capital-activities',
    '/api/fund-families', '/api/waterfall/1', '/api/fees/funds/1',
  ])('refuses %s without a sign-in', async (path) => {
    await request(app).get(path).expect(401);
  });

  it('lets a viewer read but not write', async () => {
    await request(app).get('/api/funds').set('Authorization', bearer.viewer).expect(200);
    await request(app).post('/api/waterfall/calculate').set('Authorization', bearer.viewer).send({}).expect(403);
    await request(app).post('/api/waterfall/1/approve').set('Authorization', bearer.viewer).expect(403);
  });

  it('does not let a registration choose its role', async () => {
    const body = { email: 'new@example.com', password: 'password123', firstName: 'N', lastName: 'U' };
    const refused = await request(app).post('/api/auth/register').send({ ...body, role: 'admin' }).expect(400);
    expect(refused.body.error).toBe('role cannot be chosen when registering');
    await request(app).post('/api/auth/register').send(body).expect(201);
    expect(((await User.findOne({ where: { email: body.email } })) as any).role).toBe('viewer');
  });
});

describe('capital call status', () => {
  const call = async (eventNumber: string) => {
    const activity: any = await CapitalActivity.create({
      fundId, eventType: 'capital_call', eventNumber, eventDate: new Date('2024-02-01'),
      description: 'call', totalAmount: '1000', baseAmount: '1000', status: 'approved',
    } as any);
    const allocation: any = await CapitalAllocation.create({
      ...owner, capitalActivityId: activity.id, allocationAmount: '1000', status: 'notified',
      percentageOfCommitment: '1', percentageOfTotal: '1', allocationDate: new Date('2024-02-01'),
      dueDate: new Date('2024-03-01'),
    } as any);
    return { activity, allocation };
  };
  const send = (method: 'put' | 'post', path: string, body: object = {}) =>
    request(app)[method](`/api${path}`).set('Authorization', bearer.admin).send(body);
  const pay = (id: number, paidAmount: string) =>
    send('put', `/capital-allocations/${id}/payment`, { paidAmount, paidDate: '2024-02-15' });

  it('completes only when everything is paid, and cannot be set by editing', async () => {
    const { activity, allocation } = await call('CC-COMPLETE');
    const path = `/capital-activities/${activity.id}`;
    await send('put', path, { status: 'completed' }).expect(400);
    await send('post', `${path}/complete`).expect(400);
    await pay(allocation.id, '400').expect(200);
    await send('post', `${path}/complete`).expect(400);
    await send('put', `${path}/cancel`).expect(400);
    await pay(allocation.id, '1000').expect(200);
    await send('post', `${path}/complete`).expect(200);
    expect(((await activity.reload()) as any).status).toBe('completed');
  });

  it('cancels an unpaid call as a whole and then takes no payment', async () => {
    const { activity, allocation } = await call('CC-CANCEL');
    await send('put', `/capital-activities/${activity.id}/cancel`).expect(200);
    expect(((await activity.reload()) as any).status).toBe('cancelled');
    expect(((await allocation.reload()) as any).status).toBe('waived');
    await pay(allocation.id, '1000').expect(400);
  });

  it('deletes only an activity that never took effect', async () => {
    const { activity, allocation } = await call('CC-DELETE');
    const path = `/api/capital-activities/${activity.id}`;
    const remove = () => request(app).delete(path).set('Authorization', bearer.admin);
    await request(app).delete(path).set('Authorization', bearer.viewer).expect(403);
    await remove().expect(400); // approved
    await send('put', `/capital-activities/${activity.id}/cancel`).expect(200);
    await remove().expect(200);
    expect(await CapitalActivity.findByPk(activity.id)).toBeNull();
    expect(await CapitalAllocation.findByPk(allocation.id)).toBeNull();
    await remove().expect(404);
  });
});

describe('entity directory', () => {
  it('totals each investor across funds', async () => {
    const reply = await request(app).get('/api/global-entities/directory').set('Authorization', bearer.viewer).expect(200);
    expect(reply.body.data).toEqual([
      expect.objectContaining({
        name: 'I',
        entityType: 'institution',
        relationshipSummary: expect.objectContaining({ totalCommitments: '100000.00', activeFunds: expect.any(Number) }),
      }),
    ]);
  });
});
