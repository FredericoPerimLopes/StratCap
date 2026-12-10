import request from 'supertest';
import { Decimal } from 'decimal.js';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { CapitalActivity, Commitment, Fund, FundFamily, InvestorClass, InvestorEntity, InvestorTransfer, User } from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';
import DistributionAllocation from '../src/models/DistributionAllocation';
import DistributionEvent from '../src/models/DistributionEvent';
import { fundCashFlows } from '../src/services/fundWaterfall';

// A fund with an 8% preferred return and 20% carry. A and B each commit 500,000. On 2023-01-01
// call CC-1 took 300,000 from A and 400,000 from B, and on 2023-06-01 distribution DIST-1 paid
// A 30,000 and B 40,000 as return of capital. Both are completed.
//
// Part transfer: 40% of A's commitment to a new investor D moves 200,000 of commitment,
// 120,000 of paid-in capital, 12,000 of distributions and 80,000 unfunded, and leaves A with
// 300,000 / 180,000 / 18,000 / 120,000.
const bearer: Record<string, string> = {};
let familyId: number;
const investor: Record<string, number> = {};

const send = (method: 'get' | 'post' | 'put', path: string, body?: object, role = 'admin') =>
  request(app)[method](`/api${path}`).set('Authorization', bearer[role]).send(body);

const refused = async (pending: request.Test, message: string | RegExp, status = 400) => {
  const reply = await pending.expect(status);
  expect(reply.body.error).toMatch(message);
};

interface TestFund { fundId: number; classId: number; callId: number; distributionId: number; a: number; b: number }

const fundWithHistory = async (code: string): Promise<TestFund> => {
  const fund: any = await Fund.create({
    fundFamilyId: familyId, name: code, code, type: 'master', vintage: 2023, targetSize: '1000000',
    managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD',
  } as any);
  const investorClass: any = await InvestorClass.create({
    fundId: fund.id, name: 'LP', code: 'LP', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', isDefault: true,
  } as any);
  const call: any = await CapitalActivity.create({
    fundId: fund.id, eventType: 'capital_call', eventNumber: 'CC-1', eventDate: new Date('2023-01-01'),
    description: 'First call', totalAmount: '700000.00', status: 'completed',
  } as any);
  const distribution: any = await CapitalActivity.create({
    fundId: fund.id, eventType: 'distribution', eventNumber: 'DIST-1', eventDate: new Date('2023-06-01'),
    description: 'First distribution', totalAmount: '70000.00', status: 'completed',
  } as any);
  const ids: number[] = [];
  for (const [name, paid, back] of [['A', '300000.00', '30000.00'], ['B', '400000.00', '40000.00']]) {
    const commitment: any = await Commitment.create({
      fundId: fund.id, investorEntityId: investor[name], investorClassId: investorClass.id, commitmentAmount: '500000.00',
      commitmentDate: new Date('2023-01-01'), capitalCalled: paid, capitalReturned: back,
      unfundedCommitment: new Decimal(500000).minus(paid).toFixed(2),
    } as any);
    ids.push(commitment.id);
    const owner = { commitmentId: commitment.id, fundId: fund.id, investorEntityId: investor[name], investorClassId: investorClass.id };
    await CapitalAllocation.create({
      ...owner, capitalActivityId: call.id, allocationAmount: paid, percentageOfCommitment: '0.6', percentageOfTotal: '0.5',
      allocationDate: new Date('2023-01-01'), paidAmount: paid, status: 'paid',
    } as any);
    await DistributionAllocation.create({
      ...owner, capitalActivityId: distribution.id, totalDistribution: back, returnOfCapital: back, gain: '0', carriedInterest: '0',
      managementFees: '0', otherFees: '0', expenses: '0', netDistribution: back, percentageOfTotal: '0.5',
      distributionDate: new Date('2023-06-01'), paymentDate: new Date('2023-06-01'), status: 'paid',
    } as any);
  }
  return { fundId: fund.id, classId: investorClass.id, callId: call.id, distributionId: distribution.id, a: ids[0], b: ids[1] };
};

const position = async (commitmentId: number) => {
  const row = (await Commitment.findByPk(commitmentId)) as Commitment;
  return {
    status: row.status, commitment: row.commitmentAmount, paidIn: row.capitalCalled, returned: row.capitalReturned, unfunded: row.unfundedCommitment,
  };
};

const draft = async (body: object) => (await send('post', '/investor-transfers', body).expect(201)).body.data;
const carryOut = async (transferId: number) => {
  await send('post', `/investor-transfers/${transferId}/approve`).expect(200);
  return (await send('post', `/investor-transfers/${transferId}/complete`).expect(200)).body.data;
};

/** What a waterfall of 1,000,000 on 2024-01-01 gives each investor. */
const waterfall = async (fundId: number) => {
  const reply = await send('post', '/waterfall/calculate', { fundId, distributionAmount: '1000000.00', distributionDate: '2024-01-01' }).expect(201);
  const byInvestor = new Map<number, Decimal>();
  for (const event of await DistributionEvent.findAll({ where: { waterfallCalculationId: reply.body.data.calculation.id } })) {
    byInvestor.set(event.investorEntityId, (byInvestor.get(event.investorEntityId) ?? new Decimal(0)).plus(event.distributionAmount));
  }
  return byInvestor;
};

beforeAll(async () => {
  for (const role of ['admin', 'viewer'] as const) {
    const user: any = await User.create({ email: `${role}@transfers.test`, password: 'password123', firstName: role, lastName: 'User', role } as any);
    bearer[role] = `Bearer ${generateToken(user)}`;
  }
  familyId = ((await FundFamily.create({ name: 'F', code: 'TRF', managementCompany: 'Summit GP' } as any)) as any).id;
  for (const name of ['A', 'B', 'C']) {
    investor[name] = ((await InvestorEntity.create({ name: `Investor ${name}`, legalName: name, type: 'institution', domicile: 'US' } as any)) as any).id;
  }
});

describe('a part transfer to a new investor', () => {
  let fund: TestFund;
  let transfer: any;
  let before: Map<number, Decimal>;

  it('previews and drafts the transfer without moving anything', async () => {
    fund = await fundWithHistory('PART');
    before = await waterfall(fund.fundId);
    const terms = { commitmentId: fund.a, transferPercentage: '40', effectiveDate: '2023-12-31' };
    const preview = (await send('post', '/investor-transfers/preview', terms).expect(200)).body.data;
    expect(preview).toEqual({
      commitmentAmount: '200000.00', percentage: '40.0000', capitalCalled: '120000.00', capitalReturned: '12000.00',
      unfundedCommitment: '80000.00', remainingCommitment: '300000.00', refusal: null,
    });

    await send('post', '/investor-transfers', { ...terms, transfereeId: investor.C }, 'viewer').expect(403);
    transfer = await draft({ ...terms, newTransferee: { name: 'Investor D', type: 'institution', domicile: 'US' } });
    expect(transfer).toMatchObject({
      status: 'draft', transferType: 'partial', transferAmount: '200000.00', transferPercentage: '0.4000',
      transferor: { name: 'Investor A' }, transferee: { name: 'Investor D' },
    });
    investor.D = transfer.transfereeId;
    expect(await position(fund.a)).toMatchObject({ commitment: '500000.00', paidIn: '300000.00' });
    await refused(send('post', `/investor-transfers/${transfer.id}/complete`), 'Approve this transfer before completing it');
  });

  it('moves the same share of commitment, paid-in capital, distributions and unfunded on completion', async () => {
    const flows = await fundCashFlows(fund.fundId);
    const done = await carryOut(transfer.id);
    expect(done).toMatchObject({ status: 'completed', metadata: { result: { capitalCalled: '120000.00', capitalReturned: '12000.00', unfundedCommitment: '80000.00' } } });
    const target = done.metadata.result.transfereeCommitmentId;

    expect(await position(fund.a)).toEqual({ status: 'active', commitment: '300000.00', paidIn: '180000.00', returned: '18000.00', unfunded: '120000.00' });
    expect(await position(target)).toEqual({ status: 'active', commitment: '200000.00', paidIn: '120000.00', returned: '12000.00', unfunded: '80000.00' });
    expect((await Commitment.findByPk(target))!).toMatchObject({ investorEntityId: investor.D, investorClassId: fund.classId, fundId: fund.fundId });

    // Each activity keeps its total, now split between the two investors.
    const calls = await CapitalAllocation.findAll({ where: { capitalActivityId: fund.callId }, order: [['commitmentId', 'ASC']] });
    expect(calls.map((row) => [row.commitmentId, row.allocationAmount, row.paidAmount, row.status])).toEqual([
      [fund.a, '180000.00', '180000.00', 'paid'],
      [fund.b, '400000.00', '400000.00', 'paid'],
      [target, '120000.00', '120000.00', 'paid'],
    ]);
    const paidOut = await DistributionAllocation.findAll({ where: { capitalActivityId: fund.distributionId }, order: [['commitmentId', 'ASC']] });
    expect(paidOut.map((row) => [row.commitmentId, row.totalDistribution, row.returnOfCapital, row.status])).toEqual([
      [fund.a, '18000.00', '18000.00', 'paid'],
      [fund.b, '40000.00', '40000.00', 'paid'],
      [target, '12000.00', '12000.00', 'paid'],
    ]);
    expect(await fundCashFlows(fund.fundId)).toEqual(flows);

    await refused(send('post', `/investor-transfers/${transfer.id}/complete`), 'This transfer is already completed');
    await refused(send('post', `/investor-transfers/${transfer.id}/cancel`, {}), 'A completed transfer cannot be cancelled');
  });

  it('leaves the waterfall split as it was, with the transferee taking 40% of what was the transferor\'s', async () => {
    const after = await waterfall(fund.fundId);
    const share = (map: Map<number, Decimal>, name: string) => map.get(investor[name]) ?? new Decimal(0);
    expect(share(after, 'B').toFixed(2)).toBe(share(before, 'B').toFixed(2));
    expect(share(after, 'A').plus(share(after, 'D')).toFixed(2)).toBe(share(before, 'A').toFixed(2));
    expect(share(after, 'D').minus(share(before, 'A').times('0.4')).abs().lte('0.01')).toBe(true);
    const total = [...after.values()].reduce((sum, value) => sum.plus(value), new Decimal(0));
    expect(total.toFixed(2)).toBe('1000000.00');
  });

  it('shows the transfer in the history of both investors', async () => {
    for (const name of ['A', 'D']) {
      const list = (await send('get', `/investor-transfers?investorEntityId=${investor[name]}`).expect(200)).body.data;
      expect(list.map((row: any) => [row.id, row.status])).toContainEqual([transfer.id, 'completed']);
    }
    const others = (await send('get', `/investor-transfers?investorEntityId=${investor.B}`).expect(200)).body.data;
    expect(others.map((row: any) => row.id)).not.toContain(transfer.id);
  });
});

describe('a transfer of the whole commitment to an investor already in the fund', () => {
  it('closes the transferor\'s commitment and adds everything to the transferee\'s', async () => {
    const fund = await fundWithHistory('FULL');
    const flows = await fundCashFlows(fund.fundId);
    const transfer = await draft({ commitmentId: fund.b, transfereeId: investor.A, transferAmount: '500000.00', effectiveDate: '2023-06-01' });
    expect(transfer).toMatchObject({ transferType: 'full', transferPercentage: '1.0000' });
    await carryOut(transfer.id);

    expect(await position(fund.b)).toEqual({ status: 'terminated', commitment: '0.00', paidIn: '0.00', returned: '0.00', unfunded: '0.00' });
    expect(await position(fund.a)).toEqual({ status: 'active', commitment: '1000000.00', paidIn: '700000.00', returned: '70000.00', unfunded: '300000.00' });
    expect(await Commitment.count({ where: { fundId: fund.fundId } })).toBe(2);
    expect((await Commitment.findByPk(fund.b))!.notes).toMatch('Transferred in full to Investor A');

    const calls = await CapitalAllocation.findAll({ where: { capitalActivityId: fund.callId } });
    expect(calls.map((row) => [row.commitmentId, row.allocationAmount, row.paidAmount, row.status])).toEqual([[fund.a, '700000.00', '700000.00', 'paid']]);
    const paidOut = await DistributionAllocation.findAll({ where: { capitalActivityId: fund.distributionId } });
    expect(paidOut.map((row) => [row.commitmentId, row.totalDistribution])).toEqual([[fund.a, '70000.00']]);
    expect(await fundCashFlows(fund.fundId)).toEqual(flows);

    await refused(
      send('post', '/investor-transfers', { commitmentId: fund.b, transfereeId: investor.C, transferPercentage: '100', effectiveDate: '2024-01-01' }),
      'This commitment is terminated, so nothing can be transferred from it'
    );
  });
});

describe('transfers that are refused', () => {
  let fund: TestFund;
  const terms = () => ({ commitmentId: fund.a, transfereeId: investor.C, effectiveDate: '2023-12-31' });

  beforeAll(async () => {
    fund = await fundWithHistory('REFUSE');
  });

  it('refuses more than the commitment, a transfer to oneself and an unclear request', async () => {
    await refused(send('post', '/investor-transfers', { ...terms(), transferAmount: '500000.01' }), /more than the transferor's commitment of 500,000.00/);
    await refused(send('post', '/investor-transfers', { ...terms(), transferPercentage: '100.5' }), 'at most 100');
    await refused(send('post', '/investor-transfers', { ...terms(), transferAmount: '0' }), 'greater than zero');
    await refused(send('post', '/investor-transfers', { ...terms(), transferAmount: '1', transfereeId: investor.A }), 'must be a different investor');
    await refused(send('post', '/investor-transfers', { ...terms(), transferAmount: '1', transferPercentage: '1' }), /transferAmount|transferPercentage/);
    await refused(send('post', '/investor-transfers', { ...terms() }), /transferAmount|transferPercentage/);
    await refused(send('post', '/investor-transfers', { ...terms(), commitmentId: 999999, transferAmount: '1' }), 'Commitment not found', 404);
    expect(await InvestorTransfer.count({ where: { fundId: fund.fundId } })).toBe(0);
  });

  it('refuses a date before the latest completed activity on the commitment', async () => {
    await refused(
      send('post', '/investor-transfers', { ...terms(), transferAmount: '100000', effectiveDate: '2023-05-31' }),
      /cannot take effect on 2023-05-31: DIST-1 of 2023-06-01 is already completed/
    );
    const preview = (await send('post', '/investor-transfers/preview', { commitmentId: fund.a, transferAmount: '100000', effectiveDate: '2023-05-31' }).expect(200)).body.data;
    expect(preview.refusal).toMatch('DIST-1 of 2023-06-01');
  });

  it('refuses while a capital call is outstanding on the commitment, at every step', async () => {
    const transfer = await draft({ ...terms(), transferAmount: '100000' });
    await send('post', `/investor-transfers/${transfer.id}/approve`).expect(200);

    const call: any = await CapitalActivity.create({
      fundId: fund.fundId, eventType: 'capital_call', eventNumber: 'CC-2', eventDate: new Date('2023-11-01'),
      description: 'Second call', totalAmount: '50000.00', status: 'approved',
    } as any);
    const unpaid: any = await CapitalAllocation.create({
      capitalActivityId: call.id, commitmentId: fund.a, fundId: fund.fundId, investorEntityId: investor.A, investorClassId: fund.classId,
      allocationAmount: '50000.00', percentageOfCommitment: '0.1', percentageOfTotal: '1', allocationDate: new Date('2023-11-01'),
      paidAmount: '20000.00', status: 'partial',
    } as any);
    await refused(send('post', `/investor-transfers/${transfer.id}/complete`), /Capital call CC-2 is outstanding on this commitment \(30,000.00 unpaid\)/);
    await refused(send('post', '/investor-transfers', { ...terms(), transferAmount: '1' }), 'Capital call CC-2 is outstanding');
    expect(await position(fund.a)).toMatchObject({ commitment: '500000.00', paidIn: '300000.00' });

    await unpaid.update({ paidAmount: '50000.00', status: 'paid' });
    await Commitment.update({ capitalCalled: '350000.00', unfundedCommitment: '150000.00' }, { where: { id: fund.a } });
    const done = (await send('post', `/investor-transfers/${transfer.id}/complete`).expect(200)).body.data;
    expect(done.status).toBe('completed');
    expect(await position(fund.a)).toMatchObject({ commitment: '400000.00', paidIn: '280000.00', unfunded: '120000.00' });
    expect(await position(done.metadata.result.transfereeCommitmentId)).toMatchObject({ commitment: '100000.00', paidIn: '70000.00', unfunded: '30000.00' });
  });

  it('lets a draft or approved transfer be cancelled, and then moves nothing', async () => {
    const transfer = await draft({ ...terms(), transferAmount: '50000', effectiveDate: '2024-01-01' });
    const cancelled = (await send('post', `/investor-transfers/${transfer.id}/cancel`, { reason: 'Deal fell through' }).expect(200)).body.data;
    expect(cancelled).toMatchObject({ status: 'cancelled', rejectionReason: 'Deal fell through' });
    await refused(send('post', `/investor-transfers/${transfer.id}/approve`), 'Only a draft transfer can be approved');
    expect(await position(fund.a)).toMatchObject({ commitment: '400000.00' });
  });
});
