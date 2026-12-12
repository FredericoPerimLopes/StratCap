/**
 * Shared mocks for frontend unit tests.
 *
 * Component tests mock the API client module instead of the network:
 *
 *   jest.mock('../../../services/api', () => require('../../setup/mocks').createApiModuleMock());
 *   import { fundAPI } from '../../../services/api';
 *   (fundAPI.create as jest.Mock).mockResolvedValue(apiResponse(createMockFund()));
 *
 * The real `services/api` module reads `import.meta.env` and boots the Redux store, neither of
 * which runs under ts-jest's CommonJS output, so it must never be loaded by a unit test.
 */
import React from 'react';
import { render, RenderOptions, RenderResult } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

type MockedClient = Record<string, jest.Mock>;

const client = (...methods: string[]): MockedClient =>
  Object.fromEntries(methods.map((m) => [m, jest.fn(() => Promise.resolve(apiResponse(null)))]));

/** Factory for `jest.mock('.../services/api', factory)`: every client method is a jest.fn resolving to an empty API body. */
export const createApiModuleMock = () => {
  const crud = ['getAll', 'getById', 'create', 'update', 'delete'];
  const mocked = {
    __esModule: true,
    authAPI: client('login', 'register', 'logout', 'getProfile', 'updateProfile', 'changePassword', 'refreshToken'),
    fundFamilyAPI: client(...crud, 'getSummary', 'addUser', 'removeUser'),
    fundAPI: client(...crud, 'getInvestorClasses'),
    investorAPI: client(...crud, 'getByFund', 'getPortfolio', 'getDueDiligence', 'updateKycStatus', 'updateAmlStatus'),
    commitmentAPI: client(...crud, 'updateStatus'),
    capitalActivityAPI: client(...crud, 'cancel', 'approve', 'complete'),
    transactionAPI: client(...crud),
    investmentAPI: client(...crud, 'getByFund', 'recordValuation', 'getValuations'),
    documentAPI: client('list', 'search', 'getById', 'upload', 'download', 'approve', 'delete', 'getPendingApprovals', 'getVersions'),
    investorTransferAPI: client(...crud, 'getByFund', 'submit', 'approve', 'reject', 'complete'),
    configurationAPI: client('getSystem', 'updateSystem', 'updateSystemKey', 'getPreferences', 'updatePreferences', 'getAuditLogs'),
    waterfallAPI: client('calculateWaterfall', 'calculateClawback', 'getFundWaterfallCalculations', 'getWaterfallCalculation'),
    generalLedgerAPI: client('getJournalEntries', 'getJournalEntryById', 'createJournalEntry', 'getTrialBalance', 'getChartOfAccounts'),
    default: client('get', 'post', 'put', 'patch', 'delete'),
  };
  return mocked;
};

/** Shape an axios response the way the StratCap API answers: `{ success, data }`. */
export const apiResponse = <T,>(data: T, extra: Record<string, unknown> = {}) => ({
  data: { success: true, data, ...extra },
  status: 200,
  statusText: 'OK',
  headers: {},
  config: {},
});

/** An axios-style rejection carrying the API's error body. */
export const apiError = (status: number, body: Record<string, unknown>) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data: body },
  });

/** A promise you resolve by hand, for asserting loading states. */
export const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

export const createMockFundFamily = (overrides: Record<string, any> = {}) => ({
  id: 1,
  name: 'Test Fund Family',
  code: 'TFF',
  ...overrides,
});

export const createMockFund = (overrides: Record<string, any> = {}) => ({
  id: 7,
  fundFamilyId: 1,
  name: 'Growth Fund III',
  code: 'GF3',
  type: 'master',
  vintage: 2024,
  targetSize: '500000000.00',
  hardCap: '600000000.00',
  managementFeeRate: '0.0200',
  carriedInterestRate: '0.2000',
  preferredReturnRate: '0.0800',
  investmentPeriodEnd: '2029-12-31',
  termEnd: '2034-12-31',
  extensionPeriods: 2,
  extensionLength: 12,
  currency: 'USD',
  status: 'investing',
  settings: {},
  ...overrides,
});

export const createMockInvestor = (overrides: Record<string, any> = {}) => ({
  id: 11,
  name: 'Northwind Pension',
  legalName: 'Northwind Public Employees Pension Plan',
  type: 'institution',
  entityType: 'pension',
  domicile: 'US',
  taxResidence: 'US',
  primaryEmail: 'ops@northwind.example',
  accreditedInvestor: true,
  qualifiedPurchaser: true,
  kycStatus: 'approved',
  amlStatus: 'approved',
  metadata: {},
  ...overrides,
});

interface RouterRenderOptions extends Omit<RenderOptions, 'wrapper'> {
  /** Initial URL, e.g. '/funds/7/edit'. */
  route?: string;
  /** Route pattern the component is mounted at, e.g. '/funds/:id/edit'. */
  path?: string;
}

/** Render a component inside a MemoryRouter so useNavigate/useParams work. */
export const renderWithRouter = (ui: React.ReactElement, { route = '/', path = '*', ...options }: RouterRenderOptions = {}): RenderResult =>
  render(
    React.createElement(
      MemoryRouter,
      { initialEntries: [route], future: { v7_startTransition: true, v7_relativeSplatPath: true } },
      React.createElement(Routes, null, React.createElement(Route, { path, element: ui }))
    ),
    options
  );
