import { Response } from 'express';
import { IllegalTransitionError } from '../src/utils/stateMachine';
import sequelize from '../src/db/database';
import FeeController from '../src/controllers/FeeController';
import ManagementFeeService from '../src/services/ManagementFeeService';
import { CreditFacilityController } from '../src/controllers/creditFacilityController';
import { DrawdownService } from '../src/services/DrawdownService';
import InvestorTransferController from '../src/controllers/InvestorTransferController';
import InvestorTransferService from '../src/services/InvestorTransferService';
import ClosingController from '../src/controllers/ClosingController';
import ClosingWorkflowService from '../src/services/ClosingWorkflowService';
import CapitalActivityController from '../src/controllers/CapitalActivityController';
import CapitalActivity from '../src/models/CapitalActivity';
import WaterfallController from '../src/controllers/WaterfallController';
import DistributionEvent from '../src/models/DistributionEvent';
import investmentController from '../src/controllers/InvestmentController';
import Investment from '../src/models/Investment';
import hedgeFundController from '../src/controllers/HedgeFundController';
import hedgeFundService from '../src/services/HedgeFundService';
import governanceController from '../src/controllers/GovernanceController';
import { approvalService } from '../src/services/governance';
import DocumentController from '../src/controllers/DocumentController';
import DocumentService from '../src/services/DocumentService';
import { GeneralLedgerController } from '../src/controllers/generalLedgerController';
import { GeneralLedgerService } from '../src/services/GeneralLedgerService';

// A status change the lifecycle refuses is answered 409 by the error handler. Every controller that
// answers its own errors must give the same status. Each case makes the call the controller depends
// on refuse a transition and records what the controller answers.

jest.mock('../src/services/governance/gate', () => ({ holdForApproval: jest.fn(async () => false) }));

const refused = () => new IllegalTransitionError('a record', 'done', 'draft', []);
const reject = () => jest.fn(async () => {
  throw refused();
});

type Answer = { status: number; error?: string };

const answer = async (handler: (req: never, res: Response) => unknown, req: Record<string, unknown>): Promise<Answer> => {
  const result: Answer = { status: 0 };
  const res = {} as Response & Record<string, jest.Mock>;
  res.status = jest.fn((code: number) => {
    result.status = code;
    return res;
  });
  res.json = jest.fn((body: { error?: string }) => {
    result.error = body?.error;
    return res;
  });
  res.send = jest.fn(() => res);
  res.setHeader = jest.fn();
  await handler({ params: {}, query: {}, body: {}, user: { id: 1, role: 'admin' }, ...req } as never, res);
  return result;
};

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(sequelize, 'transaction').mockImplementation((async (fn?: unknown) => {
    const transaction = { commit: jest.fn(), rollback: jest.fn(), LOCK: { UPDATE: 'UPDATE' } };
    return typeof fn === 'function' ? fn(transaction) : transaction;
  }) as never);
});

const cases: Array<[string, () => Promise<Answer>]> = [
  ['FeeController', () => {
    jest.spyOn(ManagementFeeService.prototype, 'reverseFeeCalculation').mockImplementation(reject());
    return answer(new FeeController().reverseFeeCalculation, { params: { calculationId: '1' }, body: { reason: 'x' } });
  }],
  ['CreditFacilityController', () => {
    jest.spyOn(DrawdownService.prototype, 'approveDrawdown').mockImplementation(reject());
    return answer(new CreditFacilityController().approveDrawdown, { params: { id: '1' } });
  }],
  ['InvestorTransferController', () => {
    jest.spyOn(InvestorTransferService.prototype, 'cancelTransfer').mockImplementation(reject());
    return answer(new InvestorTransferController().cancelTransfer, { params: { transferId: '1' }, body: { reason: 'x' } });
  }],
  ['ClosingController', () => {
    jest.spyOn(ClosingWorkflowService.prototype, 'updateClosingStep').mockImplementation(reject());
    return answer(new ClosingController().updateClosingStep, { params: { closingId: '1', stepNumber: '1' } });
  }],
  ['CapitalActivityController', () => {
    jest.spyOn(CapitalActivity, 'findByPk').mockResolvedValue({ id: 1, status: 'approved', update: reject() } as never);
    const controller = new CapitalActivityController();
    return answer(controller.cancelCapitalActivity.bind(controller), { params: { id: '1' }, body: { reason: 'x' } });
  }],
  ['WaterfallController', () => {
    jest.spyOn(DistributionEvent, 'findByPk').mockResolvedValue({ id: 1, update: reject() } as never);
    return answer(new WaterfallController().updateDistributionEventStatus, { params: { eventId: '1' }, body: { status: 'processed' } });
  }],
  ['InvestmentController', () => {
    jest.spyOn(Investment, 'findByPk').mockResolvedValue({ id: 1, initialCost: '1', currentValue: '1', realizedValue: '0', update: reject() } as never);
    return answer(investmentController.updateInvestment, { params: { id: '1' }, body: { status: 'fully_exited' } });
  }],
  ['HedgeFundController', () => {
    jest.spyOn(hedgeFundService, 'updateShareClass').mockImplementation(reject());
    return answer(hedgeFundController.updateShareClass, { params: { id: '1' } });
  }],
  ['GovernanceController', () => {
    jest.spyOn(approvalService, 'approve').mockImplementation(reject());
    return answer(governanceController.approve, { params: { id: '1' } });
  }],
  ['DocumentController', () => {
    jest.spyOn(DocumentService.prototype, 'approveDocument').mockImplementation(reject());
    return answer(new DocumentController().approveDocument, { params: { documentId: '1' }, body: { decision: 'approve' } });
  }],
  ['GeneralLedgerController', () => {
    jest.spyOn(GeneralLedgerService.prototype, 'postJournalEntry').mockImplementation(reject());
    return answer(new GeneralLedgerController().postJournalEntry, { params: { id: '1' } });
  }],
];

describe('a refused status change answers 409 from every controller that answers its own errors', () => {
  it.each(cases)('%s', async (_name, run) => {
    expect(await run()).toEqual({ status: 409, error: refused().message });
  });
});
