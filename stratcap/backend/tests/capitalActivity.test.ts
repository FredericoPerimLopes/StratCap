import { Response } from 'express';
import CapitalActivityController from '../src/controllers/CapitalActivityController';
import CapitalActivity from '../src/models/CapitalActivity';
import CapitalAllocation from '../src/models/CapitalAllocation';
import DistributionAllocation from '../src/models/DistributionAllocation';
import CapitalCallService from '../src/services/CapitalCallService';
import DistributionService from '../src/services/DistributionService';
import AllocationService from '../src/services/AllocationService';
import NotificationService from '../src/services/NotificationService';
import { AppError } from '../src/middleware/errorHandler';

// Pure unit suite: models are plain jest.fn() stubs and the services are auto-mocked, so the suite
// exercises only the controller's request handling and never opens a Postgres connection.
jest.mock('../src/models', () => ({ sequelize: { sync: jest.fn(), close: jest.fn() }, User: {} }));
// A function declaration (hoisted), since jest.mock factories run before module-level consts initialize.
function mockModel() {
  return { findByPk: jest.fn(), findAll: jest.fn(), findAndCountAll: jest.fn(), update: jest.fn(), getAttributes: jest.fn(() => ({})) };
}
jest.mock('../src/models/CapitalActivity', () => ({ __esModule: true, default: mockModel() }));
jest.mock('../src/models/CapitalAllocation', () => ({ __esModule: true, default: mockModel() }));
jest.mock('../src/models/DistributionAllocation', () => ({ __esModule: true, default: mockModel() }));
jest.mock('../src/models/Fund', () => ({ __esModule: true, default: mockModel() }));
jest.mock('../src/models/InvestorEntity', () => ({ __esModule: true, default: mockModel() }));
jest.mock('../src/models/InvestorClass', () => ({ __esModule: true, default: mockModel() }));
jest.mock('../src/models/Commitment', () => ({ __esModule: true, default: mockModel() }));
jest.mock('../src/services/CapitalCallService');
jest.mock('../src/services/DistributionService');
jest.mock('../src/services/AllocationService');
jest.mock('../src/services/NotificationService');
// Maker-checker gate (policy off by default) has its own suite in tests/p6Governance.test.ts.
jest.mock('../src/services/governance/gate', () => ({ holdForApproval: jest.fn(async () => false) }));

type MockedModel = Record<string, jest.Mock>;
const MockedCapitalActivity = CapitalActivity as unknown as MockedModel;
const MockedCapitalAllocation = CapitalAllocation as unknown as MockedModel;
const MockedDistributionAllocation = DistributionAllocation as unknown as MockedModel;

const capitalCallService = CapitalCallService.prototype as unknown as Record<string, jest.Mock>;
const distributionService = DistributionService.prototype as unknown as Record<string, jest.Mock>;
const allocationService = AllocationService.prototype as unknown as Record<string, jest.Mock>;
const notificationService = NotificationService.prototype as unknown as Record<string, jest.Mock>;

const activityRecord = (overrides: Record<string, unknown> = {}) => {
  const activity: any = { id: 1, fundId: 1, eventType: 'capital_call', status: 'draft', ...overrides };
  activity.update = jest.fn(async (changes: Record<string, unknown>) => Object.assign(activity, changes));
  return activity;
};

const makeReq = (overrides: Record<string, any> = {}) =>
  ({ body: {}, params: {}, query: {}, user: { id: 7, role: 'manager' }, ...overrides }) as any;

const makeRes = () => {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res as Response & { status: jest.Mock; json: jest.Mock };
};

const statusOf = (res: { status: jest.Mock }) => res.status.mock.calls[0]?.[0] ?? 200;
const bodyOf = (res: { json: jest.Mock }) => res.json.mock.calls[0]?.[0];

describe('CapitalActivityController', () => {
  let controller: CapitalActivityController;

  beforeEach(() => {
    controller = new CapitalActivityController();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getCapitalActivities', () => {
    it('returns paginated activities for a fund', async () => {
      MockedCapitalActivity.findAndCountAll.mockResolvedValue({ rows: [activityRecord()], count: 21 });
      const res = makeRes();

      await controller.getCapitalActivities(
        makeReq({ params: { fundId: '1' }, query: { eventType: 'capital_call', status: 'approved', page: '2', limit: '10' } }),
        res
      );

      expect(MockedCapitalActivity.findAndCountAll).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { fundId: 1, eventType: 'capital_call', status: 'approved' },
          limit: 10,
          offset: 10,
          order: [['eventDate', 'DESC']],
        })
      );
      expect(bodyOf(res).pagination).toEqual({ total: 21, page: 2, limit: 10, totalPages: 3 });
    });

    it('lists every fund when no fundId is given', async () => {
      MockedCapitalActivity.findAndCountAll.mockResolvedValue({ rows: [], count: 0 });
      await controller.getCapitalActivities(makeReq(), makeRes());
      expect(MockedCapitalActivity.findAndCountAll.mock.calls[0][0].where).toEqual({});
    });

    it('rejects an invalid fund id with 400', async () => {
      const res = makeRes();
      await controller.getCapitalActivities(makeReq({ query: { fundId: 'abc' } }), res);
      expect(statusOf(res)).toBe(400);
      expect(MockedCapitalActivity.findAndCountAll).not.toHaveBeenCalled();
    });

    it('returns 500 when the query fails', async () => {
      MockedCapitalActivity.findAndCountAll.mockRejectedValue(new Error('Database connection failed'));
      const res = makeRes();
      await controller.getCapitalActivities(makeReq(), res);
      expect(statusOf(res)).toBe(500);
    });
  });

  describe('getCapitalActivity', () => {
    it('returns a capital call with its capital allocations', async () => {
      MockedCapitalActivity.findByPk.mockResolvedValue(activityRecord());
      MockedCapitalAllocation.findAll.mockResolvedValue([{ id: 11 }]);
      const res = makeRes();

      await controller.getCapitalActivity(makeReq({ params: { id: '1' } }), res);

      expect(MockedCapitalAllocation.findAll.mock.calls[0][0].where).toEqual({ capitalActivityId: 1 });
      expect(MockedDistributionAllocation.findAll).not.toHaveBeenCalled();
      expect(bodyOf(res).data.allocations).toEqual([{ id: 11 }]);
    });

    it('returns a distribution with its distribution allocations', async () => {
      MockedCapitalActivity.findByPk.mockResolvedValue(activityRecord({ eventType: 'distribution' }));
      MockedDistributionAllocation.findAll.mockResolvedValue([{ id: 21 }]);
      const res = makeRes();
      await controller.getCapitalActivity(makeReq({ params: { id: '1' } }), res);
      expect(bodyOf(res).data.allocations).toEqual([{ id: 21 }]);
    });

    it('returns 404 for a non-numeric or missing id', async () => {
      const res = makeRes();
      await controller.getCapitalActivity(makeReq({ params: { id: 'abc' } }), res);
      expect(statusOf(res)).toBe(404);
      expect(MockedCapitalActivity.findByPk).not.toHaveBeenCalled();

      MockedCapitalActivity.findByPk.mockResolvedValue(null);
      const res2 = makeRes();
      await controller.getCapitalActivity(makeReq({ params: { id: '99' } }), res2);
      expect(statusOf(res2)).toBe(404);
    });
  });

  describe('createCapitalCall', () => {
    it('delegates to CapitalCallService with the creating user', async () => {
      capitalCallService.createCapitalCall.mockResolvedValue({ capitalActivity: { id: 1 }, allocations: [] });
      const res = makeRes();
      const body = { fundId: 1, totalAmount: '5000000', dueDate: '2026-03-15', allocationMethod: 'pro_rata' };

      await controller.createCapitalCall(makeReq({ body }), res);

      expect(capitalCallService.createCapitalCall).toHaveBeenCalledWith({ ...body, createdBy: 7 });
      expect(statusOf(res)).toBe(201);
    });

    it('requires an authenticated user', async () => {
      const res = makeRes();
      await controller.createCapitalCall(makeReq({ user: undefined }), res);
      expect(statusOf(res)).toBe(401);
      expect(capitalCallService.createCapitalCall).not.toHaveBeenCalled();
    });

    it('maps an AppError to its status code', async () => {
      capitalCallService.createCapitalCall.mockRejectedValue(new AppError('No eligible commitments', 400));
      const res = makeRes();
      await controller.createCapitalCall(makeReq({ body: { fundId: 1 } }), res);
      expect(statusOf(res)).toBe(400);
      expect(bodyOf(res)).toEqual({ success: false, error: 'No eligible commitments' });
    });

    it('maps a "not found" error to 404', async () => {
      capitalCallService.createCapitalCall.mockRejectedValue(new Error('Fund not found'));
      const res = makeRes();
      await controller.createCapitalCall(makeReq({ body: { fundId: 999 } }), res);
      expect(statusOf(res)).toBe(404);
    });

    it('maps a duplicate event number to 409', async () => {
      capitalCallService.createCapitalCall.mockRejectedValue(
        Object.assign(new Error('duplicate'), { name: 'SequelizeUniqueConstraintError' })
      );
      const res = makeRes();
      await controller.createCapitalCall(makeReq({ body: { fundId: 1 } }), res);
      expect(statusOf(res)).toBe(409);
    });
  });

  describe('createDistribution', () => {
    it('delegates to DistributionService with the creating user', async () => {
      distributionService.createDistribution.mockResolvedValue({ capitalActivity: { id: 2 } });
      const res = makeRes();
      await controller.createDistribution(makeReq({ body: { fundId: 1, totalAmount: '1000000' } }), res);
      expect(distributionService.createDistribution).toHaveBeenCalledWith({ fundId: 1, totalAmount: '1000000', createdBy: 7 });
      expect(statusOf(res)).toBe(201);
    });
  });

  describe('approveCapitalActivity', () => {
    it('approves a capital call through CapitalCallService', async () => {
      MockedCapitalActivity.findByPk.mockResolvedValue(activityRecord());
      const res = makeRes();
      await controller.approveCapitalActivity(makeReq({ params: { id: '1' } }), res);
      expect(capitalCallService.approveCapitalCall).toHaveBeenCalledWith(1, 7);
      expect(bodyOf(res)).toEqual({ success: true, data: null, message: 'Capital activity approved successfully' });
    });

    it('approves a distribution through DistributionService', async () => {
      MockedCapitalActivity.findByPk.mockResolvedValue(activityRecord({ eventType: 'distribution' }));
      await controller.approveCapitalActivity(makeReq({ params: { id: '1' } }), makeRes());
      expect(distributionService.approveDistribution).toHaveBeenCalledWith(1, 7);
    });

    it('rejects other activity types with 400', async () => {
      MockedCapitalActivity.findByPk.mockResolvedValue(activityRecord({ eventType: 'equalization' }));
      const res = makeRes();
      await controller.approveCapitalActivity(makeReq({ params: { id: '1' } }), res);
      expect(statusOf(res)).toBe(400);
    });

    it('returns 404 for a missing activity', async () => {
      MockedCapitalActivity.findByPk.mockResolvedValue(null);
      const res = makeRes();
      await controller.approveCapitalActivity(makeReq({ params: { id: '1' } }), res);
      expect(statusOf(res)).toBe(404);
    });
  });

  describe('payments', () => {
    it('records a capital call payment', async () => {
      MockedCapitalAllocation.findByPk.mockResolvedValue({ id: 5 });
      const res = makeRes();
      await controller.updateCapitalAllocationPayment(
        makeReq({ params: { allocationId: '5' }, body: { paidAmount: '250000', paidDate: '2026-03-10', notes: 'wire' } }),
        res
      );
      expect(capitalCallService.recordCapitalCallPayment).toHaveBeenCalledWith(5, '250000', new Date('2026-03-10'), 'wire', 7);
      expect(statusOf(res)).toBe(200);
    });

    it('returns 404 for an unknown capital allocation', async () => {
      MockedCapitalAllocation.findByPk.mockResolvedValue(null);
      const res = makeRes();
      await controller.updateCapitalAllocationPayment(makeReq({ params: { allocationId: '5' } }), res);
      expect(statusOf(res)).toBe(404);
      expect(capitalCallService.recordCapitalCallPayment).not.toHaveBeenCalled();
    });

    it('processes distribution payments', async () => {
      const res = makeRes();
      await controller.processDistributionPayments(makeReq({ params: { id: '3' }, body: { paymentDate: '2026-04-01' } }), res);
      expect(distributionService.processDistributionPayments).toHaveBeenCalledWith(3, new Date('2026-04-01'));
      expect(bodyOf(res)).toEqual({ success: true, data: null, message: 'Distribution payments processed successfully' });
    });

    it('updates a distribution allocation payment', async () => {
      MockedDistributionAllocation.findByPk.mockResolvedValue({ id: 8 });
      await controller.updateDistributionAllocationPayment(
        makeReq({ params: { allocationId: '8' }, body: { paymentDate: '2026-04-01' } }),
        makeRes()
      );
      expect(allocationService.updateDistributionAllocationPayment).toHaveBeenCalledWith(8, new Date('2026-04-01'), undefined);
    });
  });

  describe('summaries and notifications', () => {
    it('returns the capital call summary', async () => {
      MockedCapitalActivity.findByPk.mockResolvedValue(activityRecord());
      capitalCallService.getCapitalCallSummary.mockResolvedValue({ totalCalled: '5000000.00' });
      const res = makeRes();
      await controller.getCapitalCallSummary(makeReq({ params: { id: '1' } }), res);
      expect(bodyOf(res).data).toEqual({ totalCalled: '5000000.00' });
    });

    it('sends a capital call reminder', async () => {
      MockedCapitalAllocation.findByPk.mockResolvedValue({ id: 5 });
      const res = makeRes();
      await controller.sendCapitalCallReminder(makeReq({ params: { allocationId: '5' } }), res);
      expect(notificationService.sendCapitalCallReminder).toHaveBeenCalledWith(5);
      expect(bodyOf(res)).toEqual({ success: true, data: null, message: 'Reminder sent successfully' });
    });
  });

  describe('cancelCapitalActivity', () => {
    it('cancels the activity and its capital allocations', async () => {
      const activity = activityRecord();
      MockedCapitalActivity.findByPk.mockResolvedValue(activity);
      const res = makeRes();

      await controller.cancelCapitalActivity(makeReq({ params: { id: '1' }, body: { reason: 'Deal fell through' } }), res);

      expect(activity.update).toHaveBeenCalledWith({ status: 'cancelled', notes: 'Deal fell through' });
      expect(MockedCapitalAllocation.update).toHaveBeenCalledWith({ status: 'cancelled' }, { where: { capitalActivityId: 1 } });
      expect(bodyOf(res)).toEqual({ success: true, data: null, message: 'Capital activity cancelled successfully' });
    });

    it('refuses to cancel a completed activity', async () => {
      const activity = activityRecord({ status: 'completed' });
      MockedCapitalActivity.findByPk.mockResolvedValue(activity);
      const res = makeRes();
      await controller.cancelCapitalActivity(makeReq({ params: { id: '1' } }), res);
      expect(statusOf(res)).toBe(400);
      expect(activity.update).not.toHaveBeenCalled();
    });
  });

  describe('updateCapitalActivity', () => {
    it('updates a draft activity', async () => {
      const activity = activityRecord();
      MockedCapitalActivity.findByPk.mockResolvedValue(activity);
      const res = makeRes();
      await controller.updateCapitalActivity(makeReq({ params: { id: '1' }, body: { description: 'Q1 call' } }), res);
      expect(activity.update).toHaveBeenCalledWith({ description: 'Q1 call' });
      expect(bodyOf(res).data).toBe(activity);
    });

    it('refuses to update a completed activity', async () => {
      MockedCapitalActivity.findByPk.mockResolvedValue(activityRecord({ status: 'completed' }));
      const res = makeRes();
      await controller.updateCapitalActivity(makeReq({ params: { id: '1' }, body: { status: 'draft' } }), res);
      expect(statusOf(res)).toBe(400);
    });

    it('refuses status, approval and governance fields so an edit cannot bypass maker-checker', async () => {
      for (const body of [
        { status: 'approved' },
        { approvedBy: 4, approvedAt: '2026-12-12' },
        { description: 'ok', metadata: { governance: { approvalRequestId: 999, approverIds: [4] } } },
        { eventType: 'distribution' },
      ]) {
        const activity = activityRecord();
        MockedCapitalActivity.findByPk.mockResolvedValue(activity);
        const res = makeRes();
        await controller.updateCapitalActivity(makeReq({ params: { id: '1' }, body }), res);
        expect(statusOf(res)).toBe(400);
        expect(activity.update).not.toHaveBeenCalled();
      }
    });
  });
});
