import request from 'supertest';
import { Decimal } from 'decimal.js';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { FundFamily, InvestorEntity, User } from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';
import { fundCashFlows } from '../src/services/fundWaterfall';

let bearer: string;
let familyId: number;
let investorAId: number;
let investorBId: number;

const send = (method: 'get' | 'post' | 'put' | 'patch', path: string, body?: object) =>
  request(app)[method](`/api${path}`).set('Authorization', bearer).send(body);

beforeAll(async () => {
  const admin: any = await User.create({
    email: 'admin@prefdate.test',
    password: 'password123',
    firstName: 'Admin',
    lastName: 'User',
    role: 'admin',
  } as any);
  bearer = `Bearer ${generateToken(admin)}`;

  const family: any = await FundFamily.create({
    name: 'Pref Date Family',
    code: 'PDF',
    managementCompany: 'Pref GP',
    primaryCurrency: 'USD',
    fiscalYearEnd: '12-31',
  } as any);
  familyId = family.id;

  const invA: any = await InvestorEntity.create({ name: 'LP A', legalName: 'LP A LLC', type: 'institution', domicile: 'US' } as any);
  const invB: any = await InvestorEntity.create({ name: 'LP B', legalName: 'LP B LLC', type: 'institution', domicile: 'US' } as any);
  investorAId = invA.id;
  investorBId = invB.id;
});

describe('Configurable preferred return accrual start (payment_date vs call_date)', () => {
  let fundId: number;

  it('defaults new funds to payment_date and validates updates', async () => {
    const created = await send('post', '/funds', {
      fundFamilyId: familyId,
      name: 'Pref Basis Fund',
      code: 'PBF-1',
      type: 'master',
      vintage: 2023,
      targetSize: '1000000',
      managementFeeRate: '0.02',
      carriedInterestRate: '0.20',
      preferredReturnRate: '0.08',
      currency: 'USD',
    }).expect(201);

    fundId = created.body.data.id;
    expect(created.body.data.preferredReturnDateBasis).toBe('payment_date');

    await send('patch', `/funds/${fundId}`, { preferredReturnDateBasis: 'invalid_basis' }).expect(400);
  });

  it('accrues preferred return from actual payment dates by default and switches to call date when configured', async () => {
    // Commitments: A 300k, B 400k (total 700k)
    await send('post', '/commitments', {
      fundId,
      investorEntityId: investorAId,
      commitmentAmount: '300000.00',
      commitmentDate: '2023-01-01',
    }).expect(201);
    await send('post', '/commitments', {
      fundId,
      investorEntityId: investorBId,
      commitmentAmount: '400000.00',
      commitmentDate: '2023-01-01',
    }).expect(201);

    // Capital call dated 2023-01-01 for 700,000
    const callRes = await send('post', '/capital-activities/capital-calls', {
      fundId,
      eventNumber: 'CC-PD-1',
      eventDate: '2023-01-01',
      dueDate: '2023-01-15',
      description: 'Initial call',
      totalAmount: '700000.00',
      allocationMethod: 'pro_rata',
    }).expect(201);
    const callId = callRes.body.capitalActivity.id;
    await send('put', `/capital-activities/${callId}/approve`).expect(200);

    const allocs = await CapitalAllocation.findAll({ where: { capitalActivityId: callId }, order: [['id', 'ASC']] });
    const allocA = allocs.find((a) => a.investorEntityId === investorAId)!;
    const allocB = allocs.find((a) => a.investorEntityId === investorBId)!;

    // A pays in two instalments on different dates; B pays later.
    await send('put', `/capital-allocations/${allocA.id}/payment`, { amountReceived: '100000.00', paidDate: '2023-02-01' }).expect(200);
    await send('put', `/capital-allocations/${allocA.id}/payment`, { amountReceived: '200000.00', paidDate: '2023-04-01' }).expect(200);
    await send('put', `/capital-allocations/${allocB.id}/payment`, { amountReceived: '400000.00', paidDate: '2023-07-01' }).expect(200);

    // 1) Default payment_date: preserves every instalment date and respects `through`
    expect(await fundCashFlows(fundId)).toEqual([
      { date: '2023-02-01', type: 'contribution', amount: '100000.00' },
      { date: '2023-04-01', type: 'contribution', amount: '200000.00' },
      { date: '2023-07-01', type: 'contribution', amount: '400000.00' },
    ]);
    expect(await fundCashFlows(fundId, { through: new Date('2023-05-01') })).toEqual([
      { date: '2023-02-01', type: 'contribution', amount: '100000.00' },
      { date: '2023-04-01', type: 'contribution', amount: '200000.00' },
    ]);

    // Waterfall on 2024-01-01 under payment_date:
    // 100k * 8% * 334/365 + 200k * 8% * 275/365 + 400k * 8% * 184/365 = 35,506.85
    const expectedPrefByPayment = new Decimal('100000').times('0.08').times(334).div(365)
      .plus(new Decimal('200000').times('0.08').times(275).div(365))
      .plus(new Decimal('400000').times('0.08').times(184).div(365))
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toFixed(2);
    expect(expectedPrefByPayment).toBe('35506.85');

    const wfPayment = await send('post', '/waterfall/calculate', {
      fundId,
      distributionAmount: '1000000.00',
      distributionDate: '2024-01-01',
    }).expect(201);
    const paymentCalc = wfPayment.body.data.calculation;
    expect(new Decimal(paymentCalc.preferredReturnPaid).toFixed(2)).toBe('35506.85');
    expect(paymentCalc.auditTrail.engine.dateBasis).toBe('payment_date');

    // Approve it, then switch fund to call_date -> creating distribution from stale calc is refused (409)
    await send('post', `/waterfall/${paymentCalc.id}/approve`).expect(200);

    const switched = await send('patch', `/funds/${fundId}`, { preferredReturnDateBasis: 'call_date' }).expect(200);
    expect(switched.body.data.preferredReturnDateBasis).toBe('call_date');

    await send('post', `/waterfall/${paymentCalc.id}/distribution`, {}).expect(409);

    // 2) Under call_date: entire paid capital is dated on the call's eventDate (2023-01-01) -> full year 56,000.00 pref
    expect(await fundCashFlows(fundId)).toEqual([
      { date: '2023-01-01', type: 'contribution', amount: '700000.00' },
    ]);

    const wfCall = await send('post', '/waterfall/calculate', {
      fundId,
      distributionAmount: '1000000.00',
      distributionDate: '2024-01-01',
    }).expect(201);
    const callCalc = wfCall.body.data.calculation;
    expect(new Decimal(callCalc.preferredReturnPaid).toFixed(2)).toBe('56000.00');
    expect(callCalc.auditTrail.engine.dateBasis).toBe('call_date');
  });
});
