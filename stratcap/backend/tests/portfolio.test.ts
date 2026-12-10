import request from 'supertest';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { Fund, FundFamily, User } from '../src/models';

let auth: string;
let viewer: string;
let fundId: number;

beforeAll(async () => {
  const admin: any = await User.create({ email: 'pf-admin@example.com', password: 'password123', firstName: 'A', lastName: 'U', role: 'admin' } as any);
  const look: any = await User.create({ email: 'pf-viewer@example.com', password: 'password123', firstName: 'V', lastName: 'U', role: 'viewer' } as any);
  auth = `Bearer ${generateToken(admin)}`;
  viewer = `Bearer ${generateToken(look)}`;
  const family: any = await FundFamily.create({ name: 'F', code: 'PF', managementCompany: 'GP' } as any);
  const fund: any = await Fund.create({
    fundFamilyId: family.id, name: 'Portfolio fund', code: 'PF1', type: 'master', vintage: 2023, targetSize: '1000000',
    managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD',
  } as any);
  fundId = fund.id;
});

const api = (method: 'get' | 'post' | 'patch' | 'delete', path: string, who = auth) =>
  request(app)[method](`/api/investments${path}`).set('Authorization', who);
const portfolio = (asOf: string) => api('get', `/portfolio?fundId=${fundId}&asOf=${asOf}`);

describe('portfolio investments', () => {
  let alpha: number;
  let beta: number;

  it('records investments at cost', async () => {
    const a = await api('post', '/').send({
      fundId, name: 'Alpha Co', code: 'ALPHA', investmentType: 'equity', investmentDate: '2023-03-01', initialCost: '400000', bogus: 'x',
    }).expect(201);
    alpha = a.body.data.id;
    expect(a.body.data).toMatchObject({ initialCost: '400000.00', unrealizedValue: '400000.00', multiple: '1.0000', status: 'active' });
    expect(a.body.data.bogus).toBeUndefined();
    beta = (await api('post', '/').send({
      fundId, name: 'Beta Co', code: 'BETA', investmentType: 'debt', investmentDate: '2023-06-01', initialCost: '200000',
    }).expect(201)).body.data.id;
    await api('post', '/').send({
      fundId, name: 'Dup', code: 'ALPHA', investmentType: 'equity', investmentDate: '2023-06-01', initialCost: '1',
    }).expect(409);
    await api('post', '/').send({
      fundId, name: 'Free', code: 'FREE', investmentType: 'equity', investmentDate: '2023-06-01', initialCost: '0',
    }).expect(400);
  });

  it('values the portfolio on any date from the recorded events', async () => {
    await api('post', `/${alpha}/valuations`).send({ date: '2023-12-31', value: '600000', method: 'market multiple' }).expect(201);
    await api('post', `/${beta}/realizations`).send({ date: '2024-03-31', proceeds: '120000', remainingValue: '100000' }).expect(201);
    await api('post', `/${beta}/realizations`).send({ date: '2024-06-30', proceeds: '130000', remainingValue: '0' }).expect(201);

    const early = (await portfolio('2023-04-01').expect(200)).body.data;
    expect(early).toMatchObject({ cost: '400000.00', unrealized: '400000.00', realized: '0.00' });

    const yearEnd = (await portfolio('2023-12-31').expect(200)).body.data;
    expect(yearEnd).toMatchObject({ cost: '600000.00', unrealized: '800000.00', realized: '0.00', totalValue: '800000.00' });

    const later = (await portfolio('2024-12-31').expect(200)).body.data;
    expect(later).toMatchObject({ unrealized: '600000.00', realized: '250000.00', totalValue: '850000.00' });
    expect(later.investments.find((i: any) => i.code === 'BETA').status).toBe('fully_exited');

    const stored = (await api('get', `/${beta}`).expect(200)).body.data;
    expect(stored).toMatchObject({ status: 'fully_exited', realizedValue: '250000.00', unrealizedValue: '0.00', multiple: '1.2500' });
  });

  it('keeps the record consistent', async () => {
    const exited = await api('post', `/${beta}/valuations`).send({ date: '2024-12-31', value: '1' }).expect(409);
    expect(exited.body.error ?? exited.body.message).toMatch(/fully exited/);
    await api('post', `/${alpha}/valuations`).send({ date: '2023-06-30', value: '1' }).expect(409);
    await api('post', `/${alpha}/valuations`).send({ date: '2022-01-01', value: '1' }).expect(400);
    await api('patch', `/${alpha}`).send({ initialCost: '1' }).expect(409);
    await api('delete', `/${alpha}`).expect(409);
    await api('patch', `/${alpha}`).send({ name: 'Alpha Holdings' }).expect(200);
  });

  it('lets a viewer read but not write', async () => {
    await api('get', `/?fundId=${fundId}`, viewer).expect(200);
    await api('post', `/${alpha}/write-off`, viewer).send({ date: '2025-01-01' }).expect(403);
  });

  it('writes off what is left', async () => {
    await api('post', `/${alpha}/write-off`).send({ date: '2025-01-01', notes: 'Insolvent' }).expect(201);
    const after = (await portfolio('2025-01-01').expect(200)).body.data;
    expect(after).toMatchObject({ unrealized: '0.00', realized: '250000.00' });
  });

  it('is the NAV fee basis when no NAV snapshot was entered', async () => {
    const res = await request(app).post(`/api/fees/funds/${fundId}/management-fees/calculate`).set('Authorization', auth)
      .send({ periodStartDate: '2024-01-01', periodEndDate: '2024-03-31', basisType: 'nav' }).expect(200);
    // Alpha valued at 600,000 and Beta's 100,000 still held after its first realization.
    expect(res.body.data.basisAmount).toBe('700000');
  });
});
