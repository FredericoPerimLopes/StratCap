import sequelize from '../src/db/database';
import { AppError } from '../src/middleware/errorHandler';
import hedgeFundService from '../src/services/HedgeFundService';
import realEstateService from '../src/services/RealEstateService';
import InvestorStatementService from '../src/services/InvestorStatementService';
import DocumentService from '../src/services/DocumentService';
import { GeneralLedgerService } from '../src/services/GeneralLedgerService';
import PerformanceAnalyticsService from '../src/services/PerformanceAnalyticsService';
import lpPortalController, {
  resolveScopedInvestorId,
  enforceLinkedInvestorScope,
  parseTaxYear,
} from '../src/controllers/LpPortalController';
import {
  Fund as MockFundRegistry,
  InvestorEntity as MockInvestorRegistry,
  Commitment as MockCommitmentRegistry,
  Transaction as MockTransactionRegistry,
  FeeCalculation as MockFeeCalcRegistry,
  FeeOffset as MockFeeOffsetRegistry,
  FeeWaiver as MockFeeWaiverRegistry,
  Investment as MockInvestmentRegistry,
  RealEstateProperty as MockREPropRegistry,
  PropertyDebt as MockPropDebtRegistry,
} from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';
import DistributionAllocation from '../src/models/DistributionAllocation';
import CapitalActivity from '../src/models/CapitalActivity';
import Fund from '../src/models/Fund';
import Commitment from '../src/models/Commitment';
import HedgeShareClass from '../src/models/HedgeShareClass';
import InvestorHighWaterMark from '../src/models/InvestorHighWaterMark';
import SubscriptionRedemption from '../src/models/SubscriptionRedemption';
import RealEstateProperty from '../src/models/RealEstateProperty';
import PropertyDebt from '../src/models/PropertyDebt';

// Mock the barrel models registry so no DB models/associations run in unit mode.
jest.mock('../src/models', () => {
  const mkModel = () => ({
    findByPk: jest.fn(),
    findOne: jest.fn(),
    findAll: jest.fn(),
    create: jest.fn(),
    count: jest.fn(),
  });
  return {
    sequelize: { sync: jest.fn(), close: jest.fn() },
    User: mkModel(),
    Commitment: mkModel(),
    Fund: mkModel(),
    InvestorEntity: mkModel(),
    Transaction: mkModel(),
    CapitalActivity: mkModel(),
    HedgeShareClass: mkModel(),
    InvestorHighWaterMark: mkModel(),
    SubscriptionRedemption: mkModel(),
    FeeCalculation: mkModel(),
    InvestorClass: mkModel(),
    FundFamily: mkModel(),
    FeeOffset: mkModel(),
    FeeWaiver: mkModel(),
    Investment: mkModel(),
    RealEstateProperty: mkModel(),
    PropertyDebt: mkModel(),
  };
});

const fakeTransaction = { LOCK: { UPDATE: 'UPDATE' } };

const makeRecord = <T extends Record<string, any>>(values: T) => {
  const inst: any = { ...values };
  inst.update = jest.fn(async (changes: Record<string, any>) => Object.assign(inst, changes));
  inst.set = jest.fn((changes: Record<string, any>) => Object.assign(inst, changes));
  inst.changed = jest.fn();
  inst.save = jest.fn(async () => inst);
  return inst as T & { update: jest.Mock; set: jest.Mock; save: jest.Mock; changed: jest.Mock };
};

const makeRes = () => {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as any,
    status: jest.fn(function (this: any, code: number) {
      this.statusCode = code;
      return this;
    }),
    json: jest.fn(function (this: any, payload: any) {
      this.body = payload;
      return this;
    }),
    setHeader: jest.fn(function (this: any, k: string, v: string) {
      this.headers[k] = v;
    }),
    send: jest.fn(function (this: any, payload: any) {
      this.body = payload;
      return this;
    }),
    end: jest.fn(function (this: any, payload: any) {
      this.body = payload;
      return this;
    }),
  };
  return res;
};

beforeEach(() => {
  jest.clearAllMocks();
  jest
    .spyOn(sequelize, 'transaction')
    .mockImplementation((async (cb: (t: unknown) => unknown) => cb(fakeTransaction)) as any);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('LpPortalController scoping & endpoints', () => {
  it('allows linked LP user for own investor and forbids accessing another investor or unlinked user', async () => {
    const selfReq: any = { user: { id: 10, role: 'viewer', investorEntityId: 7 }, query: {}, params: {} };
    await expect(resolveScopedInvestorId(selfReq)).resolves.toEqual({ investorEntityId: 7, privileged: false });

    const crossReq: any = {
      user: { id: 10, role: 'viewer', investorEntityId: 7 },
      query: { investorEntityId: '8' },
      params: {},
    };
    await expect(resolveScopedInvestorId(crossReq)).rejects.toMatchObject({ statusCode: 403 });

    const unlinkedReq: any = { user: { id: 11, role: 'viewer', investorEntityId: null }, query: {}, params: {} };
    await expect(resolveScopedInvestorId(unlinkedReq)).rejects.toMatchObject({ statusCode: 403 });

    expect(enforceLinkedInvestorScope(selfReq, undefined)).toBe(7);
    expect(() => enforceLinkedInvestorScope(selfReq, 8)).toThrow(AppError);
  });

  it('allows admin/manager to pick investor, falls back to first investor or null when empty, and 404s unknown', async () => {
    (MockInvestorRegistry.findByPk as jest.Mock).mockResolvedValueOnce({ id: 9 });
    const picked: any = { user: { id: 1, role: 'admin' }, query: { investorEntityId: '9' }, params: {} };
    await expect(resolveScopedInvestorId(picked)).resolves.toEqual({ investorEntityId: 9, privileged: true });

    (MockInvestorRegistry.findByPk as jest.Mock).mockResolvedValueOnce(null);
    await expect(resolveScopedInvestorId(picked)).rejects.toMatchObject({ statusCode: 404 });

    (MockInvestorRegistry.findOne as jest.Mock).mockResolvedValueOnce({ id: 3 });
    const defaulted: any = { user: { id: 1, role: 'manager' }, query: {}, params: {} };
    await expect(resolveScopedInvestorId(defaulted)).resolves.toEqual({ investorEntityId: 3, privileged: true });

    (MockInvestorRegistry.findOne as jest.Mock).mockResolvedValueOnce(null);
    await expect(resolveScopedInvestorId(defaulted)).resolves.toEqual({ investorEntityId: null, privileged: true });
  });

  it('validates parseTaxYear and strips internal storage fields in getDocuments', async () => {
    const currentYear = new Date().getUTCFullYear();
    expect(parseTaxYear(undefined)).toBe(currentYear - 1);
    expect(parseTaxYear('2024')).toBe(2024);
    expect(() => parseTaxYear('not-a-year')).toThrow(AppError);

    (MockCommitmentRegistry.findAll as jest.Mock).mockResolvedValueOnce([{ fundId: 2 }]);
    jest
      .spyOn(DocumentService.prototype, 'searchDocuments')
      .mockResolvedValueOnce({
        documents: [
          {
            id: 'doc-1',
            name: 'Subscription.pdf',
            originalName: 'Subscription.pdf',
            category: 'legal',
            entityType: 'investor',
            entityId: 7,
            size: 1024,
            mimeType: 'application/pdf',
            uploadDate: '2025-01-10T00:00:00Z',
            status: 'approved',
            version: 1,
            accessLevel: 'confidential',
            filePath: '/secret/disk/path.pdf',
            path: '/secret/disk/path.pdf',
            uploadedBy: 1,
            tags: ['signed'],
          },
          {
            id: 'doc-2',
            name: 'InternalMemo.pdf',
            originalName: 'InternalMemo.pdf',
            category: 'compliance',
            entityType: 'investor',
            entityId: 7,
            size: 512,
            mimeType: 'application/pdf',
            uploadDate: '2025-01-11T00:00:00Z',
            status: 'approved',
            version: 1,
            accessLevel: 'internal',
            filePath: '/secret/internal.pdf',
          },
        ] as any,
        total: 2,
      })
      .mockResolvedValueOnce({ documents: [], total: 0 });

    const req: any = { user: { id: 10, role: 'viewer', investorEntityId: 7 }, query: {}, params: {} };
    const res = makeRes();
    const next = jest.fn();
    await lpPortalController.getDocuments(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body.data.documents).toHaveLength(1);
    expect(res.body.data.documents[0].id).toBe('doc-1');
    expect(res.body.data.documents[0].filePath).toBeUndefined();
    expect(res.body.data.documents[0].path).toBeUndefined();
    expect(res.body.data.documents[0].uploadedBy).toBeUndefined();
  });
});

describe('InvestorStatementService ILPA v2.0 & Schedule K-1', () => {
  it('generates reconciled ILPA v2.0 report and escapes CSV output cleanly', async () => {
    (MockFundRegistry.findByPk as jest.Mock).mockResolvedValue({
      id: 1,
      name: 'Flagship PE I',
      code: 'PE-1',
      vintage: 2023,
      assetClass: 'private_equity',
      liquidityStructure: 'closed_end',
      currency: 'USD',
      targetSize: '100000000.00',
    });
    (MockInvestorRegistry.findByPk as jest.Mock).mockResolvedValue({
      id: 5,
      name: 'Apex, Inc. "Partner"',
      legalName: 'Apex Partner LP',
      type: 'institution',
    });
    (MockCommitmentRegistry.findAll as jest.Mock).mockResolvedValue([
      {
        id: 10,
        fundId: 1,
        investorEntityId: 5,
        commitmentAmount: '5000000.00',
        status: 'active',
        investorEntity: { id: 5, name: 'Apex, Inc. "Partner"' },
      },
      {
        id: 11,
        fundId: 1,
        investorEntityId: 6,
        commitmentAmount: '5000000.00',
        status: 'active',
        investorEntity: { id: 6, name: 'Other LP' },
      },
    ]);
    (MockTransactionRegistry.findAll as jest.Mock).mockResolvedValue([
      {
        id: 1,
        commitmentId: 10,
        transactionType: 'capital_call',
        amount: '1000000.00',
        transactionDate: new Date('2024-06-01T00:00:00Z'),
        category: 'capital_call',
      },
      {
        id: 2,
        commitmentId: 10,
        transactionType: 'distribution',
        amount: '250000.00',
        transactionDate: new Date('2024-11-15T00:00:00Z'),
        category: 'capital_gain',
      },
    ]);
    jest.spyOn(DistributionAllocation, 'findAll').mockResolvedValue([
      { id: 21, commitmentId: 10, gain: '50000.00', distributionDate: new Date('2024-11-15T00:00:00Z') } as any,
    ]);
    (MockFeeCalcRegistry.findAll as jest.Mock).mockResolvedValue([
      {
        id: 31,
        feeType: 'management',
        periodEndDate: new Date('2024-12-31T00:00:00Z'),
        grossFeeAmount: '100000.00',
        netFeeAmount: '80000.00',
      },
    ]);
    (MockFeeOffsetRegistry.findAll as jest.Mock).mockResolvedValue([{ id: 1, offsetAmount: '20000.00' }]);
    (MockFeeWaiverRegistry.findAll as jest.Mock).mockResolvedValue([]);

    jest
      .spyOn(PerformanceAnalyticsService, 'calculateFundPerformance')
      .mockResolvedValue({ grossIrr: 18.5 } as any);
    jest
      .spyOn(PerformanceAnalyticsService, 'calculateInvestorPerformance')
      .mockResolvedValueOnce({ netIrr: 14.2, tvpi: 1.35, dpi: 0.25, rvpi: 1.1, moic: 1.35, nav: 1100000 } as any)
      .mockResolvedValueOnce({ nav: 0 } as any);

    const report = await InvestorStatementService.generateIlpaQuarterlyReport(1, {
      investorId: 5,
      startDate: new Date('2024-10-01T00:00:00Z'),
      endDate: new Date('2024-12-31T00:00:00Z'),
    });

    expect(report.standard).toBe('ILPA_2.0');
    expect(report.scope).toBe('investor');
    expect(report.capitalAccountRollforward.beginningBalance).toBe(1000000);
    expect(report.capitalAccountRollforward.distributions).toBe(250000);
    expect(report.capitalAccountRollforward.managementFees).toBe(40000); // 50% share of $80k
    expect(report.capitalAccountRollforward.realizedGainLoss).toBe(50000);
    expect(report.capitalAccountRollforward.endingBalance).toBe(1100000);
    // Rollforward check: 1,000,000 - 250,000 - 40,000 + 50,000 = 760,000 book => +340,000 unrealized
    expect(report.capitalAccountRollforward.unrealizedAppreciation).toBe(340000);
    expect(report.feesAndExpensesBreakdown.managementFeeOffsets).toBe(10000);

    const csv = InvestorStatementService.formatIlpaReportCsv(report);
    expect(csv).toContain('Section,Field,Value');
    expect(csv).toContain('"Apex, Inc. ""Partner"""');
  });

  it('generates Schedule K-1 for Real Estate (Box 2) and renders valid PDF bytes', async () => {
    (MockInvestorRegistry.findByPk as jest.Mock).mockResolvedValue({
      id: 5,
      name: 'Apex Pension',
      legalName: 'Apex State Pension',
      type: 'institution',
      domicile: 'US',
      taxResidence: 'US',
      taxId: '12-3456789',
    });
    (MockFundRegistry.findByPk as jest.Mock).mockResolvedValue({
      id: 2,
      name: 'Core Real Estate I',
      code: 'RE-1',
      assetClass: 'real_estate',
      taxStructure: 'partnership',
      currency: 'USD',
      settings: { ein: '98-7654321' },
    });
    (MockCommitmentRegistry.findAll as jest.Mock).mockResolvedValue([
      { id: 20, investorEntityId: 5, commitmentAmount: '10000000.00', status: 'active' },
      { id: 21, investorEntityId: 6, commitmentAmount: '10000000.00', status: 'active' },
    ]);
    (MockTransactionRegistry.findAll as jest.Mock).mockResolvedValue([]);
    jest.spyOn(CapitalAllocation, 'findAll').mockResolvedValue([]);
    jest.spyOn(DistributionAllocation, 'findAll').mockResolvedValue([]);
    (MockFeeCalcRegistry.findAll as jest.Mock).mockResolvedValue([]);
    (MockInvestmentRegistry.findAll as jest.Mock).mockResolvedValue([]);
    (MockREPropRegistry.findAll as jest.Mock).mockResolvedValue([
      {
        id: 101,
        status: 'stabilized',
        acquisitionDate: new Date('2023-01-01T00:00:00Z'),
        annualNoi: '2000000.00',
        ownershipPercentage: '1.0000',
      },
    ]);
    (MockPropDebtRegistry.findAll as jest.Mock).mockResolvedValue([
      { id: 201, propertyId: 101, currentBalance: '10000000.00', interestRate: '0.0500', status: 'active' },
    ]);

    const k1 = await InvestorStatementService.generateScheduleK1Package(5, 2, 2024);
    expect(k1.form).toBe('1065_Schedule_K1');
    expect(k1.partnerInfo.ownershipShare).toBe(50);
    expect(k1.partnerInfo.taxIdMasked).toBe('***-**-6789');
    expect(k1.partnershipInfo.einMasked).toBe('***-**-4321');
    // (2,000,000 NOI - 500,000 debt interest) * 50% ownership share ~ 750,000 (366 leap days in 2024 / 365)
    expect(k1.boxes.box2NetRentalRealEstateIncome).toBeGreaterThan(745000);
    expect(k1.boxes.box2NetRentalRealEstateIncome).toBeLessThan(760000);

    const pdf = await InvestorStatementService.renderScheduleK1Pdf(k1);
    expect(Buffer.isBuffer(pdf)).toBe(true);
    expect(pdf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(500);
  });
});

describe('HedgeFundService P4 batch redemption gates & series roll-up', () => {
  it('applies multi-LP fund-level gate pro rata and posts GL hedge_redemption hook', async () => {
    const sc = makeRecord({
      id: 10,
      fundId: 1,
      name: 'Class A',
      code: 'CLS-A',
      currentNavPerShare: '100.000000',
      totalShares: '10000.000000',
      totalNav: '1000000.00',
      lockUpMonths: 0,
      noticePeriodDays: 0,
      investorGatePct: '0.5000',
      fundGatePct: '0.2000', // $200k cap on $1M class
    });
    const lp1Pos = makeRecord({
      id: 101,
      fundId: 1,
      shareClassId: 10,
      investorEntityId: 5,
      seriesCode: 'MAIN',
      currentShares: '5000.000000',
      investedCapital: '500000.00',
      highWaterMarkNav: '100.000000',
      lockUpExpiryDate: null,
    });
    const lp2Pos = makeRecord({
      id: 102,
      fundId: 1,
      shareClassId: 10,
      investorEntityId: 6,
      seriesCode: 'MAIN',
      currentShares: '5000.000000',
      investedCapital: '500000.00',
      highWaterMarkNav: '100.000000',
      lockUpExpiryDate: null,
    });

    jest.spyOn(Fund, 'findByPk').mockResolvedValue({ id: 1 } as any);
    jest.spyOn(HedgeShareClass, 'findByPk').mockResolvedValue(sc as any);
    jest
      .spyOn(InvestorHighWaterMark, 'findOne')
      .mockResolvedValueOnce(lp1Pos as any)
      .mockResolvedValueOnce(lp2Pos as any);

    let seq = 1;
    jest
      .spyOn(SubscriptionRedemption, 'create')
      .mockImplementation((async (vals: Record<string, any>) => ({ id: 500 + seq++, ...vals })) as any);
    const glSpy = jest
      .spyOn(GeneralLedgerService.prototype, 'safePostOperationalEvent')
      .mockResolvedValue({ id: 901 } as any);

    const result = await hedgeFundService.processRedemptionBatch(
      1,
      {
        shareClassId: 10,
        settlementDate: '2025-03-31',
        requestDate: '2025-02-15',
        requests: [
          { investorEntityId: 5, requestedAmount: '400000' },
          { investorEntityId: 6, requestedAmount: '400000' },
        ],
      },
      { userId: 1 },
    );

    expect(result.fundGateApplied).toBe(true);
    expect(result.fundGateCap).toBe('200000.00');
    expect(result.totalApproved).toBe('200000.00');
    expect(result.totalGated).toBe('600000.00');
    expect(result.journalEntryId).toBe(901);
    expect(result.orders).toHaveLength(2);
    expect(result.orders[0].approvedAmount).toBe('100000.00');
    expect(result.orders[0].gatedAmount).toBe('300000.00');
    expect(result.orders[0].status).toBe('gated');
    expect(glSpy).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'hedge_redemption', fundId: 1, amount: '200000.00' }),
      fakeTransaction,
    );
  });

  it('rolls eligible non-MAIN series into MAIN and skips underwater series', async () => {
    const sc = makeRecord({
      id: 10,
      fundId: 1,
      currentNavPerShare: '115.000000',
    });
    const mainPos = makeRecord({
      id: 100,
      fundId: 1,
      shareClassId: 10,
      investorEntityId: 5,
      seriesCode: 'MAIN',
      currentShares: '1000.000000',
      investedCapital: '100000.00',
      highWaterMarkNav: '110.000000',
      sidePocketBalance: '0.00',
      lossCarryforward: '0.00',
      lockUpExpiryDate: null,
    });
    const eligibleSub = makeRecord({
      id: 101,
      fundId: 1,
      shareClassId: 10,
      investorEntityId: 5,
      seriesCode: 'SER-2024-01',
      currentShares: '500.000000',
      investedCapital: '50000.00',
      highWaterMarkNav: '100.000000', // 115 >= 100 -> eligible
      sidePocketBalance: '0.00',
      lossCarryforward: '0.00',
      lockUpExpiryDate: null,
      metadata: {} as Record<string, any>,
    });
    const underwaterSub = makeRecord({
      id: 102,
      fundId: 1,
      shareClassId: 10,
      investorEntityId: 5,
      seriesCode: 'SER-2024-02',
      currentShares: '200.000000',
      investedCapital: '25000.00',
      highWaterMarkNav: '125.000000', // 115 < 125 -> skipped
      sidePocketBalance: '0.00',
      lossCarryforward: '0.00',
      lockUpExpiryDate: null,
      metadata: {} as Record<string, any>,
    });

    jest.spyOn(Fund, 'findByPk').mockResolvedValue({ id: 1 } as any);
    jest.spyOn(HedgeShareClass, 'findByPk').mockResolvedValue(sc as any);
    jest.spyOn(InvestorHighWaterMark, 'findAll').mockResolvedValue([eligibleSub as any, underwaterSub as any]);
    jest.spyOn(InvestorHighWaterMark, 'findOne').mockResolvedValue(mainPos as any);

    const summary = await hedgeFundService.rollUpSeries(1, { shareClassId: 10, asOfDate: '2025-03-31' });
    expect(summary.rolledUpCount).toBe(1);
    expect(summary.skippedCount).toBe(1);
    expect(mainPos.currentShares).toBe('1500.000000');
    expect(mainPos.investedCapital).toBe('150000.00');
    expect(eligibleSub.currentShares).toBe('0.000000');
    expect(eligibleSub.metadata.rolledUpTo).toBe('MAIN');
    expect(underwaterSub.currentShares).toBe('200.000000');
  });
});

describe('RealEstateService P4 distributions & GL hooks', () => {
  it.each([
    ['operating_income', 'preferredReturn', '0.00', '99.99'],
    ['refinancing_proceeds', 'returnOfCapital', '99.99', '0.00'],
    ['return_of_capital', 'returnOfCapital', '99.99', '0.00'],
    ['disposition_gain', 'capitalGains', '0.00', '99.99'],
  ] as const)(
    'records RE %s distribution, allocates pro rata with penny remainder, and posts GL hook',
    async (category, expectedBucket, firstRoc, firstGain) => {
      jest.spyOn(Fund, 'findByPk').mockResolvedValue({ id: 2, currency: 'USD' } as any);
      jest.spyOn(CapitalActivity, 'findOne').mockResolvedValue(null);
      jest.spyOn(Commitment, 'findAll').mockResolvedValue([
        { id: 10, fundId: 2, investorEntityId: 5, investorClassId: 1, commitmentAmount: '1000000.00', status: 'active' },
        { id: 11, fundId: 2, investorEntityId: 6, investorClassId: 1, commitmentAmount: '2000000.00', status: 'active' },
      ] as any);
      jest
        .spyOn(CapitalActivity, 'create')
        .mockResolvedValue({ id: 300, fundId: 2, eventType: 'distribution' } as any);
      const allocs: any[] = [];
      jest
        .spyOn(DistributionAllocation, 'create')
        .mockImplementation((async (vals: Record<string, any>) => {
          allocs.push(vals);
          return vals;
        }) as any);
      const glSpy = jest
        .spyOn(GeneralLedgerService.prototype, 'safePostOperationalEvent')
        .mockResolvedValue({ id: 888 } as any);

      const res = await realEstateService.createRealEstateDistribution(2, {
        eventNumber: `RE-DIST-${category}`,
        eventDate: '2025-03-31',
        distributionCategory: category,
        totalDistributionAmount: '300.00',
        createdBy: 1,
      });

      expect(res.distributionCategory).toBe(category);
      expect(res.journalEntryId).toBe(888);
      expect(allocs).toHaveLength(2);
      // 1/3 * 300 floored to 99.99; penny remainder 0.01 goes to largest commitment (200.01)
      expect(allocs[0].totalDistribution).toBe('99.99');
      expect(allocs[0].returnOfCapital).toBe(firstRoc);
      expect(allocs[0].gain).toBe(firstGain);
      expect(allocs[0].waterfallCalculations.bucket).toBe(expectedBucket);
      expect(allocs[1].totalDistribution).toBe('200.01');
      expect(glSpy).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 're_distribution', fundId: 2, amount: '300.00' }),
        fakeTransaction,
      );
    },
  );

  it('rejects invalid RE distribution category and posts GL hook on construction debt draw', async () => {
    await expect(
      realEstateService.createRealEstateDistribution(2, {
        eventNumber: 'BAD',
        eventDate: '2025-03-31',
        distributionCategory: 'invalid_cat',
        totalDistributionAmount: '100',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const debt = makeRecord({
      id: 50,
      propertyId: 10,
      fundId: 2,
      lender: 'Senior Bank',
      loanType: 'construction',
      status: 'active',
      interestRate: '0.0600',
      committedAmount: '5000000.00',
      currentBalance: '1000000.00',
      amortizationMonths: null,
      ioPeriodMonths: 0,
      annualDebtService: '60000.00',
      drawSchedule: [],
      metadata: {},
    });
    const property = makeRecord({
      id: 10,
      fundId: 2,
      name: 'Midtown Tower',
      capexSpent: '500000.00',
      annualNoi: '2000000.00',
      currentValuation: '20000000.00',
    });

    jest.spyOn(PropertyDebt, 'findByPk').mockResolvedValue(debt as any);
    jest.spyOn(RealEstateProperty, 'findByPk').mockResolvedValue(property as any);
    jest.spyOn(PropertyDebt, 'findAll').mockResolvedValue([debt as any]);
    const glSpy = jest
      .spyOn(GeneralLedgerService.prototype, 'safePostOperationalEvent')
      .mockResolvedValue({ id: 777 } as any);

    const drawn = await realEstateService.drawConstructionDebt(
      50,
      { drawAmount: '250000', drawDate: '2025-03-15', description: 'Phase 2 draw' },
      { userId: 1 },
    );

    expect(debt.currentBalance).toBe('1250000.00');
    expect(property.capexSpent).toBe('750000.00');
    expect(drawn.journalEntryId).toBe(777);
    expect(glSpy).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'property_debt_draw', fundId: 2, amount: '250000.00' }),
      fakeTransaction,
    );
  });
});
