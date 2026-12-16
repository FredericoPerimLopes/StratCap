import { Response } from 'express';
import { Op } from 'sequelize';
import { FundController } from '../src/controllers/FundController';
import { AppError } from '../src/middleware/errorHandler';
import { Fund, FundFamily, Commitment, sequelize } from '../src/models';

// Pure unit suite: the model registry is replaced with plain jest.fn() stubs (the controller and the
// tenant-scope middleware both import from it), so no Postgres connection is opened.
jest.mock('../src/models', () => {
  const model = () => ({
    findByPk: jest.fn(),
    findAll: jest.fn(),
    findAndCountAll: jest.fn(),
    create: jest.fn(),
    count: jest.fn(),
    getAttributes: jest.fn(() => ({})),
  });
  return {
    Fund: model(),
    FundFamily: model(),
    Commitment: model(),
    CapitalActivity: model(),
    InvestorClass: model(),
    User: model(),
    sequelize: { transaction: jest.fn(), sync: jest.fn(), close: jest.fn() },
  };
});

type MockedModel = Record<string, jest.Mock>;
const MockedFund = Fund as unknown as MockedModel;
const MockedFundFamily = FundFamily as unknown as MockedModel;
const MockedCommitment = Commitment as unknown as MockedModel;
const MockedInvestorClass = (jest.requireMock('../src/models') as Record<string, MockedModel>).InvestorClass;
const mockedTransaction = (sequelize as unknown as { transaction: jest.Mock }).transaction;

const admin = { id: 1, role: 'admin' };
const manager = { id: 2, role: 'manager' };

const fundRecord = (overrides: Record<string, unknown> = {}) => {
  const fund: any = {
    id: 1,
    fundFamilyId: 10,
    parentFundId: null,
    name: 'Test Fund I',
    managementFeeRate: '0.02',
    carriedInterestRate: '0.20',
    preferredReturnRate: '0.08',
    status: 'fundraising',
    ...overrides,
  };
  fund.update = jest.fn(async (changes: Record<string, unknown>) => Object.assign(fund, changes));
  fund.destroy = jest.fn(async () => undefined);
  return fund;
};

const makeReq = (overrides: Record<string, any> = {}) =>
  ({ body: {}, params: {}, query: {}, user: admin, ...overrides }) as any;

const makeRes = () => {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res as Response & { status: jest.Mock; json: jest.Mock };
};

/** Runs a handler and returns the response plus whatever it passed to next(). */
const run = async (handler: (req: any, res: any, next: any) => Promise<void>, req: any) => {
  const res = makeRes();
  const next = jest.fn();
  await handler(req, res, next);
  return { res, next, error: next.mock.calls[0]?.[0] as AppError | undefined };
};

describe('FundController', () => {
  let controller: FundController;

  beforeEach(() => {
    controller = new FundController();
    mockedTransaction.mockImplementation(async (cb: (t: unknown) => unknown) => cb({}));
    // A non-admin with one assigned fund family (id 10).
    MockedFundFamily.findAll.mockResolvedValue([{ id: 10 }]);
  });

  describe('createFund', () => {
    it('creates the fund with a default investor class inside a transaction', async () => {
      const created = fundRecord();
      MockedFund.create.mockResolvedValue(created);
      MockedInvestorClass.create.mockResolvedValue({ id: 99 });
      MockedFund.findByPk.mockResolvedValue({ ...created, investorClasses: [{ id: 99 }] });

      const body = { name: 'Test Fund I', fundFamilyId: 10, type: 'master', targetSize: '100000000' };
      const { res, next } = await run(controller.createFund, makeReq({ body }));

      expect(next).not.toHaveBeenCalled();
      expect(mockedTransaction).toHaveBeenCalledTimes(1);
      expect(MockedFund.create).toHaveBeenCalledWith(body, { transaction: {} });
      expect(MockedInvestorClass.create).toHaveBeenCalledWith(
        expect.objectContaining({
          fundId: 1,
          code: 'CLASS_A',
          isDefault: true,
          managementFeeRate: '0.02',
          carriedInterestRate: '0.20',
          preferredReturnRate: '0.08',
        }),
        { transaction: {} }
      );
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({ success: true, data: expect.objectContaining({ id: 1 }) });
    });

    it('rejects a fund family outside the user tenant scope with 403', async () => {
      const { error } = await run(controller.createFund, makeReq({ user: manager, body: { fundFamilyId: 11 } }));
      expect(error).toBeInstanceOf(AppError);
      expect(error!.statusCode).toBe(403);
      expect(MockedFund.create).not.toHaveBeenCalled();
    });

    it('rejects a non-existent parent fund with 404', async () => {
      MockedFund.findByPk.mockResolvedValue(null);
      const { error } = await run(controller.createFund, makeReq({ body: { fundFamilyId: 10, parentFundId: 42 } }));
      expect(error!.statusCode).toBe(404);
      expect(error!.message).toBe('Parent fund not found');
    });

    it('rejects an invalid parentFundId with 400', async () => {
      const { error } = await run(controller.createFund, makeReq({ body: { fundFamilyId: 10, parentFundId: 'abc' } }));
      expect(error!.statusCode).toBe(400);
    });
  });

  describe('getFunds', () => {
    it('returns paginated funds', async () => {
      MockedFund.findAndCountAll.mockResolvedValue({ count: 45, rows: [fundRecord(), fundRecord({ id: 2 })] });

      const { res } = await run(controller.getFunds, makeReq({ query: { page: '2', limit: '20' } }));

      expect(MockedFund.findAndCountAll).toHaveBeenCalledWith(
        expect.objectContaining({ where: {}, limit: 20, offset: 20, order: [['createdAt', 'desc']] })
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json.mock.calls[0][0].pagination).toEqual({ total: 45, page: 2, limit: 20, totalPages: 3 });
    });

    it('filters by fund family, status, vintage and asset class', async () => {
      MockedFund.findAndCountAll.mockResolvedValue({ count: 0, rows: [] });

      await run(
        controller.getFunds,
        makeReq({ query: { fundFamilyId: '10', status: 'investing', vintage: '2024', assetClass: 'real_estate' } })
      );

      expect(MockedFund.findAndCountAll.mock.calls[0][0].where).toEqual({
        fundFamilyId: '10',
        status: 'investing',
        vintage: '2024',
        assetClass: 'real_estate',
      });
    });

    it('scopes non-admins to their assigned fund families', async () => {
      MockedFund.findAndCountAll.mockResolvedValue({ count: 0, rows: [] });
      await run(controller.getFunds, makeReq({ user: manager }));
      const where = MockedFund.findAndCountAll.mock.calls[0][0].where;
      expect(where.fundFamilyId).toEqual({ [Op.in]: [10] });
    });

    it('rejects an unknown asset class with 400', async () => {
      const { error } = await run(controller.getFunds, makeReq({ query: { assetClass: 'crypto' } }));
      expect(error!.statusCode).toBe(400);
      expect(MockedFund.findAndCountAll).not.toHaveBeenCalled();
    });
  });

  describe('getFundById', () => {
    it('returns the fund with its related data', async () => {
      MockedFund.findByPk.mockResolvedValue(fundRecord({ commitments: [], capitalActivities: [] }));
      const { res } = await run(controller.getFundById, makeReq({ params: { id: '1' } }));
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json.mock.calls[0][0].data.id).toBe(1);
    });

    it('returns 404 for a missing fund', async () => {
      MockedFund.findByPk.mockResolvedValue(null);
      const { error } = await run(controller.getFundById, makeReq({ params: { id: '999' } }));
      expect(error!.statusCode).toBe(404);
    });

    it("returns 403 for another tenant's fund", async () => {
      MockedFund.findByPk.mockResolvedValue(fundRecord({ fundFamilyId: 11 }));
      const { error } = await run(controller.getFundById, makeReq({ user: manager, params: { id: '1' } }));
      expect(error!.statusCode).toBe(403);
    });
  });

  describe('updateFund', () => {
    it('updates the fund', async () => {
      const fund = fundRecord();
      MockedFund.findByPk.mockResolvedValueOnce(fund).mockResolvedValueOnce({ ...fund, name: 'Renamed' });

      const { res } = await run(controller.updateFund, makeReq({ params: { id: '1' }, body: { name: 'Renamed' } }));

      expect(fund.update).toHaveBeenCalledWith({ name: 'Renamed' });
      expect(res.json.mock.calls[0][0].data.name).toBe('Renamed');
    });

    it('returns 404 for a missing fund', async () => {
      MockedFund.findByPk.mockResolvedValue(null);
      const { error } = await run(controller.updateFund, makeReq({ params: { id: '999' }, body: {} }));
      expect(error!.statusCode).toBe(404);
    });

    it('rejects making a fund its own parent', async () => {
      MockedFund.findByPk.mockResolvedValue(fundRecord());
      const { error } = await run(controller.updateFund, makeReq({ params: { id: '1' }, body: { parentFundId: 1 } }));
      expect(error!.statusCode).toBe(400);
      expect(error!.message).toBe('A fund cannot be its own parent');
    });

    it('rejects a circular fund hierarchy', async () => {
      // Fund 1 -> parent 2, but fund 2's parent is already fund 1.
      MockedFund.findByPk
        .mockResolvedValueOnce(fundRecord())
        .mockResolvedValueOnce(fundRecord({ id: 2, parentFundId: 1 }));
      const { error } = await run(controller.updateFund, makeReq({ params: { id: '1' }, body: { parentFundId: 2 } }));
      expect(error!.statusCode).toBe(400);
      expect(error!.message).toMatch(/circular/);
    });
  });

  describe('deleteFund', () => {
    it('refuses to delete a fund with commitments', async () => {
      const fund = fundRecord();
      MockedFund.findByPk.mockResolvedValue(fund);
      MockedCommitment.count.mockResolvedValue(3);

      const { error } = await run(controller.deleteFund, makeReq({ params: { id: '1' } }));

      expect(error!.statusCode).toBe(400);
      expect(fund.destroy).not.toHaveBeenCalled();
    });

    it('deletes a fund without commitments', async () => {
      const fund = fundRecord();
      MockedFund.findByPk.mockResolvedValue(fund);
      MockedCommitment.count.mockResolvedValue(0);

      const { res } = await run(controller.deleteFund, makeReq({ params: { id: '1' } }));

      expect(fund.destroy).toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith({ success: true, data: null, message: 'Fund deleted successfully' });
    });
  });

  describe('getFundMetrics', () => {
    it('aggregates commitment totals, call rate and return rate', async () => {
      MockedFund.findByPk.mockResolvedValue(fundRecord());
      MockedCommitment.findAll.mockResolvedValue([
        { commitmentAmount: '6000000', capitalCalled: '3000000', capitalReturned: '1500000', unfundedCommitment: '3000000' },
        { commitmentAmount: '4000000', capitalCalled: '2000000', capitalReturned: '500000', unfundedCommitment: '2000000' },
      ]);

      const { res } = await run(controller.getFundMetrics, makeReq({ params: { id: '1' } }));

      expect(MockedCommitment.findAll).toHaveBeenCalledWith({ where: { fundId: '1', status: 'active' } });
      expect(res.json.mock.calls[0][0].data).toEqual({
        totalCommitments: '10000000',
        totalCalled: '5000000',
        totalReturned: '2000000',
        totalUnfunded: '5000000',
        commitmentCount: 2,
        callRate: 0.5,
        returnRate: 0.4,
      });
    });

    it('handles a fund with no commitments', async () => {
      MockedFund.findByPk.mockResolvedValue(fundRecord());
      MockedCommitment.findAll.mockResolvedValue([]);
      const { res } = await run(controller.getFundMetrics, makeReq({ params: { id: '1' } }));
      expect(res.json.mock.calls[0][0].data).toMatchObject({ commitmentCount: 0, callRate: 0, returnRate: 0 });
    });
  });

  describe('updateFundStatus', () => {
    it('moves the fund to a new lifecycle status', async () => {
      const fund = fundRecord();
      MockedFund.findByPk.mockResolvedValue(fund);
      const { res } = await run(controller.updateFundStatus, makeReq({ params: { id: '1' }, body: { status: 'closed' } }));
      expect(fund.update).toHaveBeenCalledWith({ status: 'closed' });
      expect(res.json.mock.calls[0][0].message).toBe('Fund status updated to closed');
    });

    it('rejects an invalid status with 400', async () => {
      const { error } = await run(controller.updateFundStatus, makeReq({ params: { id: '1' }, body: { status: 'active' } }));
      expect(error!.statusCode).toBe(400);
      expect(MockedFund.findByPk).not.toHaveBeenCalled();
    });

    it('passes database errors to the error handler', async () => {
      MockedFund.findByPk.mockRejectedValue(new Error('Database connection failed'));
      const { error } = await run(controller.updateFundStatus, makeReq({ params: { id: '1' }, body: { status: 'closed' } }));
      expect(error!.message).toBe('Database connection failed');
    });
  });
});
