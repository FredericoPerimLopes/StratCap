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
} from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';
import WaterfallCalculationService from '../src/services/WaterfallCalculationService';
import { fundTerms } from '../src/services/fundWaterfall';

const bearer: Record<string, string> = {};
const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object, role = 'manager') =>
  request(app)[method](`/api${path}`).set('Authorization', bearer[role]).send(body);

let familyId: number;
let managerId: number;

async function setupPaidFund(code: string, paidAmount = '1000000.00', callDate = '2023-01-01', deal?: string) {
  const fund: any = await Fund.create({
    fundFamilyId: familyId,
    name: `Fund ${code}`,
    code,
    type: 'master',
    vintage: 2023,
    targetSize: '5000000',
    managementFeeRate: '0.02',
    carriedInterestRate: '0.20',
    preferredReturnRate: '0.08',
    currency: 'USD',
  } as any);
  const cls: any = await InvestorClass.create({
    fundId: fund.id,
    name: 'Standard',
    code: 'STD',
    managementFeeRate: '0.02',
    carriedInterestRate: '0.20',
    preferredReturnRate: '0.08',
    isDefault: true,
  } as any);
  const investor: any = await InvestorEntity.create({
    name: `LP ${code}`,
    legalName: `LP ${code} LLC`,
    type: 'institution',
    domicile: 'US',
  } as any);
  const commitment: any = await Commitment.create({
    fundId: fund.id,
    investorEntityId: investor.id,
    investorClassId: cls.id,
    commitmentAmount: '2000000.00',
    commitmentDate: new Date(callDate),
    capitalCalled: paidAmount,
    unfundedCommitment: new Decimal('2000000.00').minus(paidAmount).toFixed(2),
  } as any);
  const call: any = await CapitalActivity.create({
    fundId: fund.id,
    eventType: 'capital_call',
    eventNumber: `CC-${code}-1`,
    eventDate: new Date(callDate),
    description: 'Initial call',
    totalAmount: paidAmount,
    status: 'approved',
    metadata: deal ? { deal } : {},
  } as any);
  await CapitalAllocation.create({
    capitalActivityId: call.id,
    commitmentId: commitment.id,
    fundId: fund.id,
    investorEntityId: investor.id,
    investorClassId: cls.id,
    allocationAmount: paidAmount,
    paidAmount,
    percentageOfCommitment: '0.5',
    percentageOfTotal: '1',
    allocationDate: new Date(callDate),
    status: 'paid',
  } as any);
  return { fund, cls, investor, commitment };
}

beforeAll(async () => {
  for (const role of ['admin', 'manager', 'analyst', 'viewer'] as const) {
    const user: any = await User.create({
      email: `${role}@wf-adopt.test`,
      password: 'password123',
      firstName: role,
      lastName: 'User',
      role,
    } as any);
    bearer[role] = `Bearer ${generateToken(user)}`;
    if (role === 'manager') managerId = user.id;
  }
  const family: any = await FundFamily.create({
    name: 'Waterfall Adopt Family',
    code: 'WFA',
    managementCompany: 'WFA GP LLC',
  } as any);
  familyId = family.id;
});

describe('Fund waterfall terms & scenario adoption', () => {
  const wfService = new WaterfallCalculationService();

  it('adopts a European multi-hurdle scenario onto a fund and runs the waterfall with both hurdles', async () => {
    // Paid-in: 1,000,000 on 2023-01-01. Distribution: 1,500,000 on 2024-01-01 (365 days -> 1 year).
    // Hurdle 1: 8% pref (80,000), 20% carry, 100% catch-up -> catch-up = 20,000 (GP), profit so far = 100,000.
    // Hurdle 2: 12% pref (120,000 LP total profit needed; LP already has 80,000 -> needs 40,000 more LP profit).
    //   In hurdle 1 carry split (80/20): 40,000 / 0.80 = 50,000 distributed -> LP +40,000 (total 120,000), GP +10,000 (total 30,000).
    //   Remaining distribution = 1,500,000 - 1,000,000 - 80,000 - 20,000 - 50,000 = 350,000.
    //   Now hurdle 2 (30% carry, 50% catch-up) activates:
    //   Profit distributed so far = 150,000 (LP 120,000, GP 30,000).
    //   GP shortfall to 30% of 150,000 (= 45,000) is 15,000.
    //   At 50% catch-up vs 30% carry: catch-up amount = 15,000 / (0.50 - 0.30) = 75,000 -> LP +37,500, GP +37,500.
    //   (Check: profit so far = 225,000; GP = 67,500 = 30.0% exact!)
    //   Remaining = 350,000 - 75,000 = 275,000 split 70/30 -> LP +192,500, GP +82,500.
    //   Totals: LP = 1,000,000 + 80,000 + 40,000 + 37,500 + 192,500 = 1,350,000.00; GP = 20,000 + 10,000 + 37,500 + 82,500 = 150,000.00!
    //   (30% of 500,000 total profit = 150,000.00 exact!)
    const { fund } = await setupPaidFund('MULTI');

    const scenarioRes = await send('post', '/scenarios', {
      fundId: fund.id,
      name: 'Two-tier 8/20 then 12/30',
      terms: {
        style: 'european',
        compounding: 'simple',
        hurdles: [
          { rate: '0.08', carry: '0.20', catchUp: '1' },
          { rate: '0.12', carry: '0.30', catchUp: '0.50' },
        ],
      },
      cashFlows: [
        { date: '2023-01-01', type: 'contribution', amount: '1000000' },
        { date: '2024-01-01', type: 'distribution', amount: '1500000' },
      ],
    }, 'analyst').expect(201);
    const scenarioId = scenarioRes.body.data.id;

    // Analyst and viewer cannot adopt onto a fund.
    await send('post', `/scenarios/${scenarioId}/adopt`, {}, 'viewer').expect(403);
    await send('post', `/scenarios/${scenarioId}/adopt`, {}, 'analyst').expect(403);

    // Manager adopts the scenario onto the fund.
    const adopted = await send('post', `/scenarios/${scenarioId}/adopt`, {}, 'manager').expect(200);
    expect(adopted.body.data.waterfallTerms).toEqual({
      style: 'european',
      compounding: 'simple',
      hurdles: [
        { rate: '0.08', carry: '0.2', catchUp: '1' },
        { rate: '0.12', carry: '0.3', catchUp: '0.5' },
      ],
    });
    expect(new Decimal(adopted.body.data.preferredReturnRate).toFixed(2)).toBe('0.08');
    expect(new Decimal(adopted.body.data.carriedInterestRate).toFixed(2)).toBe('0.20');

    // Scenarios list baseCase now reflects adopted two-tier structure.
    const listRes = await send('get', `/scenarios?fundId=${fund.id}`, undefined, 'viewer').expect(200);
    expect(listRes.body.data.baseCase.terms.hurdles).toHaveLength(2);

    // Run actual fund waterfall calculation and verify exact hand-checked figures!
    const wfResult = await wfService.calculateWaterfall({
      fundId: fund.id,
      distributionAmount: new Decimal('1500000'),
      distributionDate: new Date('2024-01-01'),
      calculationType: 'distribution',
      userId: managerId,
    });
    expect(wfService.validateCalculation(wfResult)).toEqual({ isValid: true, errors: [] });
    expect(wfResult.summary.lpTotalDistribution.toFixed(2)).toBe('1350000.00');
    expect(wfResult.summary.gpTotalDistribution.toFixed(2)).toBe('150000.00');
    expect(wfResult.tiers.map((t) => [t.tierName, new Decimal(t.distributedAmount).toFixed(2)])).toEqual([
      ['Return of Capital', '1000000.00'],
      ['Preferred Return', '80000.00'],
      ['Catch-Up', '20000.00'],
      ['Carried Interest Split', '50000.00'],
      ['Catch-Up (Hurdle 2)', '75000.00'],
      ['Carried Interest Split (Hurdle 2)', '275000.00'],
    ]);
  });

  it('adopts a compounding waterfall scenario and accrues compound preferred return on the fund', async () => {
    // Paid-in: 1,000,000 on 2022-01-01. Distribution: 1,250,000 on 2024-01-01 (730 days = 2.0000 years exact in actual/365).
    // Compound 8% over 2 years: 1,000,000 * (1.08^2 - 1) = 166,400.00 (vs 160,000.00 simple!).
    // Profit = 250,000. Pref = 166,400.00. Remaining = 83,600.00.
    // 20% carry with 100% catch-up: GP shortfall = 0.20 * 166,400 / 0.80 = 41,600.00 (catch-up).
    // Remaining after catch-up = 42,000.00 split 80/20 -> LP 33,600.00, GP 8,400.00.
    // Total GP = 50,000.00 (20% of 250,000), Total LP = 1,200,000.00 (RoC 1,000,000 + Pref 166,400 + Profit 33,600).
    const { fund } = await setupPaidFund('CMPD', '1000000.00', '2022-01-01');

    const scenarioRes = await send('post', '/scenarios', {
      fundId: fund.id,
      name: 'Compound 8% / 20%',
      terms: {
        style: 'european',
        compounding: 'compound',
        hurdles: [{ rate: '0.08', carry: '0.20', catchUp: '1' }],
      },
      cashFlows: [
        { date: '2022-01-01', type: 'contribution', amount: '1000000' },
        { date: '2024-01-01', type: 'distribution', amount: '1250000' },
      ],
    }, 'manager').expect(201);

    await send('post', `/scenarios/${scenarioRes.body.data.id}/adopt`, {}, 'manager').expect(200);

    const wfResult = await wfService.calculateWaterfall({
      fundId: fund.id,
      distributionAmount: new Decimal('1250000'),
      distributionDate: new Date('2024-01-01'),
      calculationType: 'distribution',
      userId: managerId,
    });
    expect(wfService.validateCalculation(wfResult)).toEqual({ isValid: true, errors: [] });
    expect(wfResult.summary.preferredReturnPaid.toFixed(2)).toBe('166400.00');
    expect(wfResult.summary.lpTotalDistribution.toFixed(2)).toBe('1200000.00');
    expect(wfResult.summary.gpTotalDistribution.toFixed(2)).toBe('50000.00');
  });

  it('adopts an American scenario and supports direct PUT /funds/:id/waterfall-terms and reset to null', async () => {
    const { fund } = await setupPaidFund('AMER', '1000000.00', '2023-01-01', 'Deal Alpha');

    const scenarioRes = await send('post', '/scenarios', {
      fundId: fund.id,
      name: 'American 10% / 25%',
      terms: {
        style: 'american',
        compounding: 'simple',
        hurdles: [{ rate: '0.10', carry: '0.25', catchUp: '1' }],
      },
      cashFlows: [
        { date: '2023-01-01', type: 'contribution', amount: '1000000', deal: 'Deal Alpha' },
        { date: '2024-01-01', type: 'distribution', amount: '1300000', deal: 'Deal Alpha' },
      ],
    }, 'manager').expect(201);

    const adopted = await send('post', `/scenarios/${scenarioRes.body.data.id}/adopt`, {}, 'admin').expect(200);
    expect(adopted.body.data.waterfallTerms.style).toBe('american');
    expect(new Decimal(adopted.body.data.preferredReturnRate).toFixed(2)).toBe('0.10');
    expect(new Decimal(adopted.body.data.carriedInterestRate).toFixed(2)).toBe('0.25');

    const refreshed = (await Fund.findByPk(fund.id))!;
    expect(fundTerms(refreshed)).toEqual({
      style: 'american',
      compounding: 'simple',
      hurdles: [{ rate: '0.1', carry: '0.25', catchUp: '1' }],
    });

    // Direct PUT /funds/:id/waterfall-terms: refused for analyst, accepted for manager, rejects invalid catch-up.
    await send('put', `/funds/${fund.id}/waterfall-terms`, {
      style: 'european',
      compounding: 'simple',
      hurdles: [{ rate: '0.07', carry: '0.18', catchUp: '1' }],
    }, 'analyst').expect(403);

    await send('put', `/funds/${fund.id}/waterfall-terms`, {
      style: 'european',
      compounding: 'simple',
      hurdles: [{ rate: '0.07', carry: '0.20', catchUp: '0.15' }], // invalid: catchUp <= carry
    }, 'manager').expect(400);

    const updated = await send('put', `/funds/${fund.id}/waterfall-terms`, {
      style: 'european',
      compounding: 'simple',
      hurdles: [{ rate: '0.07', carry: '0.18', catchUp: '0' }],
    }, 'manager').expect(200);
    expect(new Decimal(updated.body.data.preferredReturnRate).toFixed(2)).toBe('0.07');
    expect(new Decimal(updated.body.data.carriedInterestRate).toFixed(2)).toBe('0.18');
    expect(updated.body.data.waterfallTerms.hurdles[0].catchUp).toBe('0');

    // Reset to null falls back to standard default terms using fund.preferredReturnRate & fund.carriedInterestRate.
    const reset = await send('put', `/funds/${fund.id}/waterfall-terms`, { waterfallTerms: null }, 'manager').expect(200);
    expect(reset.body.data.waterfallTerms).toBeNull();
    const afterReset = (await Fund.findByPk(fund.id))!;
    expect(fundTerms(afterReset)).toEqual({
      style: 'european',
      compounding: 'simple',
      hurdles: [{ rate: afterReset.preferredReturnRate, carry: afterReset.carriedInterestRate, catchUp: '1' }],
    });
  });
});
