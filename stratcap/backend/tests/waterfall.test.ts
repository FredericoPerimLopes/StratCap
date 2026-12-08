import { Decimal } from 'decimal.js';
import { Request, Response } from 'express';
import WaterfallCalculationService from '../src/services/WaterfallCalculationService';
import WaterfallController from '../src/controllers/WaterfallController';
import { validateWaterfallCalculation, validateHypotheticalScenarios } from '../src/middleware/validation';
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

// A fund with an 8% preferred return and 20% carry. Two investors paid in 300,000 and
// 400,000 on 2023-01-01, so a year later the hurdle is 56,000 on 700,000.
let fundId: number;
let unpaidFundId: number;
let userId: number;

const service = new WaterfallCalculationService();
const controller = new WaterfallController();

const calculate = (amount: string, onFund = fundId) =>
  service.calculateWaterfall({
    fundId: onFund,
    distributionAmount: new Decimal(amount),
    distributionDate: new Date('2024-01-01'),
    calculationType: 'distribution',
    userId,
  });

beforeAll(async () => {
  const user: any = await User.create({
    email: 'waterfall@example.test', password: 'not-a-real-password', firstName: 'Test', lastName: 'User', role: 'admin',
  } as any);
  userId = user.id;
  const family: any = await FundFamily.create({
    name: 'Family', code: 'FAM', managementCompany: 'GP', primaryCurrency: 'USD', fiscalYearEnd: '12-31',
  } as any);
  const createFund = async (code: string): Promise<any> => Fund.create({
    fundFamilyId: family.id, name: code, code, type: 'master', vintage: 2023, targetSize: '1000000',
    managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD',
  } as any);
  fundId = (await createFund('PAID')).id;
  unpaidFundId = (await createFund('UNPAID')).id;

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

describe('WaterfallCalculationService', () => {
  const summaryOf = async (amount: string) => {
    const result = await calculate(amount);
    const { summary } = result;
    expect(service.validateCalculation(result)).toEqual({ isValid: true, errors: [] });
    expect(summary.totalDistributed.toFixed(2)).toBe(new Decimal(amount).toFixed(2));
    return {
      lp: summary.lpTotalDistribution.toFixed(2),
      gp: summary.gpTotalDistribution.toFixed(2),
      tiers: result.tiers.map((tier) => [tier.tierType, new Decimal(tier.distributedAmount).toFixed(2)]),
      result,
    };
  };

  it('returns capital, then the hurdle, then catches the GP up, then splits 80/20', async () => {
    const { lp, gp, tiers, result } = await summaryOf('1000000');
    expect(tiers.map(([, amount]) => amount)).toEqual(['700000.00', '56000.00', '14000.00', '230000.00']);
    expect([lp, gp]).toEqual(['940000.00', '60000.00']);

    // LP money is shared 3:4, as the investors paid in.
    const byInvestor = new Map<number, Decimal>();
    for (const event of result.distributions.filter((d) => !['catch_up', 'carried_interest'].includes(d.eventType))) {
      byInvestor.set(event.investorEntityId, (byInvestor.get(event.investorEntityId) ?? new Decimal(0)).plus(event.distributionAmount));
    }
    expect([...byInvestor.values()].map((amount) => amount.toFixed(2)).sort()).toEqual(['402857.14', '537142.86']);
  });

  it('pays the GP nothing until capital and the hurdle are back', async () => {
    expect((await summaryOf('100000')).tiers.map(([, amount]) => amount)).toEqual(['100000.00']);
    expect((await summaryOf('756000')).gp).toBe('0.00');
  });

  it('keeps every cent of an awkward amount', async () => {
    const { lp, gp } = await summaryOf('1000000.01');
    expect(new Decimal(lp).plus(gp).toFixed(2)).toBe('1000000.01');
  });

  it('refuses a fund with no paid-in capital', async () => {
    await expect(calculate('100000', unpaidFundId)).rejects.toThrow('No investor has paid in capital');
  });

  it('reports a missing fund', async () => {
    await expect(calculate('100000', 999999)).rejects.toThrow('Fund with ID 999999 not found');
  });

  it('flags a tier whose shares do not add to 100%', () => {
    const validation = service.validateCalculation({
      tiers: [{ tierName: 'Test Tier', distributedAmountDecimal: new Decimal(50000), lpAllocationDecimal: new Decimal(90), gpAllocationDecimal: new Decimal(5) }],
      distributions: [{ distributionAmountDecimal: new Decimal(50000) }],
      summary: { totalDistributed: new Decimal(50000) },
    } as any);
    expect(validation.errors).toContain('Tier Test Tier allocations do not sum to 100%');
  });
});

describe('WaterfallController', () => {
  const run = async (handler: (req: any, res: Response) => Promise<void>, request: Partial<Request> & { user?: unknown }) => {
    const reply: { status: number; body: any } = { status: 200, body: undefined };
    const res: any = {
      status: (status: number) => { reply.status = status; return res; },
      json: (body: unknown) => { reply.body = body; return res; },
    };
    await handler({ body: {}, params: {}, query: {}, user: { id: userId }, ...request }, res);
    return reply;
  };
  const body = (overrides: Record<string, unknown> = {}) =>
    ({ fundId, distributionAmount: '100000', distributionDate: '2024-01-01', ...overrides });

  it('calculates', async () => {
    const reply = await run(controller.calculateWaterfall, { body: body() });
    expect(reply.status).toBe(201);
    expect(reply.body.data.tiers).toHaveLength(1);
  });

  it.each([
    [{ distributionAmount: undefined }, 400],
    [{ distributionAmount: '0' }, 400],
    [{ fundId: 999999 }, 404],
  ])('refuses %p with %i', async (overrides, status) => {
    expect((await run(controller.calculateWaterfall, { body: body(overrides) })).status).toBe(status);
  });

  it('answers 404 for a calculation that does not exist', async () => {
    expect((await run(controller.getWaterfallCalculation, { params: { id: '999999' } })).status).toBe(404);
    expect((await run(controller.approveCalculation, { params: { calculationId: '999999' } })).status).toBe(404);
  });

  it('approves a calculation once', async () => {
    const calculation: any = await WaterfallCalculation.findOne({ where: { fundId } });
    const params = { calculationId: String(calculation.id) };
    expect((await run(controller.approveCalculation, { params })).status).toBe(200);
    expect((await run(controller.approveCalculation, { params })).status).toBe(400);
  });
});

describe('calculate request validation', () => {
  const errorFor = (extra: Record<string, unknown>) => {
    const next = jest.fn();
    validateWaterfallCalculation(
      { body: { fundId: 1, distributionAmount: '1', distributionDate: '2024-01-01', ...extra } } as Request,
      {} as Response,
      next,
    );
    return next.mock.calls[0][0];
  };

  it('refuses customTiers instead of ignoring them', () => {
    expect(errorFor({})).toBeUndefined();
    expect(errorFor({ customTiers: [] })).toMatchObject({ statusCode: 400, message: expect.stringContaining('customTiers is not supported') });
  });

  it('refuses customTiers on hypothetical requests too', () => {
    const scenario = { distributionAmount: '1', date: '2024-01-01' };
    const errorOf = (body: Record<string, unknown>) => {
      const next = jest.fn();
      validateHypotheticalScenarios({ body } as Request, {} as Response, next);
      return next.mock.calls[0][0];
    };
    expect(errorOf({ fundId: 1, scenarios: [scenario] })).toBeUndefined();
    for (const body of [
      { fundId: 1, scenarios: [scenario], customTiers: [] },
      { fundId: 1, scenarios: [{ ...scenario, customTiers: [] }] },
    ]) {
      expect(errorOf(body)).toMatchObject({ statusCode: 400, message: expect.stringContaining('customTiers is not supported') });
    }
  });
});
