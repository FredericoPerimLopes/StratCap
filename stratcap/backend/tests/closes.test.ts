import request from 'supertest';
import { Decimal } from 'decimal.js';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { CapitalActivity, Closing, Commitment, EqualizationLine, Fund, FundFamily, InvestorClass, InvestorEntity, User } from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';
import DistributionAllocation from '../src/models/DistributionAllocation';
import { fundCashFlows } from '../src/services/fundWaterfall';
import { equalize, shareOut } from '../src/services/closingEqualization';

// One fund, followed through three closes. Preferred return 8%.
//
// Initial close: A commits 6,000,000 and B 4,000,000.
//   Call 1, due 2024-02-01: 1,000,000 (A 600,000, B 400,000), paid.
//   Call 2, due 2024-07-01: 2,000,000 (A 1,200,000, B 800,000), paid.
//   Distribution, 2024-09-01: 500,000 (A 300,000, B 200,000), all return of capital, paid.
//
// Close 2 on 2024-12-31 at 8%: C commits 5,000,000, so the fund is 15,000,000 and C owes a third
// of every call.
//   Catch-up: 333,333.33 on call 1 and 666,666.67 on call 2 = 1,000,000.00.
//   Interest: 333,333.33 x 8% x 334/365 = 24,401.83 and 666,666.67 x 8% x 183/365 = 26,739.73,
//             51,141.56 in all.
//   Back to A (60%) 600,000.00 capital + 30,684.94 interest, to B (40%) 400,000.00 + 20,456.62.
//   Paid in after: A 1,200,000, B 800,000, C 1,000,000, each 20% of its commitment.
//
// Close 3 on 2025-03-31 at 0%: B increases by 5,000,000, so the fund is 20,000,000 and the
// increase owes a quarter of every call: 250,000 + 500,000 = 750,000, no interest.
//   Back to A 300,000, B 200,000, C 250,000 (their shares of what is paid in).
//   Paid in after: A 900,000, B 1,350,000, C 750,000, each 15% of its commitment.
const bearer: Record<string, string> = {};
let fundId: number;
let classId: number;
const investor: Record<string, number> = {};
const commitment: Record<string, number> = {};

const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object, role = 'admin') =>
  request(app)[method](`/api${path}`).set('Authorization', bearer[role]).send(body);

const refused = async (pending: request.Test, message: string | RegExp, status = 400) => {
  const reply = await pending.expect(status);
  expect(reply.body.error).toMatch(message);
};

const paidCall = async (fund: number, eventNumber: string, eventDate: string, dueDate: string, shares: Array<[string, string]>) => {
  const total = shares.reduce((sum, [, amount]) => sum.plus(amount), new Decimal(0));
  const call: any = await CapitalActivity.create({
    fundId: fund, eventType: 'capital_call', eventNumber, eventDate: new Date(eventDate), dueDate: new Date(dueDate),
    description: eventNumber, totalAmount: total.toFixed(2), status: 'completed',
  } as any);
  for (const [name, amount] of shares) {
    const row = (await Commitment.findByPk(commitment[name])) as Commitment;
    await CapitalAllocation.create({
      capitalActivityId: call.id, commitmentId: row.id, fundId: fund, investorEntityId: row.investorEntityId,
      investorClassId: row.investorClassId, allocationAmount: amount, percentageOfCommitment: '0.1',
      percentageOfTotal: new Decimal(amount).div(total).toFixed(6), allocationDate: new Date(eventDate),
      paidAmount: amount, status: 'paid',
    } as any);
    const capitalCalled = new Decimal(row.capitalCalled).plus(amount);
    await row.update({ capitalCalled: capitalCalled.toFixed(2), unfundedCommitment: new Decimal(row.commitmentAmount).minus(capitalCalled).toFixed(2) });
  }
  return call.id as number;
};

/** Approve, collect or pay out every allocation, and complete: the path every activity takes. */
const settle = async (activityId: number, paidOn = '2025-01-10') => {
  await send('put', `/capital-activities/${activityId}/approve`).expect(200);
  const activity = (await CapitalActivity.findByPk(activityId)) as CapitalActivity;
  if (activity.eventType === 'capital_call') {
    for (const allocation of await CapitalAllocation.findAll({ where: { capitalActivityId: activityId } })) {
      await send('put', `/capital-allocations/${allocation.id}/payment`, { amountReceived: allocation.allocationAmount, paidDate: paidOn }).expect(200);
    }
  } else {
    for (const allocation of await DistributionAllocation.findAll({ where: { capitalActivityId: activityId } })) {
      await send('put', `/distribution-allocations/${allocation.id}/payment`, { paymentDate: paidOn }).expect(200);
    }
  }
  await send('post', `/capital-activities/${activityId}/complete`).expect(200);
};

const position = async (name: string) => {
  const row = (await Commitment.findByPk(commitment[name])) as Commitment;
  return {
    status: row.status, commitment: row.commitmentAmount, paidIn: row.capitalCalled, unfunded: row.unfundedCommitment,
    returned: row.capitalReturned,
  };
};

const newClose = async (closingDate: string, extra: object = {}) =>
  (await send('post', '/closings', { fundId, closingDate, ...extra }).expect(201)).body.data;

beforeAll(async () => {
  for (const role of ['admin', 'viewer'] as const) {
    const user: any = await User.create({ email: `${role}@closes.test`, password: 'password123', firstName: role, lastName: 'User', role } as any);
    bearer[role] = `Bearer ${generateToken(user)}`;
  }
  const family: any = await FundFamily.create({ name: 'F', code: 'CLS', managementCompany: 'M' } as any);
  const fund: any = await Fund.create({
    fundFamilyId: family.id, name: 'Later Close Fund', code: 'LCF', type: 'master', vintage: 2024, targetSize: '20000000',
    managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD',
  } as any);
  fundId = fund.id;
  classId = ((await InvestorClass.create({
    fundId, name: 'LP', code: 'LP', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', isDefault: true,
  } as any)) as any).id;
  for (const name of ['A', 'B', 'C', 'D']) {
    investor[name] = ((await InvestorEntity.create({ name: `Investor ${name}`, legalName: name, type: 'institution', domicile: 'US' } as any)) as any).id;
  }
  for (const [name, amount] of [['A', '6000000'], ['B', '4000000']]) {
    const reply = await send('post', '/commitments', {
      fundId, investorEntityId: investor[name], commitmentAmount: amount, commitmentDate: '2024-01-01',
    }).expect(201);
    commitment[name] = reply.body.data.id;
  }
});

describe('the arithmetic of a true-up', () => {
  it('shares out to the cent, the largest remainders taking the odd cents', () => {
    const shares = shareOut(new Decimal('100.00'), [new Decimal(1), new Decimal(1), new Decimal(1)]);
    expect(shares.map((share) => share.toFixed(2))).toEqual(['33.34', '33.33', '33.33']);
    expect(shareOut(new Decimal('0.00'), [new Decimal(1)]).map(String)).toEqual(['0']);
  });

  it('charges nothing when no capital was called before the close', () => {
    const result = equalize({ closeDate: '2024-12-31', rate: '0.08', calls: [], existing: [{ commitmentId: 1, amount: '100' }], lines: [{ commitmentId: 2, amount: '50' }] });
    expect(result.rows).toEqual([]);
    expect(result.capital.toFixed(2)).toBe('0.00');
  });

  it('keeps a commitment\'s catch-up over many calls within half a cent of its exact share', () => {
    const calls = [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, date: '2024-01-01', shares: new Map([[1, new Decimal('1000.01')], [2, new Decimal('333.33')]]) }));
    const result = equalize({
      closeDate: '2024-12-31', rate: '0', calls,
      existing: [{ commitmentId: 1, amount: '3000' }, { commitmentId: 2, amount: '1000' }],
      lines: [{ commitmentId: 3, amount: '3000' }],
    });
    const charged = result.rows.filter((row) => row.kind === 'catch_up').reduce((sum, row) => sum.plus(row.capital), new Decimal(0));
    const refunded = result.rows.filter((row) => row.kind === 'refund').reduce((sum, row) => sum.plus(row.capital), new Decimal(0));
    const exact = new Decimal('1333.34').times(7).times(3000).div(7000);
    expect(charged.minus(exact).abs().lte('0.005')).toBe(true);
    expect(refunded.toFixed(2)).toBe(charged.toFixed(2));
  });
});

describe('closes of a fund', () => {
  let initial: any;
  let close2: any;

  it('makes the first close the initial close and assigns the fund\'s commitments to it', async () => {
    initial = await newClose('2024-01-01');
    expect(initial).toMatchObject({ closingNumber: 1, closingType: 'initial', status: 'completed', totalCommitments: '10000000.00' });
    expect((await Commitment.findByPk(commitment.A))!.closingId).toBe(initial.id);
    await refused(send('patch', `/closings/${initial.id}`, { notes: 'x' }), 'The initial close cannot be changed', 409);
    await refused(send('get', `/closings/${initial.id}/equalization`), 'nothing before it to equalize');

    await paidCall(fundId, 'CC-1', '2024-01-15', '2024-02-01', [['A', '600000.00'], ['B', '400000.00']]);
    await paidCall(fundId, 'CC-2', '2024-06-01', '2024-07-01', [['A', '1200000.00'], ['B', '800000.00']]);
    const distribution: any = await CapitalActivity.create({
      fundId, eventType: 'distribution', eventNumber: 'DIST-1', eventDate: new Date('2024-09-01'), description: 'DIST-1',
      totalAmount: '500000.00', status: 'completed',
    } as any);
    for (const [name, amount] of [['A', '300000.00'], ['B', '200000.00']]) {
      await DistributionAllocation.create({
        capitalActivityId: distribution.id, commitmentId: commitment[name], fundId, investorEntityId: investor[name], investorClassId: classId,
        totalDistribution: amount, returnOfCapital: amount, gain: '0', carriedInterest: '0', managementFees: '0', otherFees: '0', expenses: '0',
        netDistribution: amount, percentageOfTotal: '0.5', distributionDate: new Date('2024-09-01'), status: 'paid',
      } as any);
      await Commitment.update({ capitalReturned: amount }, { where: { id: commitment[name] } });
    }
  });

  it('opens a later close as a draft at the fund\'s preferred return, one at a time', async () => {
    await refused(send('post', '/closings', { fundId, closingDate: '2023-12-31' }), 'cannot be dated before the initial close');
    await refused(send('post', '/closings', { fundId, closingDate: '2024-12-31', equalizationInterestRate: 1.5 }), /fraction between 0 and 1/);
    await send('post', '/closings', { fundId, closingDate: '2024-12-31' }, 'viewer').expect(403);
    close2 = await newClose('2024-12-31');
    expect(close2).toMatchObject({ closingNumber: 2, closingType: 'subsequent', status: 'draft', equalizationInterestRate: '0.0800' });
    await refused(send('post', '/closings', { fundId, closingDate: '2025-01-31' }), 'already has a close that is not finalized');
    await refused(send('post', `/closings/${close2.id}/finalize`), 'This close has no commitments yet');

    const changed = await send('patch', `/closings/${close2.id}`, { equalizationInterestRate: 0 }).expect(200);
    expect(changed.body.data.equalizationInterestRate).toBe('0.0000');
    await send('patch', `/closings/${close2.id}`, { equalizationInterestRate: '0.08' }).expect(200);
  });

  it('holds a new investor as pending until the close is finalized, and previews the true-up', async () => {
    const line = await send('post', `/closings/${close2.id}/commitments`, { investorEntityId: investor.C, amount: '5000000.00' }).expect(201);
    expect(line.body.data).toMatchObject({ lineType: 'new', amount: '5000000.00' });
    commitment.C = line.body.data.commitmentId;
    expect(await position('C')).toMatchObject({ status: 'pending', commitment: '5000000.00', paidIn: '0.00' });
    await refused(send('post', `/closings/${close2.id}/commitments`, { investorEntityId: investor.C, amount: '1' }), 'already in this close');

    const preview = (await send('get', `/closings/${close2.id}/equalization`).expect(200)).body.data;
    expect(preview).toMatchObject({
      totalCommitmentsBefore: '10000000.00', totalCommitmentsAfter: '15000000.00', catchUp: '1000000.00', interest: '51141.56', blockers: [],
    });
    expect(preview.calls).toEqual([
      expect.objectContaining({ eventNumber: 'CC-1', interestFrom: '2024-02-01', days: 334, paidIn: '1000000.00', catchUp: '333333.33', interest: '24401.83' }),
      expect.objectContaining({ eventNumber: 'CC-2', interestFrom: '2024-07-01', days: 183, paidIn: '2000000.00', catchUp: '666666.67', interest: '26739.73' }),
    ]);
    const row = (name: string) => preview.investors.find((entry: any) => entry.commitmentId === commitment[name]);
    expect(row('C')).toMatchObject({ role: 'new', catchUp: '1000000.00', interestCharged: '51141.56', paidInAfter: '1000000.00', calledPercentAfter: '20.0000' });
    expect(row('A')).toMatchObject({ role: 'existing', refund: '600000.00', interestReceived: '30684.94', paidInAfter: '1200000.00', calledPercentAfter: '20.0000' });
    expect(row('B')).toMatchObject({ role: 'existing', refund: '400000.00', interestReceived: '20456.62', paidInAfter: '800000.00', calledPercentAfter: '20.0000' });
    // A preview records nothing.
    expect(await EqualizationLine.count()).toBe(0);
  });

  it('refuses to finalize while a capital call is open', async () => {
    const draft: any = await CapitalActivity.create({
      fundId, eventType: 'capital_call', eventNumber: 'CC-3', eventDate: new Date('2024-12-15'), description: 'CC-3', totalAmount: '100.00', status: 'draft',
    } as any);
    await refused(send('post', `/closings/${close2.id}/finalize`), /Capital call CC-3 is a draft/);
    await draft.update({ status: 'approved' });
    const unpaid: any = await CapitalAllocation.create({
      capitalActivityId: draft.id, commitmentId: commitment.A, fundId, investorEntityId: investor.A, investorClassId: classId,
      allocationAmount: '100.00', percentageOfCommitment: '0', percentageOfTotal: '1', allocationDate: new Date('2024-12-15'), status: 'notified',
    } as any);
    await refused(send('post', `/closings/${close2.id}/finalize`), /Capital call CC-3 has 1 unpaid allocation/);
    await unpaid.destroy();
    await draft.destroy();
  });

  it('finalizes into a draft equalization call and a draft equalization distribution', async () => {
    const reply = (await send('post', `/closings/${close2.id}/finalize`).expect(200)).body.data;
    expect(reply.closing).toMatchObject({ status: 'completed', totalCommitments: '15000000.00', newCommitments: '5000000.00' });
    expect(reply.capitalCall).toMatchObject({ eventType: 'capital_call', eventNumber: 'EQ-CALL-2', status: 'draft', totalAmount: '1051141.56', baseAmount: '1000000.00' });
    expect(reply.distribution).toMatchObject({ eventType: 'distribution', eventNumber: 'EQ-DIST-2', status: 'draft', totalAmount: '1051141.56' });

    const owed = await CapitalAllocation.findAll({ where: { capitalActivityId: reply.capitalCall.id } });
    expect(owed.map((row) => [row.commitmentId, row.allocationAmount, row.fees, row.calculations?.equalization.catchUp])).toEqual([
      [commitment.C, '1051141.56', { equalizationInterest: '51141.56' }, '1000000.00'],
    ]);
    const due = await DistributionAllocation.findAll({ where: { capitalActivityId: reply.distribution.id }, order: [['commitmentId', 'ASC']] });
    expect(due.map((row) => [row.commitmentId, row.totalDistribution, row.returnOfCapital, row.gain])).toEqual([
      [commitment.A, '630684.94', '600000.00', '30684.94'],
      [commitment.B, '420456.62', '400000.00', '20456.62'],
    ]);

    // The commitment is live, but no money has moved yet.
    expect(await position('C')).toMatchObject({ status: 'active', paidIn: '0.00', unfunded: '5000000.00' });
    expect(await position('A')).toMatchObject({ paidIn: '1800000.00' });
  });

  it('refuses to finalize twice, to edit a finalized close, and to remove its activities one by one', async () => {
    await refused(send('post', `/closings/${close2.id}/finalize`), 'Close 2 is finalized and cannot be finalized again', 409);
    await refused(send('patch', `/closings/${close2.id}`, { equalizationInterestRate: '0.05' }), 'Close 2 is finalized and cannot be changed', 409);
    await refused(send('post', `/closings/${close2.id}/commitments`, { investorEntityId: investor.D, amount: '1000000' }), 'finalized and cannot be changed', 409);
    await refused(send('delete', `/closings/${close2.id}`), 'finalized and cannot be deleted', 409);
    const call = (await CapitalActivity.findOne({ where: { fundId, eventNumber: 'EQ-CALL-2' } })) as CapitalActivity;
    const removed = await send('delete', `/capital-activities/${call.id}`).expect(400);
    expect(removed.body.error).toMatch('EQ-CALL-2 is the equalization of a finalized close');
    const cancelled = await send('put', `/capital-activities/${call.id}/cancel`, { reason: 'x' }).expect(400);
    expect(cancelled.body.error).toMatch('cannot be cancelled on its own');
  });

  it('reopens a finalized close while its two activities are still drafts', async () => {
    await send('post', `/closings/${close2.id}/reopen`).expect(200);
    expect(await position('C')).toMatchObject({ status: 'pending' });
    expect(await CapitalActivity.count({ where: { fundId, eventNumber: ['EQ-CALL-2', 'EQ-DIST-2'] } })).toBe(0);
    expect(await EqualizationLine.count()).toBe(0);
    await send('post', `/closings/${close2.id}/finalize`).expect(200);
    expect(await CapitalActivity.count({ where: { fundId, eventNumber: ['EQ-CALL-2', 'EQ-DIST-2'], status: 'draft' } })).toBe(2);
  });

  it('leaves every investor at the same called percentage once the two activities complete', async () => {
    const call = (await CapitalActivity.findOne({ where: { fundId, eventNumber: 'EQ-CALL-2' } })) as CapitalActivity;
    const distribution = (await CapitalActivity.findOne({ where: { fundId, eventNumber: 'EQ-DIST-2' } })) as CapitalActivity;

    // A part payment settles interest first, so only what is above the interest counts as capital.
    await send('put', `/capital-activities/${call.id}/approve`).expect(200);
    const allocation = (await CapitalAllocation.findOne({ where: { capitalActivityId: call.id } })) as CapitalAllocation;
    await send('put', `/capital-allocations/${allocation.id}/payment`, { amountReceived: '51141.56', paidDate: '2025-01-05' }).expect(200);
    expect(await position('C')).toMatchObject({ paidIn: '0.00', unfunded: '5000000.00' });
    await refused(send('post', `/closings/${close2.id}/reopen`), 'EQ-CALL-2 is already approved');
    await send('put', `/capital-allocations/${allocation.id}/payment`, { amountReceived: '1000000.00', paidDate: '2025-01-10' }).expect(200);
    await send('post', `/capital-activities/${call.id}/complete`).expect(200);
    await settle(distribution.id);

    // Interest is not capital: it is in neither paid-in capital nor unfunded commitment.
    expect(await position('A')).toEqual({ status: 'active', commitment: '6000000.00', paidIn: '1200000.00', unfunded: '4800000.00', returned: '300000.00' });
    expect(await position('B')).toEqual({ status: 'active', commitment: '4000000.00', paidIn: '800000.00', unfunded: '3200000.00', returned: '200000.00' });
    expect(await position('C')).toEqual({ status: 'active', commitment: '5000000.00', paidIn: '1000000.00', unfunded: '4000000.00', returned: '0.00' });

    const listed = (await send('get', `/commitments?fundId=${fundId}`).expect(200)).body.data.commitments;
    const called = Object.fromEntries(listed.map((row: any) => [row.id, row.calledAmount]));
    expect(called).toEqual({ [commitment.A]: '1200000.00', [commitment.B]: '800000.00', [commitment.C]: '1000000.00' });

    // The fund called 3,000,000 and distributed 500,000. The true-up moved capital between investors only.
    expect(await fundCashFlows(fundId)).toEqual([
      { date: '2024-01-15', type: 'contribution', amount: '1000000.00' },
      { date: '2024-06-01', type: 'contribution', amount: '2000000.00' },
      { date: '2024-09-01', type: 'distribution', amount: '500000.00' },
    ]);

    const recorded = (await send('get', `/closings/${close2.id}/equalization`).expect(200)).body.data;
    expect(recorded.activities).toMatchObject({ call: { eventNumber: 'EQ-CALL-2', status: 'completed' }, distribution: { eventNumber: 'EQ-DIST-2', status: 'completed' } });
    expect(recorded.investors.find((row: any) => row.commitmentId === commitment.C)).toMatchObject({ role: 'new', catchUp: '1000000.00', interestCharged: '51141.56' });
  });

  it('trues up an increase at a rate of zero, against what each investor now has paid in', async () => {
    const close3 = await newClose('2025-03-31', { equalizationInterestRate: '0' });
    expect(close3).toMatchObject({ closingNumber: 3, equalizationInterestRate: '0.0000' });
    const line = await send('post', `/closings/${close3.id}/commitments`, { investorEntityId: investor.B, amount: '5000000' }).expect(201);
    expect(line.body.data).toMatchObject({ lineType: 'increase', commitmentId: commitment.B });
    // The increase waits for the close.
    expect(await position('B')).toMatchObject({ commitment: '4000000.00' });

    const reply = (await send('post', `/closings/${close3.id}/finalize`).expect(200)).body.data;
    expect(reply.capitalCall).toMatchObject({ eventNumber: 'EQ-CALL-3', totalAmount: '750000.00' });
    expect(await position('B')).toMatchObject({ commitment: '9000000.00', paidIn: '800000.00', unfunded: '8200000.00' });
    const owed = await CapitalAllocation.findAll({ where: { capitalActivityId: reply.capitalCall.id } });
    expect(owed.map((row) => [row.commitmentId, row.allocationAmount, row.fees])).toEqual([[commitment.B, '750000.00', { equalizationInterest: '0.00' }]]);
    const due = await DistributionAllocation.findAll({ where: { capitalActivityId: reply.distribution.id }, order: [['commitmentId', 'ASC']] });
    expect(due.map((row) => [row.commitmentId, row.totalDistribution, row.gain])).toEqual([
      [commitment.A, '300000.00', '0.00'],
      [commitment.B, '200000.00', '0.00'],
      [commitment.C, '250000.00', '0.00'],
    ]);

    await settle(reply.capitalCall.id, '2025-04-05');
    await settle(reply.distribution.id, '2025-04-05');
    expect(await position('A')).toMatchObject({ commitment: '6000000.00', paidIn: '900000.00', unfunded: '5100000.00' });
    expect(await position('B')).toMatchObject({ commitment: '9000000.00', paidIn: '1350000.00', unfunded: '7650000.00' });
    expect(await position('C')).toMatchObject({ commitment: '5000000.00', paidIn: '750000.00', unfunded: '4250000.00' });
    for (const name of ['A', 'B', 'C']) {
      const { commitment: amount, paidIn } = await position(name);
      expect(new Decimal(paidIn).minus(new Decimal(amount).times('0.15')).abs().lte('0.01')).toBe(true);
    }
    expect((await fundCashFlows(fundId)).filter((flow) => flow.type === 'contribution').map((flow) => flow.amount)).toEqual(['1000000.00', '2000000.00']);

    const list = (await send('get', `/closings?fundId=${fundId}`).expect(200)).body.data;
    expect(list.closings.map((row: any) => [row.closingNumber, row.closingType, row.status, row.added])).toEqual([
      [1, 'initial', 'completed', '10000000.00'],
      [2, 'subsequent', 'completed', '5000000.00'],
      [3, 'subsequent', 'completed', '5000000.00'],
    ]);
    expect(list.unassigned).toEqual({ count: 0, amount: '0.00' });
  });

  it('deletes a draft close with the pending commitments it held', async () => {
    const close4 = await newClose('2025-06-30');
    const line = await send('post', `/closings/${close4.id}/commitments`, { investorEntityId: investor.D, amount: '1000000' }).expect(201);
    const pending = line.body.data.commitmentId;
    await send('delete', `/closings/${close4.id}/commitments/${line.body.data.id}`).expect(200);
    expect(await Commitment.findByPk(pending)).toBeNull();
    await send('post', `/closings/${close4.id}/commitments`, { investorEntityId: investor.D, amount: '2000000' }).expect(201);
    await send('delete', `/closings/${close4.id}`).expect(200);
    expect(await Commitment.count({ where: { fundId, investorEntityId: investor.D } })).toBe(0);
    expect(await Closing.count({ where: { fundId } })).toBe(3);
  });
});
