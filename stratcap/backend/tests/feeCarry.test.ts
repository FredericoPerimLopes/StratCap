import request from 'supertest';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { CapitalActivity, Commitment, Fund, FundFamily, InvestorClass, InvestorEntity, User } from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';

// The fund of tests/waterfall.test.ts: 8% preferred return, 20% carry, 700,000 paid in on
// 2023-01-01. A 1,000,000 distribution on 2024-01-01 pays 700,000 of capital, 56,000 of
// preferred return, a 14,000 catch-up and splits 230,000 80/20, so the GP earns 60,000.
let auth: string;
let fundId: number;

beforeAll(async () => {
  const user: any = await User.create({
    email: 'carry@example.com', password: 'password123', firstName: 'C', lastName: 'User', role: 'admin',
  } as any);
  auth = `Bearer ${generateToken(user)}`;
  const family: any = await FundFamily.create({ name: 'F', code: 'CAR', managementCompany: 'GP' } as any);
  const fund: any = await Fund.create({
    fundFamilyId: family.id, name: 'Carry fund', code: 'CAR1', type: 'master', vintage: 2023, targetSize: '1000000',
    managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD',
  } as any);
  fundId = fund.id;
  const investorClass: any = await InvestorClass.create({
    fundId, name: 'LP', code: 'LP', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08',
  } as any);
  const call: any = await CapitalActivity.create({
    fundId, eventType: 'capital_call', eventNumber: 'CC-1', eventDate: new Date('2023-01-01'),
    description: 'First call', totalAmount: '700000.00', status: 'approved',
  } as any);
  for (const [name, paid] of [['Investor A', '300000.00'], ['Investor B', '400000.00']]) {
    const investor: any = await InvestorEntity.create({ name, legalName: name, type: 'institution', domicile: 'US' } as any);
    const commitment: any = await Commitment.create({
      fundId, investorEntityId: investor.id, investorClassId: investorClass.id, commitmentAmount: '500000.00',
      commitmentDate: new Date('2023-01-01'), capitalCalled: paid,
    } as any);
    await CapitalAllocation.create({
      capitalActivityId: call.id, commitmentId: commitment.id, fundId, investorEntityId: investor.id,
      investorClassId: investorClass.id, allocationAmount: paid, percentageOfCommitment: '0.6',
      percentageOfTotal: '0.5', allocationDate: new Date('2023-01-01'), paidAmount: paid, status: 'paid',
    } as any);
  }
});

const carry = (body: Record<string, unknown>) =>
  request(app).post(`/api/fees/funds/${fundId}/carried-interest/calculate`).set('Authorization', auth).send(body);

describe('carried interest on the fee screens', () => {
  it('is zero before anything is distributed', async () => {
    const res = await carry({ asOfDate: '2024-01-01' }).expect(200);
    expect(res.body.data.carriedInterestAmount).toBe('0');
  });

  it('matches the fund waterfall on a proposed distribution', async () => {
    const res = await carry({ asOfDate: '2024-01-01', distributionAmount: '1000000', onDistribution: true }).expect(200);
    expect(res.body.data.carriedInterestAmount).toBe('60000');
    expect(res.body.data.preferredReturn).toBe('56000');
    expect(res.body.data.calculation.metadata.catchUp).toBe('14000');
    expect(res.body.data.calculation.metadata.carrySplit).toBe('46000');
  });

  it('counts only that distribution after earlier ones', async () => {
    await CapitalActivity.create({
      fundId, eventType: 'distribution', eventNumber: 'D-1', eventDate: new Date('2024-01-01'),
      description: 'First distribution', totalAmount: '1000000.00', status: 'approved',
    } as any);
    const toDate = await carry({ asOfDate: '2024-01-01' }).expect(200);
    expect(toDate.body.data.carriedInterestAmount).toBe('60000');
    // After the hurdle is met, each further dollar splits 80/20.
    const next = await carry({ asOfDate: '2024-01-02', distributionAmount: '100000', onDistribution: true }).expect(200);
    expect(next.body.data.carriedInterestAmount).toBe('20000');
  });

  it('accrues no more carry when the fund holds nothing beyond what it distributed', async () => {
    const res = await carry({ asOfDate: '2024-01-01', useAccrualMethod: true }).expect(200);
    expect(res.body.data.carriedInterestAmount).toBe('0');
    expect(res.body.data.calculation.metadata.liquidationValue).toBe('0.00');
  });
});

describe('management fee rules', () => {
  const fee = (body: Record<string, unknown>) =>
    request(app).post(`/api/fees/funds/${fundId}/management-fees/calculate`).set('Authorization', auth).send(body);
  const q1 = { periodStartDate: '2024-01-01', periodEndDate: '2024-03-31', basisType: 'commitments' };

  it('charges committed capital only for active and suspended commitments', async () => {
    const investor: any = await InvestorEntity.create({ name: 'Gone', legalName: 'Gone', type: 'institution', domicile: 'US' } as any);
    const investorClass: any = await InvestorClass.findOne({ where: { fundId } });
    for (const status of ['pending', 'terminated']) {
      await Commitment.create({
        fundId, investorEntityId: investor.id, investorClassId: investorClass.id, commitmentAmount: '9000000.00',
        commitmentDate: new Date('2023-01-01'), status,
      } as any);
    }
    const res = await fee(q1).expect(200);
    expect(res.body.data.basisAmount).toBe('1000000');
  });

  it('charges a period once until the fee is reversed', async () => {
    const first = await request(app).get(`/api/fees/funds/${fundId}/calculations`).set('Authorization', auth);
    const id = (first.body.data.calculations ?? first.body.data).find((c: any) => c.feeType === 'management').id;
    const again = await fee({ ...q1, periodStartDate: '2024-03-01' }).expect(409);
    expect(again.body.message).toMatch(/Reverse it/);

    await request(app).post(`/api/fees/calculations/${id}/post`).set('Authorization', auth).expect(200);
    await request(app).post(`/api/fees/calculations/${id}/post`).set('Authorization', auth).expect(409);

    const offset = { offsetType: 'transaction_fee', offsetAmount: '100', description: 'Deal fee' };
    const late = await request(app).post(`/api/fees/calculations/${id}/offsets`).set('Authorization', auth).send(offset).expect(409);
    expect(late.body.message).toMatch(/has not been posted/);

    await request(app).post(`/api/fees/calculations/${id}/reverse`).set('Authorization', auth).send({ reason: 'Wrong basis' }).expect(200);
    await request(app).post(`/api/fees/calculations/${id}/reverse`).set('Authorization', auth).send({ reason: 'Wrong basis' }).expect(409);
    await fee(q1).expect(200);
  });
});

describe('dashboard summary', () => {
  it('reports paid-in, distributed, multiples and IRR from the fund records', async () => {
    const res = await request(app).get('/api/dashboard/summary?asOf=2024-12-31').set('Authorization', auth).expect(200);
    const fund = res.body.data.funds.find((row: any) => row.id === fundId);
    // 700,000 paid in on 2023-01-01 and 1,000,000 back on 2024-01-01: 1.43x and about 42.9% a year.
    expect(fund).toMatchObject({ committed: '1000000.00', paidIn: '700000.00', distributed: '1000000.00', valueHeld: '0.00', dpi: 1.4286, tvpi: 1.4286 });
    expect(fund.irr).toBeCloseTo(0.4286, 3);
    expect(res.body.data.totals.funds).toBeGreaterThanOrEqual(1);
  });
});
