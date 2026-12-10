import request from 'supertest';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { CapitalActivity, Commitment, Fund, FundFamily, InvestorClass, InvestorEntity, User } from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';

// 8% preferred return, 20% carry, full catch-up. 700,000 paid in on 2023-01-01 and invested the
// same day. On 2024-01-01 (365 days later) the investment is valued at 1,000,000.
//
// Liquidating at 1,000,000 pays 700,000 of capital, 56,000 of preferred return (700,000 × 8%),
// a 14,000 catch-up (the GP then holds 20% of 70,000), and splits the last 230,000 80/20, which
// is 46,000 more for the GP. Accrued carry is 14,000 + 46,000 = 60,000.
let auth: string;
let fundId: number;
let investmentId: number;

const send = (method: 'get' | 'post', path: string, body: object = {}) =>
  request(app)[method](`/api${path}`).set('Authorization', auth).send(body);
const accrue = (asOfDate: string) =>
  send('post', `/fees/funds/${fundId}/carried-interest/calculate`, { asOfDate, useAccrualMethod: true });

beforeAll(async () => {
  const user: any = await User.create({ email: 'accrual@example.com', password: 'password123', firstName: 'A', lastName: 'User', role: 'admin' } as any);
  auth = `Bearer ${generateToken(user)}`;
  const family: any = await FundFamily.create({ name: 'Accrual', code: 'ACC', managementCompany: 'GP' } as any);
  const fund: any = await Fund.create({
    fundFamilyId: family.id, name: 'Accrual fund', code: 'ACC1', type: 'master', vintage: 2023, targetSize: '1000000',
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
  const investor: any = await InvestorEntity.create({ name: 'LP One', legalName: 'LP One', type: 'institution', domicile: 'US' } as any);
  const commitment: any = await Commitment.create({
    fundId, investorEntityId: investor.id, investorClassId: investorClass.id, commitmentAmount: '1000000.00',
    commitmentDate: new Date('2023-01-01'), capitalCalled: '700000.00',
  } as any);
  await CapitalAllocation.create({
    capitalActivityId: call.id, commitmentId: commitment.id, fundId, investorEntityId: investor.id,
    investorClassId: investorClass.id, allocationAmount: '700000.00', percentageOfCommitment: '0.7',
    percentageOfTotal: '1', allocationDate: new Date('2023-01-01'), paidAmount: '700000.00', status: 'paid',
  } as any);
  const investment = await send('post', '/investments', {
    fundId, name: 'Portfolio Co', code: 'PCO', investmentType: 'equity', investmentDate: '2023-01-01', initialCost: '700000',
  }).expect(201);
  investmentId = investment.body.data.id;
});

describe('accrued carried interest at value', () => {
  it('is nothing while the portfolio is held at cost', async () => {
    const res = await accrue('2023-12-31').expect(200);
    expect(res.body.data.carriedInterestAmount).toBe('0');
    expect(res.body.data.calculation.metadata.liquidationValue).toBe('700000.00');
  });

  it('matches the hand-worked liquidation once the investment is marked up', async () => {
    await send('post', `/investments/${investmentId}/valuations`, { date: '2024-01-01', value: '1000000' }).expect(201);
    const res = await accrue('2024-01-01').expect(200);
    expect(res.body.data.carriedInterestAmount).toBe('60000');
    expect(res.body.data.preferredReturn).toBe('56000');
    const { calculation } = res.body.data;
    expect(calculation).toMatchObject({ feeType: 'carried_interest', isAccrual: true, basis: 'nav', basisAmount: '1000000.00', netFeeAmount: '60000.00' });
    expect(calculation.metadata).toMatchObject({
      portfolioValue: '1000000.00', uninvestedCash: '0.00', catchUp: '14000', carrySplit: '46000', carryAtLiquidation: '60000', carryDistributed: '0',
    });
    const steps = Object.fromEntries(calculation.metadata.trail.steps.map((step: any) => [step.label, step.result]));
    expect(steps).toMatchObject({ 'Hypothetical liquidation': '1000000.00', 'Accrued carried interest': '60000.00' });
  });

  it('leaves out carry already distributed', async () => {
    // 800,000 is realized and distributed: capital 700,000, preferred 56,000, catch-up 14,000,
    // then 30,000 split 80/20. The GP has had 20,000; the 200,000 still held would bring 40,000 more.
    await send('post', `/investments/${investmentId}/realizations`, { date: '2024-01-01', proceeds: '800000', remainingValue: '200000' }).expect(201);
    await CapitalActivity.create({
      fundId, eventType: 'distribution', eventNumber: 'D-1', eventDate: new Date('2024-01-01'),
      description: 'Partial exit', totalAmount: '800000.00', status: 'approved',
    } as any);
    const res = await accrue('2024-01-01').expect(200);
    expect(res.body.data.carriedInterestAmount).toBe('40000');
    expect(res.body.data.calculation.metadata).toMatchObject({
      portfolioValue: '200000.00', uninvestedCash: '0.00', carryAtLiquidation: '60000', carryDistributed: '20000',
    });
  });

  it('refuses a distribution amount, which belongs to the cash method', async () => {
    const res = await send('post', `/fees/funds/${fundId}/carried-interest/calculate`, { asOfDate: '2024-01-01', useAccrualMethod: true, distributionAmount: '5' }).expect(400);
    expect(res.body.message).toMatch(/leave the distribution amount out/);
  });
});
