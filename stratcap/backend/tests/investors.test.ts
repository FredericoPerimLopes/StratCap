import { Response } from 'express';
import { Op } from 'sequelize';
import { InvestorController } from '../src/controllers/InvestorController';
import { AppError } from '../src/middleware/errorHandler';
import { InvestorEntity, Commitment } from '../src/models';

// Pure unit suite: the model registry is replaced with plain jest.fn() stubs, so no Postgres
// connection is opened.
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
    InvestorEntity: model(),
    Commitment: model(),
    Fund: model(),
    FundFamily: model(),
    sequelize: { sync: jest.fn(), close: jest.fn() },
  };
});

type MockedModel = Record<string, jest.Mock>;
const MockedInvestorEntity = InvestorEntity as unknown as MockedModel;
const MockedCommitment = Commitment as unknown as MockedModel;

const DAY_MS = 24 * 60 * 60 * 1000;

const investorRecord = (overrides: Record<string, unknown> = {}) => {
  const investor: any = {
    id: 1,
    name: 'Acme Pension',
    legalName: 'Acme Pension Fund LP',
    type: 'institution',
    kycStatus: 'pending',
    kycDate: null,
    amlStatus: 'pending',
    amlDate: null,
    accreditedInvestor: true,
    qualifiedPurchaser: true,
    ...overrides,
  };
  investor.update = jest.fn(async (changes: Record<string, unknown>) => Object.assign(investor, changes));
  investor.destroy = jest.fn(async () => undefined);
  return investor;
};

const makeReq = (overrides: Record<string, any> = {}) =>
  ({ body: {}, params: {}, query: {}, user: { id: 1, role: 'admin' }, ...overrides }) as any;

const makeRes = () => {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res as Response & { status: jest.Mock; json: jest.Mock };
};

const run = async (handler: (req: any, res: any, next: any) => Promise<void>, req: any) => {
  const res = makeRes();
  const next = jest.fn();
  await handler(req, res, next);
  return { res, next, body: res.json.mock.calls[0]?.[0], error: next.mock.calls[0]?.[0] as AppError | undefined };
};

describe('InvestorController', () => {
  let controller: InvestorController;

  beforeEach(() => {
    controller = new InvestorController();
  });

  describe('createInvestor', () => {
    it('creates an investor entity', async () => {
      const body = { name: 'Acme Pension', legalName: 'Acme Pension Fund LP', type: 'institution', domicile: 'US' };
      MockedInvestorEntity.create.mockResolvedValue({ id: 1, ...body });

      const { res, body: json } = await run(controller.createInvestor, makeReq({ body }));

      expect(MockedInvestorEntity.create).toHaveBeenCalledWith(body);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(json).toEqual({ success: true, data: { id: 1, ...body } });
    });

    it('passes validation errors to the error handler', async () => {
      const validation = Object.assign(new Error('notNull Violation: legalName cannot be null'), {
        name: 'SequelizeValidationError',
      });
      MockedInvestorEntity.create.mockRejectedValue(validation);

      const { error, res } = await run(controller.createInvestor, makeReq({ body: { name: 'x' } }));

      expect(error).toBe(validation);
      expect(res.status).not.toHaveBeenCalled();
    });
  });

  describe('getInvestors', () => {
    it('returns paginated investors', async () => {
      MockedInvestorEntity.findAndCountAll.mockResolvedValue({ count: 41, rows: [investorRecord()] });

      const { body } = await run(controller.getInvestors, makeReq({ query: { page: '3', limit: '20' } }));

      expect(MockedInvestorEntity.findAndCountAll).toHaveBeenCalledWith({
        where: {},
        order: [['createdAt', 'desc']],
        limit: 20,
        offset: 40,
      });
      expect(body.pagination).toEqual({ page: 3, limit: 20, total: 41, totalPages: 3 });
    });

    it('filters by type, KYC and AML status', async () => {
      MockedInvestorEntity.findAndCountAll.mockResolvedValue({ count: 0, rows: [] });
      await run(controller.getInvestors, makeReq({ query: { type: 'trust', kycStatus: 'approved', amlStatus: 'pending' } }));
      expect(MockedInvestorEntity.findAndCountAll.mock.calls[0][0].where).toEqual({
        type: 'trust',
        kycStatus: 'approved',
        amlStatus: 'pending',
      });
    });

    it('searches name, legal name and email case-insensitively', async () => {
      MockedInvestorEntity.findAndCountAll.mockResolvedValue({ count: 0, rows: [] });
      await run(controller.getInvestors, makeReq({ query: { search: 'acme' } }));
      expect(MockedInvestorEntity.findAndCountAll.mock.calls[0][0].where[Op.or]).toEqual([
        { name: { [Op.iLike]: '%acme%' } },
        { legalName: { [Op.iLike]: '%acme%' } },
        { primaryEmail: { [Op.iLike]: '%acme%' } },
      ]);
    });
  });

  describe('getInvestorById', () => {
    it('returns the investor with commitments', async () => {
      MockedInvestorEntity.findByPk.mockResolvedValue(investorRecord({ commitments: [] }));
      const { res, body } = await run(controller.getInvestorById, makeReq({ params: { id: '1' } }));
      expect(res.status).toHaveBeenCalledWith(200);
      expect(body.data.id).toBe(1);
    });

    it('returns 404 for a missing investor', async () => {
      MockedInvestorEntity.findByPk.mockResolvedValue(null);
      const { error } = await run(controller.getInvestorById, makeReq({ params: { id: '999' } }));
      expect(error).toBeInstanceOf(AppError);
      expect(error!.statusCode).toBe(404);
    });
  });

  describe('updateInvestor', () => {
    it('updates the investor', async () => {
      const investor = investorRecord();
      MockedInvestorEntity.findByPk.mockResolvedValue(investor);
      const { body } = await run(controller.updateInvestor, makeReq({ params: { id: '1' }, body: { city: 'Boston' } }));
      expect(investor.update).toHaveBeenCalledWith({ city: 'Boston' });
      expect(body.data.city).toBe('Boston');
    });

    it('returns 404 for a missing investor', async () => {
      MockedInvestorEntity.findByPk.mockResolvedValue(null);
      const { error } = await run(controller.updateInvestor, makeReq({ params: { id: '999' } }));
      expect(error!.statusCode).toBe(404);
    });
  });

  describe('deleteInvestor', () => {
    it('refuses to delete an investor with active or pending commitments', async () => {
      const investor = investorRecord();
      MockedInvestorEntity.findByPk.mockResolvedValue(investor);
      MockedCommitment.count.mockResolvedValue(2);

      const { error } = await run(controller.deleteInvestor, makeReq({ params: { id: '1' } }));

      expect(MockedCommitment.count).toHaveBeenCalledWith({
        where: { investorEntityId: '1', status: { [Op.in]: ['active', 'pending'] } },
      });
      expect(error!.statusCode).toBe(400);
      expect(investor.destroy).not.toHaveBeenCalled();
    });

    it('deletes an investor without commitments', async () => {
      const investor = investorRecord();
      MockedInvestorEntity.findByPk.mockResolvedValue(investor);
      MockedCommitment.count.mockResolvedValue(0);

      const { body } = await run(controller.deleteInvestor, makeReq({ params: { id: '1' } }));

      expect(investor.destroy).toHaveBeenCalled();
      expect(body).toEqual({ success: true, data: null, message: 'Investor deleted successfully' });
    });
  });

  describe('getInvestorPortfolio', () => {
    it('aggregates commitments across funds', async () => {
      MockedInvestorEntity.findByPk.mockResolvedValue(investorRecord());
      MockedCommitment.findAll.mockResolvedValue([
        { fundId: 1, commitmentAmount: '5000000', capitalCalled: '4000000', capitalReturned: '3500000', unfundedCommitment: '1000000' },
        { fundId: 2, commitmentAmount: '3000000', capitalCalled: '1500000', capitalReturned: '500000', unfundedCommitment: '1500000' },
      ]);

      const { body } = await run(controller.getInvestorPortfolio, makeReq({ params: { id: '1' } }));

      expect(body.data.commitments).toHaveLength(2);
      expect(body.data.portfolioMetrics).toEqual({
        totalCommitments: '8000000',
        totalCalled: '5500000',
        totalReturned: '4000000',
        totalUnfunded: '2500000',
        fundCount: 2,
        callRate: 5500000 / 8000000,
        returnRate: 4000000 / 5500000,
      });
    });

    it('handles an investor with no commitments', async () => {
      MockedInvestorEntity.findByPk.mockResolvedValue(investorRecord());
      MockedCommitment.findAll.mockResolvedValue([]);
      const { body } = await run(controller.getInvestorPortfolio, makeReq({ params: { id: '1' } }));
      expect(body.data.portfolioMetrics).toMatchObject({ totalCommitments: '0', fundCount: 0, callRate: 0, returnRate: 0 });
    });
  });

  describe('KYC / AML status', () => {
    it('updates the KYC status and stamps the date', async () => {
      const investor = investorRecord();
      MockedInvestorEntity.findByPk.mockResolvedValue(investor);

      const { body } = await run(controller.updateKYCStatus, makeReq({ params: { id: '1' }, body: { kycStatus: 'approved' } }));

      expect(investor.kycStatus).toBe('approved');
      expect(investor.kycDate).toBeInstanceOf(Date);
      expect(body.message).toBe('KYC status updated to approved');
    });

    it('rejects an invalid KYC status', async () => {
      const { error } = await run(controller.updateKYCStatus, makeReq({ params: { id: '1' }, body: { kycStatus: 'done' } }));
      expect(error!.statusCode).toBe(400);
      expect(MockedInvestorEntity.findByPk).not.toHaveBeenCalled();
    });

    it('updates the AML status with an explicit date', async () => {
      const investor = investorRecord();
      MockedInvestorEntity.findByPk.mockResolvedValue(investor);
      await run(
        controller.updateAMLStatus,
        makeReq({ params: { id: '1' }, body: { amlStatus: 'rejected', amlDate: '2026-01-15' } })
      );
      expect(investor.update).toHaveBeenCalledWith({ amlStatus: 'rejected', amlDate: '2026-01-15' });
    });

    it('rejects an invalid AML status', async () => {
      const { error } = await run(controller.updateAMLStatus, makeReq({ params: { id: '1' }, body: { amlStatus: 'ok' } }));
      expect(error!.statusCode).toBe(400);
    });
  });

  describe('getDueDiligenceStatus', () => {
    it('is compliant with KYC and AML approved within the last year', async () => {
      const recent = new Date(Date.now() - 30 * DAY_MS);
      MockedInvestorEntity.findByPk.mockResolvedValue(
        investorRecord({ kycStatus: 'approved', kycDate: recent, amlStatus: 'approved', amlDate: recent })
      );

      const { body } = await run(controller.getDueDiligenceStatus, makeReq({ params: { id: '1' } }));

      expect(body.data.overallStatus).toBe('compliant');
      expect(body.data.kyc.isValid).toBe(true);
      expect(body.data.accreditation).toEqual({ accreditedInvestor: true, qualifiedPurchaser: true });
    });

    it('is non-compliant when KYC approval is over a year old', async () => {
      MockedInvestorEntity.findByPk.mockResolvedValue(
        investorRecord({
          kycStatus: 'approved',
          kycDate: new Date(Date.now() - 400 * DAY_MS),
          amlStatus: 'approved',
          amlDate: new Date(),
        })
      );

      const { body } = await run(controller.getDueDiligenceStatus, makeReq({ params: { id: '1' } }));

      expect(body.data.kyc.isValid).toBe(false);
      expect(body.data.aml.isValid).toBe(true);
      expect(body.data.overallStatus).toBe('non-compliant');
    });

    it('is non-compliant while AML is pending', async () => {
      MockedInvestorEntity.findByPk.mockResolvedValue(investorRecord({ kycStatus: 'approved' }));
      const { body } = await run(controller.getDueDiligenceStatus, makeReq({ params: { id: '1' } }));
      expect(body.data.overallStatus).toBe('non-compliant');
    });
  });
});
