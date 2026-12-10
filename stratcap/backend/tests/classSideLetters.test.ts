import request from 'supertest';
import { Decimal } from 'decimal.js';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import {
  CapitalActivity,
  Commitment,
  FeeCharge,
  Fund,
  FundFamily,
  InvestorClass,
  InvestorEntity,
  User,
} from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';
import DistributionAllocation from '../src/models/DistributionAllocation';
import WaterfallCalculationService from '../src/services/WaterfallCalculationService';
import { createDistributionFromCalculation } from '../src/services/waterfallDistribution';

const bearer: Record<string, string> = {};
const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object, role = 'manager') =>
  request(app)[method](`/api${path}`).set('Authorization', bearer[role]).send(body);

let familyId: number;
let managerId: number;

beforeAll(async () => {
  for (const role of ['admin', 'manager', 'analyst', 'viewer'] as const) {
    const user: any = await User.create({
      email: `${role}@class-sl.test`,
      password: 'password123',
      firstName: role,
      lastName: 'User',
      role,
    } as any);
    bearer[role] = `Bearer ${generateToken(user)}`;
    if (role === 'manager') managerId = user.id;
  }
  const family: any = await FundFamily.create({
    name: 'Terms & Side Letters Family',
    code: 'TSL',
    managementCompany: 'TSL GP LLC',
  } as any);
  familyId = family.id;
});

async function createFund(code: string, extra: Record<string, unknown> = {}) {
  return (await Fund.create({
    fundFamilyId: familyId,
    name: `Fund ${code}`,
    code,
    type: 'master',
    vintage: 2025,
    targetSize: '10000000',
    managementFeeRate: '0.02',
    carriedInterestRate: '0.20',
    preferredReturnRate: '0.08',
    currency: 'USD',
    ...extra,
  } as any)) as Fund;
}

async function createInvestor(name: string) {
  return (await InvestorEntity.create({
    name,
    legalName: `${name} LP`,
    type: 'institution',
    domicile: 'US',
  } as any)) as InvestorEntity;
}

describe('InvestorClass CRUD', () => {
  it('supports create, list with commitment counts, update, single default, validation, and delete guard', async () => {
    const fund = await createFund('CLS');

    const createdA = await send('post', `/funds/${fund.id}/investor-classes`, {
      name: 'Class A Standard',
      code: 'CL-A',
      managementFeeRate: '0.02',
      carriedInterestRate: '0.20',
      preferredReturnRate: '0.08',
      minCommitment: '100000',
      maxCommitment: '5000000',
      isDefault: true,
      priority: 1,
    }, 'analyst').expect(201);
    const classAId = createdA.body.data.id;
    expect(createdA.body.data).toMatchObject({ code: 'CL-A', isDefault: true, commitmentCount: 0 });

    // Duplicate code on same fund -> 409
    await send('post', `/funds/${fund.id}/investor-classes`, {
      name: 'Duplicate',
      code: 'CL-A',
      managementFeeRate: '0.02',
      carriedInterestRate: '0.20',
      preferredReturnRate: '0.08',
    }).expect(409);

    // minCommitment > maxCommitment -> 400
    await send('post', `/funds/${fund.id}/investor-classes`, {
      name: 'Bad Limits',
      code: 'BAD',
      managementFeeRate: '0.02',
      carriedInterestRate: '0.20',
      preferredReturnRate: '0.08',
      minCommitment: '500000',
      maxCommitment: '100000',
    }).expect(400);

    // Rate out of range -> 400
    await send('post', `/funds/${fund.id}/investor-classes`, {
      name: 'Bad Rate',
      code: 'BADR',
      managementFeeRate: '1.5',
      carriedInterestRate: '0.20',
      preferredReturnRate: '0.08',
    }).expect(400);

    // Creating a second default class clears isDefault on Class A.
    const createdB = await send('post', `/funds/${fund.id}/investor-classes`, {
      name: 'Class B Anchor',
      code: 'CL-B',
      managementFeeRate: '0.015',
      carriedInterestRate: '0.15',
      preferredReturnRate: '0.09',
      catchUpRate: '0.80',
      isDefault: true,
      priority: 2,
    }).expect(201);
    const classBId = createdB.body.data.id;

    // Attach one commitment to Class A.
    const inv = await createInvestor('Class Test LP');
    await send('post', '/commitments', {
      fundId: fund.id,
      investorEntityId: inv.id,
      investorClassId: classAId,
      commitmentAmount: '500000',
      commitmentDate: '2025-01-01',
    }).expect(201);

    const listRes = await send('get', `/funds/${fund.id}/investor-classes`, undefined, 'viewer').expect(200);
    expect(listRes.body.data).toHaveLength(2);
    const rowA = listRes.body.data.find((c: any) => c.id === classAId);
    const rowB = listRes.body.data.find((c: any) => c.id === classBId);
    expect(rowA.isDefault).toBe(false);
    expect(rowA.commitmentCount).toBe(1);
    expect(rowB.isDefault).toBe(true);
    expect(rowB.commitmentCount).toBe(0);

    // Update Class B rate and switch default back to Class A.
    const patched = await send('patch', `/investor-classes/${classBId}`, {
      managementFeeRate: '0.0125',
      description: 'Updated anchor tier',
    }).expect(200);
    expect(new Decimal(patched.body.data.managementFeeRate).toFixed(4)).toBe('0.0125');

    await send('patch', `/investor-classes/${classAId}`, { isDefault: true }).expect(200);
    expect((await InvestorClass.findByPk(classBId))!.isDefault).toBe(false);

    // Analyst cannot delete; manager cannot delete Class A while in use (409); manager CAN delete unused Class B.
    await send('delete', `/investor-classes/${classBId}`, undefined, 'analyst').expect(403);
    await send('delete', `/investor-classes/${classAId}`, undefined, 'manager').expect(409);
    await send('delete', `/investor-classes/${classBId}`, undefined, 'manager').expect(200);
  });
});

describe('Management fees with class rates and commitment side letters', () => {
  it('applies precedence (side letter > class > fund), discounts, and waivers with exact cents', async () => {
    // Full year 2026-01-01..2026-12-31 = 365 days -> days/365 = 1.0000 exact!
    // Fund rate = 2.00% (0.02). Five commitments of $1,000,000 each:
    //   1. Inv Standard (Class Std 2.0%, no override):            1,000,000 * 0.02   = 20,000.00 (source: fund)
    //   2. Inv ClassDisc (Class Anchor 1.5%, no override):        1,000,000 * 0.015  = 15,000.00 (source: investor_class)
    //   3. Inv SideDisc (Class Std, feeDiscount 25%):             1,000,000 * 0.015  = 15,000.00 (source: side_letter)
    //   4. Inv SideOverride (Class Anchor 1.5%, SL rate 1% + 10% disc -> 0.9%): 1,000,000 * 0.009 = 9,000.00 (source: side_letter)
    //   5. Inv Waived (Class Std, feeWaived: true):               0.00               = 0.00      (waived, not billed)
    // Total gross = net = 20,000 + 15,000 + 15,000 + 9,000 + 0 = 59,000.00!
    const fund = await createFund('FEESL');
    const classStd = (await send('post', `/funds/${fund.id}/investor-classes`, {
      name: 'Standard', code: 'STD', managementFeeRate: '0.02', carriedInterestRate: '0.20', preferredReturnRate: '0.08', isDefault: true,
    }).expect(201)).body.data;
    const classAnchor = (await send('post', `/funds/${fund.id}/investor-classes`, {
      name: 'Anchor', code: 'ANC', managementFeeRate: '0.015', carriedInterestRate: '0.20', preferredReturnRate: '0.08',
    }).expect(201)).body.data;

    const specs = [
      { name: 'Inv Standard', classId: classStd.id, feeOverrides: undefined },
      { name: 'Inv ClassDisc', classId: classAnchor.id, feeOverrides: undefined },
      { name: 'Inv SideDisc', classId: classStd.id, feeOverrides: { feeDiscount: '0.25' } },
      { name: 'Inv SideOverride', classId: classAnchor.id, feeOverrides: { managementFeeRate: '0.01', feeDiscount: '0.10' } },
      { name: 'Inv Waived', classId: classStd.id, feeOverrides: { feeWaived: true } },
    ];
    for (const spec of specs) {
      const inv = await createInvestor(spec.name);
      await send('post', '/commitments', {
        fundId: fund.id,
        investorEntityId: inv.id,
        investorClassId: spec.classId,
        commitmentAmount: '1000000.00',
        commitmentDate: '2025-01-01',
        ...(spec.feeOverrides ? { feeOverrides: spec.feeOverrides } : {}),
      }).expect(201);
    }

    const calcRes = await send('post', `/fees/funds/${fund.id}/management-fees/calculate`, {
      periodStartDate: '2026-01-01',
      periodEndDate: '2026-12-31',
      basisType: 'commitments',
    }).expect(200);

    expect(new Decimal(calcRes.body.data.grossFeeAmount).toFixed(2)).toBe('59000.00');
    expect(new Decimal(calcRes.body.data.netFeeAmount).toFixed(2)).toBe('59000.00');

    const detail = (await send('get', `/fees/calculations/${calcRes.body.data.calculationId}`).expect(200)).body.data;
    expect(detail.charges).toHaveLength(4); // Waived investor is not billed
    expect(detail.metadata.waivedInvestors).toHaveLength(1);
    expect(detail.metadata.waivedInvestors[0]).toMatchObject({
      investorName: 'Inv Waived',
      standardAmount: '20000.00',
      effectiveRate: '0',
      source: 'side_letter',
    });

    const byName = Object.fromEntries(detail.charges.map((c: any) => [c.investor.name, c]));
    expect(byName['Inv Standard'].chargeAmount).toBe('20000.00');
    expect(byName['Inv Standard'].metadata).toMatchObject({ source: 'fund', effectiveRate: '0.02', standardAmount: '20000.00' });

    expect(byName['Inv ClassDisc'].chargeAmount).toBe('15000.00');
    expect(byName['Inv ClassDisc'].metadata).toMatchObject({ source: 'investor_class', effectiveRate: '0.015', standardAmount: '20000.00' });

    expect(byName['Inv SideDisc'].chargeAmount).toBe('15000.00');
    expect(byName['Inv SideDisc'].metadata).toMatchObject({ source: 'side_letter', effectiveRate: '0.015', standardAmount: '20000.00' });

    expect(byName['Inv SideOverride'].chargeAmount).toBe('9000.00');
    expect(byName['Inv SideOverride'].metadata).toMatchObject({ source: 'side_letter', effectiveRate: '0.009', standardAmount: '20000.00' });

    // Sum of FeeCharge amounts matches netFeeAmount to the exact cent.
    const chargeSum = (await FeeCharge.findAll({ where: { feeCalculationId: detail.id } }))
      .reduce((sum, c) => sum.plus(c.chargeAmount), new Decimal(0));
    expect(chargeSum.toFixed(2)).toBe('59000.00');
  });

  it('handles step-down post-period overrides and discounts accurately', async () => {
    // Fund steps down on 2026-06-30: 2.0% through 2026-06-30, then 1.5% from 2026-07-01.
    // Period 2026-01-01..2026-12-31: 181 days in-period, 184 days post-period.
    // Investor 1 (standard): 1M * 0.02 * 181/365 + 1M * 0.015 * 184/365 = 9917.808219... + 7561.643835... = 17,479.45205...
    // Investor 2 (side letter postPeriodFeeRate: '0.01', feeDiscount: '0.20'):
    //   In-period:   1M * 0.02 * 0.80 * 181/365 = 7,934.246575...
    //   Post-period: 1M * 0.01 * 0.80 * 184/365 = 4,032.876712...
    //   Total: 11,967.123287...
    // Combined total = 29,446.57534... -> 29,446.58 (Inv 1: 17,479.45, Inv 2: 11,967.13).
    const fund = await createFund('FEESTEP', {
      investmentPeriodEnd: new Date('2026-06-30'),
      postPeriodFeeRate: '0.015',
    });
    const cls = (await send('post', `/funds/${fund.id}/investor-classes`, {
      name: 'Standard', code: 'STD', managementFeeRate: '0.02', carriedInterestRate: '0.20', preferredReturnRate: '0.08', isDefault: true,
    }).expect(201)).body.data;

    const inv1 = await createInvestor('Step Standard');
    const inv2 = await createInvestor('Step SideLetter');
    await send('post', '/commitments', {
      fundId: fund.id, investorEntityId: inv1.id, investorClassId: cls.id, commitmentAmount: '1000000', commitmentDate: '2025-01-01',
    }).expect(201);
    await send('post', '/commitments', {
      fundId: fund.id, investorEntityId: inv2.id, investorClassId: cls.id, commitmentAmount: '1000000', commitmentDate: '2025-01-01',
      feeOverrides: { postPeriodFeeRate: '0.01', feeDiscount: '0.20' },
    }).expect(201);

    const calcRes = await send('post', `/fees/funds/${fund.id}/management-fees/calculate`, {
      periodStartDate: '2026-01-01',
      periodEndDate: '2026-12-31',
      basisType: 'commitments',
    }).expect(200);
    expect(new Decimal(calcRes.body.data.grossFeeAmount).toFixed(2)).toBe('29446.58');

    const detail = (await send('get', `/fees/calculations/${calcRes.body.data.calculationId}`).expect(200)).body.data;
    const byName = Object.fromEntries(detail.charges.map((c: any) => [c.investor.name, c.chargeAmount]));
    expect(byName['Step Standard']).toBe('17479.45');
    expect(byName['Step SideLetter']).toBe('11967.13');
  });
});

describe('Waterfall with investor class and side-letter carry/hurdle overrides', () => {
  const wfService = new WaterfallCalculationService();

  it('computes per-investor waterfall terms with hand-checked cents and turns cleanly into a distribution', async () => {
    // Fund: 8% pref, 20% carry, 100% catch-up.
    // Three investors each paid in 500,000 on 2023-01-01 (total 1,500,000).
    // Distribution of 2,250,000 on 2024-01-01 (365 days -> 750,000 per investor, 250,000 profit per investor):
    //   - LP Standard (Fund 8% pref / 20% carry):
    //       LP = 500k + 40k pref + 160k profit = 700,000.00; GP = 50,000.00 (20% of 250k)
    //   - LP ClassPref (Class Anchor 10% pref / 15% carry):
    //       LP = 500k + 50k pref + 162.5k profit = 712,500.00; GP = 37,500.00 (15% of 250k)
    //   - LP SideLetter (Class Standard, side letter 8% pref / 10% carry):
    //       LP = 500k + 40k pref + 185k profit = 725,000.00; GP = 25,000.00 (10% of 250k)
    // Fund totals:
    //   LP total = 700,000 + 712,500 + 725,000 = 2,137,500.00
    //   GP total = 50,000 + 37,500 + 25,000   =   112,500.00
    //   Grand total                           = 2,250,000.00 exact!
    const fund = await createFund('WFSL');
    const classStd = (await send('post', `/funds/${fund.id}/investor-classes`, {
      name: 'Standard', code: 'STD', managementFeeRate: '0.02', carriedInterestRate: '0.20', preferredReturnRate: '0.08', isDefault: true,
    }).expect(201)).body.data;
    const classAnchor = (await send('post', `/funds/${fund.id}/investor-classes`, {
      name: 'Anchor', code: 'ANC', managementFeeRate: '0.02', carriedInterestRate: '0.15', preferredReturnRate: '0.10',
    }).expect(201)).body.data;

    const call: any = await CapitalActivity.create({
      fundId: fund.id,
      eventType: 'capital_call',
      eventNumber: 'CC-WFSL-1',
      eventDate: new Date('2023-01-01'),
      description: 'Initial call',
      totalAmount: '1500000.00',
      status: 'approved',
    } as any);

    const investorSpecs = [
      { name: 'LP Standard', classId: classStd.id, sideLetterTerms: undefined },
      { name: 'LP ClassPref', classId: classAnchor.id, sideLetterTerms: undefined },
      { name: 'LP SideLetter', classId: classStd.id, sideLetterTerms: { carriedInterestRate: '0.10', notes: 'Anchor carry break' } },
    ];
    const invIds: Record<string, number> = {};
    for (const spec of investorSpecs) {
      const inv = await createInvestor(spec.name);
      invIds[spec.name] = inv.id;
      const commitment: any = await Commitment.create({
        fundId: fund.id,
        investorEntityId: inv.id,
        investorClassId: spec.classId,
        commitmentAmount: '1000000.00',
        commitmentDate: new Date('2023-01-01'),
        capitalCalled: '500000.00',
        unfundedCommitment: '500000.00',
        sideLetterTerms: spec.sideLetterTerms,
      } as any);
      await CapitalAllocation.create({
        capitalActivityId: call.id,
        commitmentId: commitment.id,
        fundId: fund.id,
        investorEntityId: inv.id,
        investorClassId: spec.classId,
        allocationAmount: '500000.00',
        paidAmount: '500000.00',
        percentageOfCommitment: '0.5',
        percentageOfTotal: '0.333333',
        allocationDate: new Date('2023-01-01'),
        status: 'paid',
      } as any);
    }

    const result = await wfService.calculateWaterfall({
      fundId: fund.id,
      distributionAmount: new Decimal('2250000'),
      distributionDate: new Date('2024-01-01'),
      calculationType: 'distribution',
      userId: managerId,
    });

    expect(wfService.validateCalculation(result)).toEqual({ isValid: true, errors: [] });
    expect(result.summary.totalDistributed.toFixed(2)).toBe('2250000.00');
    expect(result.summary.lpTotalDistribution.toFixed(2)).toBe('2137500.00');
    expect(result.summary.gpTotalDistribution.toFixed(2)).toBe('112500.00');

    const lpSumFor = (name: string) =>
      result.distributions
        .filter((d) => d.investorEntityId === invIds[name] && !['catch_up', 'carried_interest'].includes(d.eventType))
        .reduce((s, d) => s.plus(d.distributionAmount), new Decimal(0))
        .toFixed(2);

    expect(lpSumFor('LP Standard')).toBe('700000.00');
    expect(lpSumFor('LP ClassPref')).toBe('712500.00');
    expect(lpSumFor('LP SideLetter')).toBe('725000.00');

    // Check metadata and auditTrail carry each investor's effective terms and source.
    const slEvent = result.distributions.find((d) => d.investorEntityId === invIds['LP SideLetter']);
    expect(slEvent?.metadata?.effectiveTerms).toMatchObject({
      carriedInterestRate: '0.10',
      preferredReturnRate: '0.0800',
      source: 'side_letter',
    });
    const classEvent = result.distributions.find((d) => d.investorEntityId === invIds['LP ClassPref']);
    expect(classEvent?.metadata?.effectiveTerms).toMatchObject({
      carriedInterestRate: '0.1500',
      preferredReturnRate: '0.1000',
      source: 'investor_class',
    });
    expect(result.calculation.auditTrail?.investorTerms).toHaveLength(3);

    // Approve and convert into a draft distribution: allocations add up to 2,250,000.00 exact!
    await result.calculation.update({ status: 'approved' });
    const dist = await createDistributionFromCalculation(result.calculation.id, managerId);
    const allocTotal = dist.allocations.reduce((s, a) => s.plus(a.totalDistribution), new Decimal(0));
    expect(allocTotal.toFixed(2)).toBe('2250000.00');
  });
});

describe('Safe commitment recalculation and termination guard', () => {
  it('rebuilds paid-in capital, capital returned, and unfunded commitment from allocations without erasing paid-in capital', async () => {
    const fund = await createFund('RECALC', { feesOutsideCommitment: true });
    const cls = (await send('post', `/funds/${fund.id}/investor-classes`, {
      name: 'Standard', code: 'STD', managementFeeRate: '0.02', carriedInterestRate: '0.20', preferredReturnRate: '0.08', isDefault: true,
    }).expect(201)).body.data;
    const inv = await createInvestor('Recalc LP');
    const commitment = (await send('post', '/commitments', {
      fundId: fund.id, investorEntityId: inv.id, investorClassId: cls.id, commitmentAmount: '1000000.00', commitmentDate: '2025-01-01',
    }).expect(201)).body.data;

    // Approved call: 300,000 capital + 10,000 feeOutsideCommitment = 310,000 paid -> counts 300,000 toward capitalCalled.
    const call: any = await CapitalActivity.create({
      fundId: fund.id, eventType: 'capital_call', eventNumber: 'CC-REC-1', eventDate: new Date('2025-02-01'),
      description: 'Call with outside fee', totalAmount: '310000.00', status: 'approved',
    } as any);
    await CapitalAllocation.create({
      capitalActivityId: call.id, commitmentId: commitment.id, fundId: fund.id, investorEntityId: inv.id, investorClassId: cls.id,
      allocationAmount: '310000.00', feeAmount: '10000.00', feeOutsideCommitment: '10000.00', paidAmount: '310000.00',
      percentageOfCommitment: '0.31', percentageOfTotal: '1', allocationDate: new Date('2025-02-01'), status: 'paid',
    } as any);

    // Approved distribution: 120,000 returnOfCapital paid.
    const dist: any = await CapitalActivity.create({
      fundId: fund.id, eventType: 'distribution', eventNumber: 'DIST-REC-1', eventDate: new Date('2025-06-01'),
      description: 'First dist', totalAmount: '150000.00', status: 'approved',
    } as any);
    await DistributionAllocation.create({
      capitalActivityId: dist.id, commitmentId: commitment.id, fundId: fund.id, investorEntityId: inv.id, investorClassId: cls.id,
      totalDistribution: '150000.00', returnOfCapital: '120000.00', gain: '30000.00', carriedInterest: '0.00',
      managementFees: '0.00', otherFees: '0.00', expenses: '0.00', netDistribution: '150000.00',
      percentageOfTotal: '1', distributionDate: new Date('2025-06-01'), status: 'paid',
    } as any);

    // Corrupt commitment balances to zero as if drifted.
    await Commitment.update(
      { capitalCalled: '0.00', capitalReturned: '0.00', unfundedCommitment: '1000000.00' },
      { where: { id: commitment.id } },
    );

    // Analyst cannot recalculate (403); manager rebuilds exact figures.
    await send('post', `/commitments/${commitment.id}/recalculate`, { reason: 'audit' }, 'analyst').expect(403);
    const recalc = await send('post', `/commitments/${commitment.id}/recalculate`, { reason: 'audit' }, 'manager').expect(200);
    expect(recalc.body.data).toMatchObject({
      capitalCalled: '300000.00',
      capitalReturned: '120000.00',
      unfundedCommitment: '700000.00',
    });

    const fresh = (await Commitment.findByPk(commitment.id))!;
    expect(fresh.capitalCalled).toBe('300000.00');
    expect(fresh.capitalReturned).toBe('120000.00');
    expect(fresh.unfundedCommitment).toBe('700000.00');
  });

  it('refuses terminating a commitment with an open unpaid allocation on an approved capital call (409)', async () => {
    const fund = await createFund('TERM');
    const cls = (await send('post', `/funds/${fund.id}/investor-classes`, {
      name: 'Standard', code: 'STD', managementFeeRate: '0.02', carriedInterestRate: '0.20', preferredReturnRate: '0.08', isDefault: true,
    }).expect(201)).body.data;
    const inv = await createInvestor('Terminating LP');
    const commitment = (await send('post', '/commitments', {
      fundId: fund.id, investorEntityId: inv.id, investorClassId: cls.id, commitmentAmount: '500000.00', commitmentDate: '2025-01-01',
    }).expect(201)).body.data;

    const call: any = await CapitalActivity.create({
      fundId: fund.id, eventType: 'capital_call', eventNumber: 'CC-TERM-1', eventDate: new Date('2025-03-01'),
      description: 'Open call', totalAmount: '100000.00', status: 'approved',
    } as any);
    const alloc: any = await CapitalAllocation.create({
      capitalActivityId: call.id, commitmentId: commitment.id, fundId: fund.id, investorEntityId: inv.id, investorClassId: cls.id,
      allocationAmount: '100000.00', paidAmount: '40000.00',
      percentageOfCommitment: '0.2', percentageOfTotal: '1', allocationDate: new Date('2025-03-01'), status: 'partial',
    } as any);

    // Refused via both PATCH /commitments/:id and PATCH /commitments/:id/status -> 409
    await send('patch', `/commitments/${commitment.id}`, { status: 'terminated' }, 'manager').expect(409);
    const refused = await send('patch', `/commitments/${commitment.id}/status`, { status: 'terminated' }, 'manager').expect(409);
    expect(refused.body.error).toMatch(/CC-TERM-1/);

    // Once the open allocation is paid in full, termination succeeds.
    await alloc.update({ paidAmount: '100000.00', status: 'paid' });
    const ended = await send('patch', `/commitments/${commitment.id}/status`, { status: 'terminated', reason: 'Settled and exited' }, 'manager').expect(200);
    expect(ended.body.data.status).toBe('terminated');
  });
});
