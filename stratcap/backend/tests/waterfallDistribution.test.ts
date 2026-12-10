import request from 'supertest';
import { Decimal } from 'decimal.js';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import {
  CapitalActivity,
  Commitment,
  Fund,
  FundFamily,
  InvestorClass,
  InvestorEntity,
  User,
  WaterfallCalculation,
} from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';
import DistributionAllocation from '../src/models/DistributionAllocation';
import DistributionEvent from '../src/models/DistributionEvent';

// A fund with an 8% preferred return and 20% carry. Investors A and B paid in 300,000 and
// 400,000 on 2023-01-01, so on 2024-01-01 the hurdle is 56,000 and 1,000,000 splits into
// 700,000 capital, 56,000 preferred, 14,000 catch-up and 230,000 shared 80/20:
// LPs 940,000 (A 3/7 = 402,857.14, B 4/7 = 537,142.86), GP 60,000.
const bearer: Record<string, string> = {};
let family: any;
let investorA: number;
let investorB: number;

const send = (method: 'post' | 'put', path: string, body: object = {}, role = 'admin') =>
  request(app)[method](`/api${path}`).set('Authorization', bearer[role]).send(body);

/** A fund of its own for each test, with the call above approved and paid. */
const paidFund = async (code: string): Promise<number> => {
  const fund: any = await Fund.create({
    fundFamilyId: family.id, name: code, code, type: 'master', vintage: 2023, targetSize: '1000000',
    managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD',
  } as any);
  const investorClass: any = await InvestorClass.create({
    fundId: fund.id, name: 'LP', code: 'LP', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08',
  } as any);
  const call: any = await CapitalActivity.create({
    fundId: fund.id, eventType: 'capital_call', eventNumber: 'CC-1', eventDate: new Date('2023-01-01'),
    description: 'First call', totalAmount: '700000.00', status: 'approved',
  } as any);
  for (const [investorEntityId, paid] of [[investorA, '300000.00'], [investorB, '400000.00']] as const) {
    const commitment: any = await Commitment.create({
      fundId: fund.id, investorEntityId, investorClassId: investorClass.id, commitmentAmount: '500000.00',
      commitmentDate: new Date('2023-01-01'), capitalCalled: paid,
    } as any);
    await CapitalAllocation.create({
      capitalActivityId: call.id, commitmentId: commitment.id, fundId: fund.id, investorEntityId,
      investorClassId: investorClass.id, allocationAmount: paid, percentageOfCommitment: '0.6',
      percentageOfTotal: '0.5', allocationDate: new Date('2023-01-01'), paidAmount: paid, status: 'paid',
    } as any);
  }
  return fund.id;
};

const calculate = async (fundId: number, amount = '1000000.00'): Promise<number> => {
  const reply = await send('post', '/waterfall/calculate', { fundId, distributionAmount: amount, distributionDate: '2024-01-01' }).expect(201);
  return reply.body.data.calculation.id;
};
const approve = (calculationId: number) => send('post', `/waterfall/${calculationId}/approve`).expect(200);
const create = (calculationId: number, role = 'admin') => send('post', `/waterfall/${calculationId}/distribution`, {}, role);

/** What the calculation gave each investor, by investor. */
const calculated = async (calculationId: number) => {
  const byInvestor = new Map<number, Decimal>();
  for (const event of await DistributionEvent.findAll({ where: { waterfallCalculationId: calculationId } })) {
    byInvestor.set(event.investorEntityId, (byInvestor.get(event.investorEntityId) ?? new Decimal(0)).plus(event.distributionAmount));
  }
  return new Map([...byInvestor].map(([investor, amount]) => [investor, amount.toFixed(2)]));
};

beforeAll(async () => {
  for (const role of ['admin', 'viewer'] as const) {
    const user: any = await User.create({
      email: `${role}@wfdist.test`, password: 'password123', firstName: role, lastName: 'User', role,
    } as any);
    bearer[role] = `Bearer ${generateToken(user)}`;
  }
  family = await FundFamily.create({
    name: 'Family', code: 'WFD', managementCompany: 'Summit GP', primaryCurrency: 'USD', fiscalYearEnd: '12-31',
  } as any);
  for (const name of ['Investor A', 'Investor B']) {
    const investor: any = await InvestorEntity.create({ name, legalName: name, type: 'institution', domicile: 'US' } as any);
    if (name === 'Investor A') investorA = investor.id; else investorB = investor.id;
  }
});

describe('POST /api/waterfall/:calculationId/distribution', () => {
  it('creates one draft distribution with the amounts of the calculation', async () => {
    const fundId = await paidFund('WFD1');
    const calculationId = await calculate(fundId);
    await approve(calculationId);

    const reply = await create(calculationId).expect(201);
    const { capitalActivity, allocations } = reply.body.data;
    expect(capitalActivity).toMatchObject({
      fundId, eventType: 'distribution', status: 'draft', totalAmount: '1000000.00', eventNumber: `DIST-WF-${calculationId}`,
    });
    expect(capitalActivity.eventDate).toBe('2024-01-01T00:00:00.000Z');
    expect(capitalActivity.calculations.distributionBreakdown).toEqual({
      returnOfCapital: '700000.00', gain: '240000.00', carriedInterest: '60000.00',
      managementFees: '0.00', otherFees: '0.00', expenses: '0.00',
    });
    expect(capitalActivity.calculations.waterfall).toEqual({
      calculationId, returnOfCapital: '700000.00', preferredReturn: '56000.00', lpProfitShare: '184000.00',
      catchUp: '14000.00', carriedInterest: '46000.00',
    });

    // One row per investor and one for the GP, each the calculation's own figure.
    const gp: any = await InvestorEntity.findOne({ where: { name: 'Summit GP' } });
    const rows = new Map<number, any>(allocations.map((row: any) => [row.investorEntityId, row]));
    expect(rows.size).toBe(3);
    expect(new Map([...rows].map(([investor, row]) => [investor, row.totalDistribution]))).toEqual(await calculated(calculationId));
    expect(rows.get(investorA)).toMatchObject({
      totalDistribution: '402857.14', returnOfCapital: '300000.00', gain: '102857.14', carriedInterest: '0.00',
      netDistribution: '402857.14', status: 'pending',
    });
    expect(rows.get(investorB)).toMatchObject({
      totalDistribution: '537142.86', returnOfCapital: '400000.00', gain: '137142.86', carriedInterest: '0.00',
    });
    expect(rows.get(gp.id)).toMatchObject({
      totalDistribution: '60000.00', returnOfCapital: '0.00', gain: '0.00', carriedInterest: '60000.00',
    });
    const sum = (field: string) => allocations.reduce((total: Decimal, row: any) => total.plus(row[field]), new Decimal(0)).toFixed(2);
    expect(sum('totalDistribution')).toBe('1000000.00');
    expect([sum('returnOfCapital'), sum('gain'), sum('carriedInterest')]).toEqual(['700000.00', '240000.00', '60000.00']);

    // Linked both ways, and visible where the page reads it.
    const calculation: any = await WaterfallCalculation.findByPk(calculationId);
    expect(calculation.capitalActivityId).toBe(capitalActivity.id);
    const shown = await request(app).get(`/api/waterfall/${calculationId}`).set('Authorization', bearer.admin).expect(200);
    expect(shown.body.data.capitalActivity).toEqual({ id: capitalActivity.id, eventNumber: capitalActivity.eventNumber, status: 'draft' });
  });

  it('keeps every cent of an awkward amount', async () => {
    const fundId = await paidFund('WFD2');
    const calculationId = await calculate(fundId, '1000000.01');
    await approve(calculationId);
    const { capitalActivity, allocations } = (await create(calculationId).expect(201)).body.data;
    expect(capitalActivity.totalAmount).toBe('1000000.01');
    const total = allocations.reduce((sum: Decimal, row: any) => sum.plus(row.totalDistribution), new Decimal(0));
    expect(total.toFixed(2)).toBe('1000000.01');
    for (const row of allocations) {
      expect(new Decimal(row.returnOfCapital).plus(row.gain).plus(row.carriedInterest).toFixed(2)).toBe(row.totalDistribution);
    }
    expect(new Map(allocations.map((row: any) => [row.investorEntityId, row.totalDistribution]))).toEqual(await calculated(calculationId));
  });

  it('refuses a calculation that is not approved, a viewer and an unknown calculation', async () => {
    const fundId = await paidFund('WFD3');
    const calculationId = await calculate(fundId);
    const refused = await create(calculationId).expect(400);
    expect(refused.body.error).toBe('Only an approved waterfall calculation can become a distribution. Approve it first.');
    await approve(calculationId);
    await create(calculationId, 'viewer').expect(403);
    await create(999999).expect(404);
    expect(await CapitalActivity.count({ where: { fundId, eventType: 'distribution' } })).toBe(0);
  });

  it('refuses a second one until the first is cancelled', async () => {
    const fundId = await paidFund('WFD4');
    const calculationId = await calculate(fundId);
    await approve(calculationId);
    const first = (await create(calculationId).expect(201)).body.data.capitalActivity;

    const refused = await create(calculationId).expect(409);
    expect(refused.body.error).toBe(`This calculation already has distribution DIST-WF-${calculationId} (draft). Cancel that one before creating another.`);
    expect(await CapitalActivity.count({ where: { fundId, eventType: 'distribution' } })).toBe(1);

    await send('put', `/capital-activities/${first.id}/cancel`, { reason: 'made by mistake' }).expect(200);
    const second = (await create(calculationId).expect(201)).body.data;
    expect(second.capitalActivity.id).not.toBe(first.id);
    expect(second.capitalActivity.eventNumber).toBe(`DIST-WF-${calculationId}-2`);
    expect(second.allocations).toHaveLength(3);
    expect(((await WaterfallCalculation.findByPk(calculationId)) as any).capitalActivityId).toBe(second.capitalActivity.id);
    await create(calculationId).expect(409);
  });

  it('refuses a calculation the fund has moved on from', async () => {
    const fundId = await paidFund('WFD5');
    const first = await calculate(fundId);
    const second = await calculate(fundId);
    await approve(first);
    await approve(second);
    const { capitalActivity } = (await create(first).expect(201)).body.data;
    // While the first distribution is a draft the fund's history is unchanged, so the second is still good.
    await send('put', `/capital-activities/${capitalActivity.id}/approve`).expect(200);

    const refused = await create(second).expect(409);
    expect(refused.body.error).toContain('have changed since this waterfall was calculated');
    expect(await CapitalActivity.count({ where: { fundId, eventType: 'distribution' } })).toBe(1);
  });

  it('leaves a draft that is approved, paid and completed the usual way', async () => {
    const fundId = await paidFund('WFD6');
    const calculationId = await calculate(fundId);
    await approve(calculationId);
    const { capitalActivity, allocations } = (await create(calculationId).expect(201)).body.data;
    const path = `/capital-activities/${capitalActivity.id}`;

    await send('put', `${path}/approve`).expect(200);
    await send('post', `${path}/complete`).expect(400);
    for (const allocation of allocations) {
      await send('put', `/distribution-allocations/${allocation.id}/payment`, { paymentDate: '2024-01-05' }).expect(200);
    }
    await send('post', `${path}/complete`).expect(200);

    expect(((await CapitalActivity.findByPk(capitalActivity.id)) as any).status).toBe('completed');
    expect(await DistributionAllocation.count({ where: { capitalActivityId: capitalActivity.id, status: 'paid' } })).toBe(3);
    const returned = async (investorEntityId: number) =>
      new Decimal(((await Commitment.findOne({ where: { fundId, investorEntityId } })) as any).capitalReturned).toFixed(2);
    expect([await returned(investorA), await returned(investorB)]).toEqual(['300000.00', '400000.00']);
  });
});
