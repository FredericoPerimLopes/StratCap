import { Response } from 'express';
import { Decimal } from 'decimal.js';
import FeeController from '../src/controllers/FeeController';
import ManagementFeeService from '../src/services/ManagementFeeService';
import CarriedInterestFeeService from '../src/services/CarriedInterestFeeService';
import FeeOffsetService, { parseOffsetPercentage } from '../src/services/FeeOffsetService';
import { AppError } from '../src/middleware/errorHandler';
import Fund from '../src/models/Fund';
import FeeCalculation from '../src/models/FeeCalculation';

// Pure unit suite: model reads/writes are stubbed with jest.spyOn and collaborating services with
// prototype spies, so no Postgres connection is opened.

// Stub the model registry: tests/setup.ts only touches it under RUN_DB_TESTS=true, and this suite must
// stay DB-free even then.
jest.mock('../src/models', () => ({ sequelize: { sync: jest.fn(), close: jest.fn() }, User: {} }));

afterEach(() => {
  jest.restoreAllMocks();
});

const makeRes = () => {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res as Response & { status: jest.Mock; json: jest.Mock };
};
const makeReq = (overrides: Record<string, any> = {}) => ({ body: {}, params: {}, query: {}, ...overrides }) as any;
const statusOf = (res: { status: jest.Mock }) => res.status.mock.calls[0]?.[0] ?? 200;
const bodyOf = (res: { json: jest.Mock }) => res.json.mock.calls[0]?.[0];

const feeResult = (overrides: Record<string, unknown> = {}) => ({
  calculation: { id: 42 },
  basisAmount: new Decimal('50000000'),
  grossFeeAmount: new Decimal('250000'),
  netFeeAmount: new Decimal('240000'),
  appliedOffsets: new Decimal('10000'),
  appliedWaivers: new Decimal('0'),
  ...overrides,
});

describe('FeeController', () => {
  let controller: FeeController;
  let calculateManagementFee: jest.SpyInstance;
  let calculateTimeWeighted: jest.SpyInstance;

  beforeEach(() => {
    controller = new FeeController();
    calculateManagementFee = jest
      .spyOn(ManagementFeeService.prototype, 'calculateManagementFee')
      .mockResolvedValue(feeResult() as any);
    calculateTimeWeighted = jest
      .spyOn(ManagementFeeService.prototype, 'calculateTimeWeightedManagementFee')
      .mockResolvedValue(feeResult() as any);
  });

  describe('calculateManagementFee', () => {
    const validBody = { periodStartDate: '2026-01-01', periodEndDate: '2026-03-31', basisType: 'commitments' };

    it('calculates the fee and serializes Decimal amounts', async () => {
      const res = makeRes();
      await controller.calculateManagementFee(makeReq({ params: { fundId: '1' }, body: validBody }), res);

      expect(calculateManagementFee).toHaveBeenCalledWith({
        fundId: 1,
        periodStartDate: new Date('2026-01-01'),
        periodEndDate: new Date('2026-03-31'),
        basisType: 'commitments',
        customBasisAmount: undefined,
        isAccrual: false,
        useStepDown: undefined,
      });
      expect(bodyOf(res)).toMatchObject({
        success: true,
        data: {
          calculationId: 42,
          basisAmount: '50000000',
          grossFeeAmount: '250000',
          netFeeAmount: '240000',
          appliedOffsets: '10000',
          appliedWaivers: '0',
        },
      });
    });

    it('uses the time-weighted calculation when requested', async () => {
      await controller.calculateManagementFee(
        makeReq({ params: { fundId: '1' }, body: { ...validBody, useTimeWeighted: true } }),
        makeRes()
      );
      expect(calculateTimeWeighted).toHaveBeenCalled();
      expect(calculateManagementFee).not.toHaveBeenCalled();
    });

    it.each([
      [{ periodEndDate: '2026-03-31' }, 'Period start date and end date are required'],
      [{ ...validBody, basisType: 'gross_assets' }, 'basisType must be one of: nav, commitments, invested_capital'],
      [{ ...validBody, useStepDown: 'yes' }, 'useStepDown must be a boolean'],
      [{ ...validBody, periodStartDate: 'not-a-date' }, 'Period start date and end date must be valid dates'],
    ])('rejects invalid input %p with 400', async (body, message) => {
      const res = makeRes();
      await controller.calculateManagementFee(makeReq({ params: { fundId: '1' }, body }), res);
      expect(statusOf(res)).toBe(400);
      expect(bodyOf(res)).toEqual({ success: false, error: message });
      expect(calculateManagementFee).not.toHaveBeenCalled();
    });

    it('maps an AppError from the service to its status code', async () => {
      calculateManagementFee.mockRejectedValue(new AppError('Fund with ID 999 not found', 404));
      const res = makeRes();
      await controller.calculateManagementFee(makeReq({ params: { fundId: '999' }, body: validBody }), res);
      expect(statusOf(res)).toBe(404);
      expect(bodyOf(res).error).toBe('Fund with ID 999 not found');
    });

    it('returns 500 for unexpected errors', async () => {
      calculateManagementFee.mockRejectedValue(new Error('connection reset'));
      const res = makeRes();
      await controller.calculateManagementFee(makeReq({ params: { fundId: '1' }, body: validBody }), res);
      expect(statusOf(res)).toBe(500);
    });
  });

  describe('calculateCarriedInterest', () => {
    const carryResult = {
      calculation: { id: 7 },
      totalReturns: new Decimal('30000000'),
      preferredReturn: new Decimal('8000000'),
      excessReturns: new Decimal('22000000'),
      carriedInterestAmount: new Decimal('4400000'),
      carriedInterestRate: new Decimal('0.2'),
    };

    it('requires asOfDate', async () => {
      const res = makeRes();
      await controller.calculateCarriedInterest(makeReq({ params: { fundId: '1' } }), res);
      expect(statusOf(res)).toBe(400);
    });

    it('calculates carried interest as of a date', async () => {
      const spy = jest
        .spyOn(CarriedInterestFeeService.prototype, 'calculateCarriedInterest')
        .mockResolvedValue(carryResult as any);
      const res = makeRes();

      await controller.calculateCarriedInterest(makeReq({ params: { fundId: '1' }, body: { asOfDate: '2026-12-31' } }), res);

      expect(spy).toHaveBeenCalledWith({
        fundId: 1,
        asOfDate: new Date('2026-12-31'),
        distributionAmount: undefined,
        useAccrualMethod: false,
      });
      expect(bodyOf(res).data).toMatchObject({ calculationId: 7, carriedInterestAmount: '4400000', carriedInterestRate: '0.2' });
    });

    it('calculates carried interest on a distribution', async () => {
      const spy = jest
        .spyOn(CarriedInterestFeeService.prototype, 'calculateCarriedInterestOnDistribution')
        .mockResolvedValue(carryResult as any);
      await controller.calculateCarriedInterest(
        makeReq({ params: { fundId: '1' }, body: { asOfDate: '2026-12-31', onDistribution: true, distributionAmount: '5000000' } }),
        makeRes()
      );
      expect(spy).toHaveBeenCalledWith(1, '5000000', new Date('2026-12-31'));
    });
  });

  describe('posting, reversal and offsets', () => {
    it('posts a fee calculation', async () => {
      const spy = jest.spyOn(ManagementFeeService.prototype, 'postFeeCalculation').mockResolvedValue({ id: 42, status: 'posted' } as any);
      const res = makeRes();
      await controller.postFeeCalculation(makeReq({ params: { calculationId: '42' } }), res);
      expect(spy).toHaveBeenCalledWith(42);
      expect(bodyOf(res)).toEqual({ success: true, data: { id: 42, status: 'posted' } });
    });

    it('requires a reason to reverse a fee calculation', async () => {
      const spy = jest.spyOn(ManagementFeeService.prototype, 'reverseFeeCalculation');
      const res = makeRes();
      await controller.reverseFeeCalculation(makeReq({ params: { calculationId: '42' } }), res);
      expect(statusOf(res)).toBe(400);
      expect(spy).not.toHaveBeenCalled();
    });

    it('creates a fee offset against the calculation', async () => {
      const spy = jest.spyOn(FeeOffsetService.prototype, 'createOffset').mockResolvedValue({ id: 3 } as any);
      const res = makeRes();
      await controller.createFeeOffset(
        makeReq({ params: { calculationId: '42' }, body: { offsetType: 'transaction_fee', offsetAmount: '50000' } }),
        res
      );
      expect(spy).toHaveBeenCalledWith({ offsetType: 'transaction_fee', offsetAmount: '50000', feeCalculationId: 42 });
      expect(statusOf(res)).toBe(201);
    });

    it('returns the offset validation status code', async () => {
      jest.spyOn(FeeOffsetService.prototype, 'createOffset').mockRejectedValue(new AppError('Invalid offset type', 400));
      const res = makeRes();
      await controller.createFeeOffset(makeReq({ params: { calculationId: '42' }, body: { offsetType: 'bogus' } }), res);
      expect(statusOf(res)).toBe(400);
      expect(bodyOf(res).error).toBe('Invalid offset type');
    });
  });
});

describe('ManagementFeeService', () => {
  const fund = (overrides: Record<string, unknown> = {}) =>
    ({ id: 1, managementFeeRate: '2.0', investmentPeriodEnd: new Date('2025-12-31'), settings: {}, ...overrides }) as any;
  const period = (start: string, end: string) => ({ fundId: 1, periodStartDate: new Date(start), periodEndDate: new Date(end) });

  describe('resolveStepDown', () => {
    const service = new ManagementFeeService();

    it('keeps the requested basis and base rate during the investment period', () => {
      const result = service.resolveStepDown(fund(), { ...period('2025-01-01', '2025-03-31'), basisType: 'commitments' });
      expect(result.applied).toBe(false);
      expect(result.basisType).toBe('commitments');
      expect(result.feeRate.toString()).toBe('0.02');
    });

    it('defaults the basis to NAV when none is requested during the investment period', () => {
      expect(service.resolveStepDown(fund(), period('2025-01-01', '2025-03-31')).basisType).toBe('nav');
    });

    it('steps down to invested capital at the post-investment rate after the investment period', () => {
      const result = service.resolveStepDown(fund({ settings: { postInvestmentFeeRate: '1.5' } }), period('2026-01-01', '2026-03-31'));
      expect(result.applied).toBe(true);
      expect(result.basisType).toBe('invested_capital');
      expect(result.feeRate.toString()).toBe('0.015');
      expect(result.reason).toContain('2025-12-31');
    });

    it('keeps an explicit non-step-down basis unless the step-down is forced', () => {
      const params = { ...period('2026-01-01', '2026-03-31'), basisType: 'commitments' as const };
      expect(service.resolveStepDown(fund(), params).applied).toBe(false);
      expect(service.resolveStepDown(fund(), { ...params, useStepDown: true }).basisType).toBe('invested_capital');
    });

    it('can disable the step-down', () => {
      const result = service.resolveStepDown(fund(), { ...period('2026-01-01', '2026-03-31'), useStepDown: false });
      expect(result.applied).toBe(false);
    });
  });

  describe('calculateManagementFee', () => {
    let created: jest.SpyInstance;

    beforeEach(() => {
      created = jest.spyOn(FeeCalculation, 'create').mockImplementation((async (values: Record<string, unknown>) => ({
        id: 42,
        ...values,
        reload: jest.fn(),
      })) as any);
      jest.spyOn(FeeOffsetService.prototype, 'applyOffsetsToCalculation').mockResolvedValue({
        totalOffsets: new Decimal('10000'),
        totalWaivers: new Decimal('5000'),
        remainingFeeAmount: new Decimal('231849.32'),
      } as any);
    });

    it('prorates the annual rate by actual days in the period', async () => {
      jest.spyOn(Fund, 'findByPk').mockResolvedValue(fund());
      const service = new ManagementFeeService();

      const result = await service.calculateManagementFee({
        ...period('2025-01-01', '2025-03-31'),
        basisType: 'commitments',
        customBasisAmount: '50000000',
      });

      // 2% normalized from "2.0"; Jan 1 -> Mar 31 2025 = 89 days. Same operation order as the service:
      // basis * (rate * days / 365).
      const expected = new Decimal('50000000').times(new Decimal('0.02').times(89).div(365));
      expect(result.grossFeeAmount.toString()).toBe(expected.toString());
      expect(result.netFeeAmount.toString()).toBe('231849.32');
      expect(result.appliedOffsets.toString()).toBe('10000');
      expect(result.appliedWaivers.toString()).toBe('5000');
      expect(created).toHaveBeenCalledWith(
        expect.objectContaining({
          fundId: 1,
          feeType: 'management',
          basis: 'commitments',
          basisAmount: '50000000',
          feeRate: '0.02',
          metadata: expect.objectContaining({ periodDays: 89, stepDownApplied: false }),
        })
      );
    });

    it('charges nothing at a zero fee rate', async () => {
      jest.spyOn(Fund, 'findByPk').mockResolvedValue(fund({ managementFeeRate: '0' }));
      const result = await new ManagementFeeService().calculateManagementFee({
        ...period('2025-01-01', '2025-12-31'),
        customBasisAmount: '50000000',
      });
      expect(result.grossFeeAmount.isZero()).toBe(true);
    });

    it('keeps precision on very large bases and very small rates', async () => {
      jest.spyOn(Fund, 'findByPk').mockResolvedValue(fund({ managementFeeRate: '0.0001' }));
      const result = await new ManagementFeeService().calculateManagementFee({
        ...period('2025-01-01', '2026-01-01'),
        customBasisAmount: '999999999999.99',
      });
      expect(result.grossFeeAmount.toString()).toBe(new Decimal('999999999999.99').times('0.0001').toString());
    });

    it('throws AppError(404) for an unknown fund', async () => {
      jest.spyOn(Fund, 'findByPk').mockResolvedValue(null);
      await expect(new ManagementFeeService().calculateManagementFee(period('2025-01-01', '2025-03-31'))).rejects.toMatchObject({
        statusCode: 404,
        message: 'Fund with ID 1 not found',
      });
      expect(created).not.toHaveBeenCalled();
    });
  });
});

describe('parseOffsetPercentage', () => {
  it('defaults to 100%', () => {
    expect(parseOffsetPercentage(undefined).toNumber()).toBe(100);
    expect(parseOffsetPercentage('').toNumber()).toBe(100);
  });

  it('accepts values between 0 and 100', () => {
    expect(parseOffsetPercentage('80').toNumber()).toBe(80);
    expect(parseOffsetPercentage(0).toNumber()).toBe(0);
  });

  it.each([-1, 101, 'abc', Infinity])('rejects %p with AppError(400)', (value) => {
    expect(() => parseOffsetPercentage(value)).toThrow(AppError);
    expect(() => parseOffsetPercentage(value)).toThrow('offsetPercentage must be a number between 0 and 100');
  });
});
