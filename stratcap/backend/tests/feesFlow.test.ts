import request from 'supertest';
import { Decimal } from 'decimal.js';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { CapitalActivity, Commitment, FeeCalculation, FeeCharge, Fund, FundFamily, InvestorClass, InvestorEntity, User } from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';
import { feeSegments, splitToCents } from '../src/services/feeTerms';

// Fund STEP: 2% on commitments through 2026-08-15, then 1.5% on invested capital.
// Commitments A 5,000,000, B 3,000,000, C 2,000,000. A first call paid in A 2,000,000,
// B 1,000,000, C 1,000,000, and one investment was made at a cost of 4,000,000.
//
// The quarter 2026-07-01 to 2026-09-30 is 92 days, 46 on each side of the end date:
//   in the period   10,000,000 × 0.02  × 46/365 = 25,205.4795 shared 50/30/20 (commitments)
//   after it         4,000,000 × 0.015 × 46/365 =  7,561.6438 shared 50/25/25 (paid-in capital)
//   fee 32,767.12: A 16,383.56, B 9,452.05, C 6,931.51
let auth: string;
let fundId: number;
let flatFundId: number;
const commitmentIds: Record<string, number> = {};
const QUARTER = { periodStartDate: '2026-07-01', periodEndDate: '2026-09-30', basisType: 'commitments' };

const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body: object = {}) =>
  request(app)[method](`/api${path}`).set('Authorization', auth).send(body);
const calculate = (fund: number, body: object) => send('post', `/fees/funds/${fund}/management-fees/calculate`, body);
const fee = async (id: number) => (await send('get', `/fees/calculations/${id}`).expect(200)).body.data;
const shares = (detail: any) => Object.fromEntries(detail.charges.map((charge: any) => [charge.investor.name, charge.chargeAmount]));
const payAll = async (callId: number) => {
  for (const allocation of await CapitalAllocation.findAll({ where: { capitalActivityId: callId } })) {
    await send('put', `/capital-allocations/${allocation.id}/payment`, { paidAmount: allocation.allocationAmount, paidDate: '2026-10-20' }).expect(200);
  }
};

async function makeFund(code: string, terms: object, commitments: Array<[string, string]>) {
  const family: any = await FundFamily.findOne() ?? await FundFamily.create({ name: 'F', code: 'FEE', managementCompany: 'GP' } as any);
  const fund: any = await Fund.create({
    fundFamilyId: family.id, name: `Fund ${code}`, code, type: 'master', vintage: 2025, targetSize: '10000000',
    managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD', ...terms,
  } as any);
  const investorClass: any = await InvestorClass.create({
    fundId: fund.id, name: 'LP', code: 'LP', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', isDefault: true,
  } as any);
  for (const [name, amount] of commitments) {
    const investor: any = await InvestorEntity.create({ name, legalName: name, type: 'institution', domicile: 'US' } as any);
    const res = await send('post', '/commitments', {
      fundId: fund.id, investorEntityId: investor.id, investorClassId: investorClass.id, commitmentAmount: amount, commitmentDate: '2025-01-01',
    }).expect(201);
    commitmentIds[name] = (res.body.data ?? res.body).id;
  }
  return fund.id as number;
}

beforeAll(async () => {
  const user: any = await User.create({ email: 'fees@flow.test', password: 'password123', firstName: 'F', lastName: 'User', role: 'admin' } as any);
  auth = `Bearer ${generateToken(user)}`;
  fundId = await makeFund('STEP', { investmentPeriodEnd: new Date('2026-08-15'), postPeriodFeeRate: '0.015', postPeriodFeeBasis: 'invested_capital' }, [
    ['Investor A', '5000000'], ['Investor B', '3000000'], ['Investor C', '2000000'],
  ]);
  flatFundId = await makeFund('FLAT', { feesOutsideCommitment: true }, [['Third 1', '1000000'], ['Third 2', '1000000'], ['Third 3', '1000000']]);

  const first = await send('post', '/capital-activities/capital-calls', {
    fundId, eventNumber: 'CC-1', eventDate: '2026-02-01', dueDate: '2026-02-15', description: 'First call', totalAmount: '4000000.00',
    allocationMethod: 'custom',
    customAllocations: [
      { commitmentId: commitmentIds['Investor A'], amount: '2000000.00' },
      { commitmentId: commitmentIds['Investor B'], amount: '1000000.00' },
      { commitmentId: commitmentIds['Investor C'], amount: '1000000.00' },
    ],
  }).expect(201);
  await send('put', `/capital-activities/${first.body.capitalActivity.id}/approve`).expect(200);
  await payAll(first.body.capitalActivity.id);
  await send('post', '/investments', {
    fundId, name: 'Holdco', code: 'HOLD', investmentType: 'equity', investmentDate: '2026-03-01', initialCost: '4000000',
  }).expect(201);
});

describe('fee terms', () => {
  const terms = { managementFeeRate: '0.02', investmentPeriodEnd: '2026-08-15', postPeriodFeeRate: '0.015', postPeriodFeeBasis: 'invested_capital' as const };

  it('splits a period at the end of the investment period by days', () => {
    expect(feeSegments(terms, '2026-07-01', '2026-09-30', 'commitments')).toEqual([
      { phase: 'investment_period', startDate: '2026-07-01', endDate: '2026-08-15', days: 46, basisType: 'commitments', rate: '0.02' },
      { phase: 'post_investment_period', startDate: '2026-08-16', endDate: '2026-09-30', days: 46, basisType: 'invested_capital', rate: '0.015' },
    ]);
  });

  it('keeps one part when the period is on one side of the date, or the fund has no step-down', () => {
    expect(feeSegments(terms, '2026-04-01', '2026-08-15', 'commitments')).toMatchObject([{ phase: 'investment_period', days: 137, rate: '0.02' }]);
    expect(feeSegments(terms, '2026-08-16', '2026-12-31', 'commitments')).toMatchObject([{ phase: 'post_investment_period', days: 138, rate: '0.015', basisType: 'invested_capital' }]);
    expect(feeSegments({ managementFeeRate: '0.02', investmentPeriodEnd: '2026-08-15' }, '2026-07-01', '2026-09-30', 'nav'))
      .toMatchObject([{ phase: 'investment_period', days: 92, basisType: 'nav' }]);
  });

  it('shares an amount out in cents that add up to it', () => {
    expect(splitToCents('164.38', [1, 1, 1]).map(String)).toEqual(['54.8', '54.79', '54.79']);
    expect(splitToCents('100', [0, 3, 1]).map(String)).toEqual(['0', '75', '25']);
    const odd = splitToCents('1000000.01', [17, 29, 31, 23]);
    expect(odd.reduce((sum, share) => sum.plus(share), new Decimal(0)).toFixed(2)).toBe('1000000.01');
    // Weights that are a 20-digit rounding of an exact 60/30/10 split differ only in their last digits: the leftover cent goes to the earlier investor.
    expect(splitToCents('498630.14', ['299178.08219178082192', '149589.04109589041096', '49863.013698630136986']).map(String))
      .toEqual(['299178.09', '149589.04', '49863.01']);
  });
});

describe('a management fee from calculation to payment', () => {
  let feeId: number;
  let callId: number;

  it('steps down across the end of the investment period and shares the fee by investor', async () => {
    const res = await calculate(fundId, QUARTER).expect(200);
    feeId = res.body.data.calculationId;
    expect(new Decimal(res.body.data.grossFeeAmount).toFixed(2)).toBe('32767.12');
    expect(res.body.data.calculation.metadata.segments).toMatchObject([
      { phase: 'investment_period', days: 46, basisType: 'commitments', rate: '0.02', basisAmount: '10000000' },
      { phase: 'post_investment_period', days: 46, basisType: 'invested_capital', rate: '0.015', basisAmount: '4000000' },
    ]);
    const labels = res.body.data.calculation.metadata.trail.steps.map((step: any) => step.label);
    expect(labels).toEqual(expect.arrayContaining(['Step-down', 'Fee, investment period', 'Fee, after the investment period', 'Gross fee']));

    const detail = await fee(feeId);
    expect(detail.netFeeAmount).toBe('32767.12');
    expect(shares(detail)).toEqual({ 'Investor A': '16383.56', 'Investor B': '9452.05', 'Investor C': '6931.51' });
    expect(detail.charges[0].metadata.adjustments).toEqual([]);
  });

  it('bills only a posted fee, once, into a new draft call', async () => {
    const early = await send('post', `/fees/calculations/${feeId}/bill`).expect(409);
    expect(early.body.message).toMatch(/only a posted fee/);
    await send('post', `/fees/calculations/${feeId}/post`).expect(200);

    const billed = await send('post', `/fees/calculations/${feeId}/bill`, { eventDate: '2026-10-01', dueDate: '2026-10-15' }).expect(200);
    const call = billed.body.data.capitalActivity;
    expect(call).toMatchObject({ status: 'draft', eventType: 'capital_call', totalAmount: '32767.12', feeAmount: '32767.12', baseAmount: '0.00' });
    const allocations = await CapitalAllocation.findAll({ where: { capitalActivityId: call.id }, order: [['id', 'ASC']] });
    expect(allocations.map((a) => [a.allocationAmount, a.feeAmount, a.feeOutsideCommitment])).toEqual([
      ['16383.56', '16383.56', '0.00'], ['9452.05', '9452.05', '0.00'], ['6931.51', '6931.51', '0.00'],
    ]);
    expect(await fee(feeId)).toMatchObject({ status: 'billed', capitalActivityId: call.id, capitalCall: { eventNumber: `FEE-${feeId}` } });

    const twice = await send('post', `/fees/calculations/${feeId}/bill`).expect(409);
    expect(twice.body.message).toMatch(/already billed/);
    const reverse = await send('post', `/fees/calculations/${feeId}/reverse`, { reason: 'Wrong period dates' }).expect(409);
    expect(reverse.body.message).toMatch(/Remove it from the draft call/);

    // Taken off again, the fee is posted and the call that only carried it is gone.
    const removed = await send('post', `/fees/calculations/${feeId}/unbill`).expect(200);
    expect(removed.body.data.capitalActivity).toBeNull();
    expect(await CapitalActivity.findByPk(call.id)).toBeNull();
    expect(await fee(feeId)).toMatchObject({ status: 'posted', capitalActivityId: null });
  });

  it('refuses a typed fee on a capital call', async () => {
    const typed = await send('post', '/capital-activities/capital-calls', {
      fundId, eventNumber: 'CC-TYPED', eventDate: '2026-10-01', dueDate: '2026-10-15', description: 'Typed fee',
      totalAmount: '1005000.00', baseAmount: '1000000.00', feeAmount: '5000.00', allocationMethod: 'pro_rata',
    }).expect(400);
    expect(typed.body.error).toMatch(/cannot be typed/);
    expect(await CapitalActivity.count({ where: { fundId, eventNumber: 'CC-TYPED' } })).toBe(0);
  });

  it('adds the fee to an existing draft call, apart from the investment amount', async () => {
    // Unfunded is A 3,000,000, B 2,000,000, C 1,000,000, so 1,200,000 pro rata is 600,000, 400,000, 200,000.
    const draft = await send('post', '/capital-activities/capital-calls', {
      fundId, eventNumber: 'CC-2', eventDate: '2026-10-01', dueDate: '2026-10-15', description: 'Second call',
      totalAmount: '1200000.00', baseAmount: '1200000.00', allocationMethod: 'pro_rata',
    }).expect(201);
    callId = draft.body.capitalActivity.id;

    await send('post', `/fees/calculations/${feeId}/bill`, { capitalActivityId: callId }).expect(200);
    const shown = (await send('get', `/capital-activities/${callId}`).expect(200)).body;
    expect(shown.activity).toMatchObject({ totalAmount: '1232767.12', baseAmount: '1200000.00', feeAmount: '32767.12' });
    const byInvestor = Object.fromEntries(shown.allocations.map((a: any) => [a.investorEntity.name, [a.allocationAmount, a.feeAmount]]));
    expect(byInvestor).toEqual({
      'Investor A': ['616383.56', '16383.56'], 'Investor B': ['409452.05', '9452.05'], 'Investor C': ['206931.51', '6931.51'],
    });

    const edit = await send('put', `/capital-activities/${callId}`, { feeAmount: '1.00' }).expect(400);
    expect(edit.body.error).toMatch(/cannot be typed/);
  });

  it('is paid when every allocation of the call is paid, and the fee uses up commitment', async () => {
    await send('put', `/capital-activities/${callId}/approve`).expect(200);
    const locked = await send('post', `/fees/calculations/${feeId}/unbill`).expect(409);
    expect(locked.body.message).toMatch(/only be removed from a draft call/);

    const [a, b, c] = await CapitalAllocation.findAll({ where: { capitalActivityId: callId }, order: [['id', 'ASC']] });
    const pay = (id: number, body: object) => send('put', `/capital-allocations/${id}/payment`, { paidDate: '2026-10-12', ...body }).expect(200);
    await pay(a.id, { paidAmount: a.allocationAmount });
    await pay(b.id, { paidAmount: b.allocationAmount });
    await pay(c.id, { amountReceived: '200000.00' });
    expect((await fee(feeId)).status).toBe('billed');

    await pay(c.id, { amountReceived: '6931.51' });
    const paid = await fee(feeId);
    expect(paid).toMatchObject({ status: 'paid', metadata: { payment: { method: 'capital_call', paidDate: '2026-10-12' } } });
    expect(paid.charges.map((charge: any) => [charge.status, charge.remainingAmount])).toEqual([['paid', '0.00'], ['paid', '0.00'], ['paid', '0.00']]);
    // Inside commitment: A paid 2,000,000 + 616,383.56 against 5,000,000.
    expect((await Commitment.findByPk(commitmentIds['Investor A']) as any).unfundedCommitment).toBe('2383616.44');

    const reverse = await send('post', `/fees/calculations/${feeId}/reverse`, { reason: 'Too late to reverse' }).expect(409);
    expect(reverse.body.message).toMatch(/is paid/);
  });
});

describe('other ways a fee is billed or settled', () => {
  const quarter = (n: number) => ({
    periodStartDate: `2026-${String(n * 3 - 2).padStart(2, '0')}-01`,
    periodEndDate: new Date(Date.UTC(2026, n * 3, 0)).toISOString().slice(0, 10),
    basisType: 'commitments',
  });
  const posted = async (n: number) => {
    const res = await calculate(flatFundId, quarter(n)).expect(200);
    await send('post', `/fees/calculations/${res.body.data.calculationId}/post`).expect(200);
    return res.body.data.calculationId as number;
  };

  it('takes the step-down terms through the fund API', async () => {
    const terms = { investmentPeriodEnd: '2030-06-30', postPeriodFeeRate: '0.015', postPeriodFeeBasis: 'invested_capital', feesOutsideCommitment: true };
    const saved = await send('patch', `/funds/${flatFundId}`, terms).expect(200);
    expect(saved.body.data).toMatchObject({ postPeriodFeeRate: '0.0150', postPeriodFeeBasis: 'invested_capital', feesOutsideCommitment: true });
    expect(String(saved.body.data.investmentPeriodEnd).slice(0, 10)).toBe('2030-06-30');
    await send('patch', `/funds/${flatFundId}`, { postPeriodFeeBasis: 'units' }).expect(400);
    const cleared = await send('patch', `/funds/${flatFundId}`, { investmentPeriodEnd: null, postPeriodFeeRate: null, postPeriodFeeBasis: null }).expect(200);
    expect(cleared.body.data).toMatchObject({ investmentPeriodEnd: null, postPeriodFeeRate: null, postPeriodFeeBasis: null, feesOutsideCommitment: true });
  });

  it('shares to the cent when the fee does not divide evenly', async () => {
    const res = await calculate(flatFundId, { periodStartDate: '2027-01-01', periodEndDate: '2027-01-01', basisType: 'commitments' }).expect(200);
    // 3,000,000 × 0.02 / 365 = 164.3836 for one day, between three equal investors.
    const detail = await fee(res.body.data.calculationId);
    expect(detail.netFeeAmount).toBe('164.38');
    expect(detail.charges.map((charge: any) => charge.chargeAmount)).toEqual(['54.80', '54.79', '54.79']);
  });

  it('marks a posted fee paid when it was taken from fund cash', async () => {
    const id = await posted(1);
    const paid = await send('post', `/fees/calculations/${id}/mark-paid`, { paidDate: '2026-04-05', reference: 'Wire 77' }).expect(200);
    expect(paid.body.data).toMatchObject({ status: 'paid', metadata: { payment: { method: 'fund_cash', reference: 'Wire 77' } } });
    expect(await FeeCharge.count({ where: { feeCalculationId: id, status: 'paid' } })).toBe(3);
    await send('post', `/fees/calculations/${id}/mark-paid`).expect(409);
    await send('post', `/fees/calculations/${id}/bill`).expect(409);
  });

  it('bills fees named when the call is created, and outside commitment when the fund says so', async () => {
    const id = await posted(2);
    // 3,000,000 × 0.02 × 91/365 = 14,958.90, or 4,986.30 each.
    const created = await send('post', '/capital-activities/capital-calls', {
      fundId: flatFundId, eventNumber: 'CC-F1', eventDate: '2026-07-01', dueDate: '2026-07-15', description: 'Call with fee',
      totalAmount: '300000.00', baseAmount: '300000.00', allocationMethod: 'pro_rata', feeCalculationIds: [id],
    }).expect(201);
    const call = created.body.capitalActivity;
    expect(call).toMatchObject({ totalAmount: '314958.90', feeAmount: '14958.90' });
    expect(created.body.allocations.map((a: any) => [a.allocationAmount, a.feeAmount, a.feeOutsideCommitment])).toEqual([
      ['104986.30', '4986.30', '4986.30'], ['104986.30', '4986.30', '4986.30'], ['104986.30', '4986.30', '4986.30'],
    ]);

    await send('put', `/capital-activities/${call.id}/approve`).expect(200);
    await payAll(call.id);
    expect((await fee(id)).status).toBe('paid');
    // Only the 100,000 of investment counts against the 1,000,000 commitment.
    expect(await Commitment.findByPk(commitmentIds['Third 1'])).toMatchObject({ capitalCalled: '100000.00', unfundedCommitment: '900000.00' });
  });

  it('puts a billed fee back to posted when its call is cancelled or deleted', async () => {
    const id = await posted(3);
    const first = (await send('post', `/fees/calculations/${id}/bill`).expect(200)).body.data.capitalActivity.id;
    await send('put', `/capital-activities/${first}/cancel`, { reason: 'Not needed' }).expect(200);
    expect(await fee(id)).toMatchObject({ status: 'posted', capitalActivityId: null });

    const second = (await send('post', `/fees/calculations/${id}/bill`).expect(200)).body.data.capitalActivity;
    expect(second.eventNumber).toBe(`FEE-${id}-2`);
    await send('delete', `/capital-activities/${second.id}`).expect(200);
    expect(await fee(id)).toMatchObject({ status: 'posted', capitalActivityId: null });
    await send('post', `/fees/calculations/${id}/reverse`, { reason: 'Released, so reversible' }).expect(200);
    expect((await FeeCalculation.findByPk(id) as any).status).toBe('reversed');
  });

  it('refuses a call of another fund, and a fee that would overdraw a commitment', async () => {
    const id = await posted(4);
    const other = await CapitalActivity.findOne({ where: { fundId, eventNumber: 'CC-2' } }) as any;
    await send('post', `/fees/calculations/${id}/bill`, { capitalActivityId: other.id }).expect(400);

    await Fund.update({ feesOutsideCommitment: false }, { where: { id: flatFundId } });
    await Commitment.update({ unfundedCommitment: '100.00' }, { where: { id: commitmentIds['Third 2'] } });
    const over = await send('post', `/fees/calculations/${id}/bill`).expect(400);
    expect(over.body.message).toMatch(/more than its unfunded commitment of 100.00/);
    expect(await fee(id)).toMatchObject({ status: 'posted', capitalActivityId: null });
    expect(await CapitalActivity.count({ where: { fundId: flatFundId, eventNumber: `FEE-${id}` } })).toBe(0);
  });
});
