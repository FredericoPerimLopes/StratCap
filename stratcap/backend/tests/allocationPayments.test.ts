import request from 'supertest';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { CapitalActivity, Commitment, Fund, FundFamily, InvestorClass, InvestorEntity, User } from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';
import DistributionAllocation from '../src/models/DistributionAllocation';

const bearer: Record<string, string> = {};
let fundId: number;
let owner: { commitmentId: number; fundId: number; investorEntityId: number; investorClassId: number };

beforeAll(async () => {
  for (const role of ['admin', 'viewer'] as const) {
    const user: any = await User.create({
      email: `${role}@payments.test`, password: 'password123', firstName: role, lastName: 'User', role,
    } as any);
    bearer[role] = `Bearer ${generateToken(user)}`;
  }
  const family: any = await FundFamily.create({ name: 'F', code: 'PAY', managementCompany: 'M' } as any);
  const fund: any = await Fund.create({
    fundFamilyId: family.id, name: 'Fund', code: 'PAY1', type: 'master', vintage: 2024, targetSize: '1000000',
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

const send = (method: 'put' | 'post' | 'get', path: string, body: object = {}, as: 'admin' | 'viewer' = 'admin') =>
  request(app)[method](`/api${path}`).set('Authorization', bearer[as]).send(body);
const commitment = async (): Promise<any> => Commitment.findByPk(owner.commitmentId);

describe('capital call payments', () => {
  const call = async (eventNumber: string, status = 'approved', allocationStatus = 'notified') => {
    const activity: any = await CapitalActivity.create({
      fundId, eventType: 'capital_call', eventNumber, eventDate: new Date('2024-02-01'),
      description: 'call', totalAmount: '1000', baseAmount: '1000', status,
    } as any);
    const allocation: any = await CapitalAllocation.create({
      ...owner, capitalActivityId: activity.id, allocationAmount: '1000', status: allocationStatus,
      percentageOfCommitment: '1', percentageOfTotal: '1', allocationDate: new Date('2024-02-01'),
      dueDate: new Date('2024-03-01'),
    } as any);
    return { activity, allocation };
  };
  const pay = (id: number, body: object, as: 'admin' | 'viewer' = 'admin') =>
    send('put', `/capital-allocations/${id}/payment`, { paidDate: '2024-02-15', ...body }, as);

  it('adds each amount received to the total: partial, then paid', async () => {
    const { activity, allocation } = await call('CC-PAY');
    const calledBefore = Number((await commitment()).capitalCalled);

    await pay(allocation.id, { amountReceived: '400.00', notes: 'wire 1' }).expect(200);
    await allocation.reload();
    expect(allocation.status).toBe('partial');
    expect(allocation.paidAmount).toBe('400.00');
    expect(allocation.notes).toBe('wire 1');
    expect(Number((await commitment()).capitalCalled) - calledBefore).toBe(400);
    await send('post', `/capital-activities/${activity.id}/complete`).expect(400);

    await pay(allocation.id, { amountReceived: '600', paidDate: '2024-02-20' }).expect(200);
    await allocation.reload();
    expect(allocation.status).toBe('paid');
    expect(allocation.paidAmount).toBe('1000.00');
    expect(new Date(allocation.paidDate).toISOString().slice(0, 10)).toBe('2024-02-20');
    expect(Number((await commitment()).capitalCalled) - calledBefore).toBe(1000);

    const shown = await send('get', `/capital-activities/${activity.id}`).expect(200);
    expect(shown.body.allocations[0]).toMatchObject({ status: 'paid', paidAmount: '1000.00' });
    await send('post', `/capital-activities/${activity.id}/complete`).expect(200);
  });

  it('refuses an overpayment and leaves the allocation as it was', async () => {
    const { allocation } = await call('CC-OVER');
    const calledBefore = (await commitment()).capitalCalled;
    await pay(allocation.id, { amountReceived: '400' }).expect(200);

    const instalment = await pay(allocation.id, { amountReceived: '600.01' }).expect(400);
    expect(instalment.body.error).toContain('more than the 1000.00 due');
    expect(instalment.body.error).toContain('600.00 is outstanding');
    const total = await pay(allocation.id, { paidAmount: '1000.01' }).expect(400);
    expect(total.body.error).toContain('more than the 1000.00 due');

    await allocation.reload();
    expect(allocation.status).toBe('partial');
    expect(allocation.paidAmount).toBe('400.00');
    expect(Number((await commitment()).capitalCalled) - Number(calledBefore)).toBe(400);
  });

  it('refuses an amount that is not positive, and an unclear request', async () => {
    const { allocation } = await call('CC-BAD');
    for (const amountReceived of ['0', '0.00', '-5', '1.005', 'abc']) {
      await pay(allocation.id, { amountReceived }).expect(400);
    }
    await pay(allocation.id, { amountReceived: '100', paidAmount: '100' }).expect(400);
    await pay(allocation.id, {}).expect(400);
    await pay(allocation.id, { amountReceived: '100', paidDate: 'not a date' }).expect(400);
    await send('put', '/capital-allocations/999999/payment', { amountReceived: '1', paidDate: '2024-02-15' }).expect(404);
    await allocation.reload();
    expect(allocation.status).toBe('notified');
    expect(allocation.paidAmount).toBeNull();
  });

  it('still takes the total paid to date', async () => {
    const { allocation } = await call('CC-TOTAL');
    await pay(allocation.id, { paidAmount: '400' }).expect(200);
    await pay(allocation.id, { paidAmount: '400' }).expect(400);
    await pay(allocation.id, { paidAmount: '1000' }).expect(200);
    expect(((await allocation.reload()) as any).status).toBe('paid');
  });

  it('refuses a payment on a waived allocation, an unapproved call and from a viewer', async () => {
    const waived = await call('CC-WAIVED', 'approved', 'waived');
    const refused = await pay(waived.allocation.id, { amountReceived: '100' }).expect(400);
    expect(refused.body.error).toBe('This capital allocation is waived, so no payment is due');

    const draft = await call('CC-DRAFT', 'draft', 'pending');
    const early = await pay(draft.allocation.id, { amountReceived: '100' }).expect(400);
    expect(early.body.error).toBe('This capital call is not approved yet. Approve it before recording payments.');
    expect(((await draft.allocation.reload()) as any).status).toBe('pending');

    const open = await call('CC-VIEWER');
    await pay(open.allocation.id, { amountReceived: '100' }, 'viewer').expect(403);
    expect(((await open.allocation.reload()) as any).paidAmount).toBeNull();
  });
});

describe('distribution payouts', () => {
  const distribution = async (eventNumber: string, status = 'approved', allocationStatus = 'approved') => {
    const activity: any = await CapitalActivity.create({
      fundId, eventType: 'distribution', eventNumber, eventDate: new Date('2024-06-01'),
      description: 'distribution', totalAmount: '500', status,
    } as any);
    const allocation: any = await DistributionAllocation.create({
      ...owner, capitalActivityId: activity.id, totalDistribution: '500', returnOfCapital: '300', gain: '200',
      carriedInterest: '0', managementFees: '0', otherFees: '0', expenses: '0', netDistribution: '500',
      percentageOfTotal: '1', distributionDate: new Date('2024-06-01'), status: allocationStatus,
    } as any);
    return { activity, allocation };
  };
  const payOut = (id: number, as: 'admin' | 'viewer' = 'admin') =>
    send('put', `/distribution-allocations/${id}/payment`, { paymentDate: '2024-06-10', notes: 'wire out' }, as);

  it('pays an approved allocation out once, in full, and then the distribution completes', async () => {
    const { activity, allocation } = await distribution('DIST-PAY');
    const returnedBefore = Number((await commitment()).capitalReturned);
    await send('post', `/capital-activities/${activity.id}/complete`).expect(400);
    await payOut(allocation.id, 'viewer').expect(403);

    await payOut(allocation.id).expect(200);
    await allocation.reload();
    expect(allocation.status).toBe('paid');
    expect(new Date(allocation.paymentDate).toISOString().slice(0, 10)).toBe('2024-06-10');
    expect(allocation.notes).toBe('wire out');
    expect(Number((await commitment()).capitalReturned) - returnedBefore).toBe(300);

    const again = await payOut(allocation.id).expect(400);
    expect(again.body.error).toBe('This distribution allocation is already paid');
    expect(Number((await commitment()).capitalReturned) - returnedBefore).toBe(300);
    await send('post', `/capital-activities/${activity.id}/complete`).expect(200);
  });

  it('refuses a payout on a cancelled allocation and on an unapproved distribution', async () => {
    const cancelled = await distribution('DIST-CANCELLED', 'cancelled', 'cancelled');
    await payOut(cancelled.allocation.id).expect(400);

    const draft = await distribution('DIST-DRAFT', 'draft', 'pending');
    const early = await payOut(draft.allocation.id).expect(400);
    expect(early.body.error).toBe('This distribution is not approved yet. Approve it before recording payouts.');
    expect(((await draft.allocation.reload()) as any).status).toBe('pending');
  });
});
