jest.unmock('nodemailer');

import {
  applyFxConversion,
  FXService,
  translateAccountsWithRates,
} from '../src/services/FXService';
import {
  computeInterestAccrual,
  evaluateCovenants,
  generateAmortizationSchedule,
} from '../src/services/PrivateCreditService';
import {
  computeAssetMetrics,
  projectInflationAdjustedCashFlows,
} from '../src/services/InfrastructureService';
import FXRate from '../src/models/FXRate';
import NotificationQueue from '../src/models/NotificationQueue';
import CapitalActivity from '../src/models/CapitalActivity';
import Fund from '../src/models/Fund';
import Commitment from '../src/models/Commitment';
import NotificationService from '../src/services/NotificationService';
import investorStatementService from '../src/services/InvestorStatementService';
import { resetStorageForTests } from '../src/services/storage';

describe('P5 Institutional Features Unit Suite', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('FX Conversion, Inverse Lookup & GL Trial Balance Translation', () => {
    it('computes identity and converted amounts with Decimal precision', () => {
      expect(applyFxConversion('1000000', '1.085')).toBe('1085000.00');
      expect(applyFxConversion('2500.555', '1.25')).toBe('3125.69');
      expect(() => applyFxConversion('100', '0')).toThrow();
    });

    it('resolves direct, identity, and automatic inverse FX pairs', async () => {
      const fxService = new FXService();
      const identity = await fxService.getRate('USD', 'USD');
      expect(identity.rate).toBe('1.00000000');
      expect(identity.rateType).toBe('identity');

      const findSpy = jest
        .spyOn(FXRate, 'findOne')
        .mockResolvedValueOnce(null as any) // direct lookup EUR/GBP spot miss
        .mockResolvedValueOnce({
          baseCurrency: 'GBP',
          quoteCurrency: 'EUR',
          rate: '1.17000000',
          rateType: 'spot',
          effectiveDate: '2025-12-31',
          source: 'manual',
        } as any);

      const inv = await fxService.getRate('EUR', 'GBP', { rateType: 'spot', asOfDate: '2025-12-31' });
      expect(findSpy).toHaveBeenCalledTimes(2);
      expect(inv.inverted).toBe(true);
      expect(Number(inv.rate)).toBeCloseTo(1 / 1.17, 6);
    });

    it('translates trial balance using closing and average rates and balances with CTA (3200)', () => {
      const accounts = [
        {
          accountId: 1,
          accountNumber: '1000',
          accountName: 'Cash',
          accountType: 'asset',
          category: 'current_assets',
          normalBalance: 'debit' as const,
          debitBalance: '1000.00',
          creditBalance: '0.00',
          netBalance: '1000.00',
        },
        {
          accountId: 2,
          accountNumber: '4100',
          accountName: 'Interest Income',
          accountType: 'revenue',
          category: 'operating_revenue',
          normalBalance: 'credit' as const,
          debitBalance: '0.00',
          creditBalance: '1000.00',
          netBalance: '-1000.00',
        },
      ];

      // Assets @ closing 1.20 = Dr 1200.00; Revenue @ average 1.10 = Cr 1100.00 -> CTA Cr 100.00
      const translated = translateAccountsWithRates(accounts, '1.20', '1.10');
      expect(translated.isBalanced).toBe(true);
      expect(translated.totalDebits).toBe('1200.00');
      expect(translated.totalCredits).toBe('1200.00');
      expect(translated.ctaAmount).toBe('100.00');

      const ctaRow = translated.accounts.find((a) => a.accountNumber === '3200');
      expect(ctaRow).toBeDefined();
      expect(ctaRow?.translatedCreditBalance).toBe('100.00');
    });
  });

  describe('Private Credit Math, Amortization & Covenants', () => {
    it('enforces floating rate floor and splits cash + PIK accruals under ACT/360', () => {
      const accrual = computeInterestAccrual({
        fundedPrincipal: '10000000',
        pikAccrued: '200000',
        rateType: 'floating',
        baseRate: '0.0200', // below 3% floor
        floorRate: '0.0300',
        spread: '0.0500',
        pikRate: '0.0150',
        dayCountConvention: 'ACT/360',
        startDate: '2025-01-01',
        endDate: '2025-04-01', // 90 days
      });

      expect(accrual.days).toBe(90);
      expect(accrual.effectiveBaseRate).toBe('0.0300');
      expect(accrual.allInCashRate).toBe('0.0800');
      // 10,200,000 * 0.08 * (90/360) = 204,000.00
      expect(accrual.cashInterest).toBe('204000.00');
      // 10,200,000 * 0.015 * (90/360) = 38,250.00
      expect(accrual.pikInterest).toBe('38250.00');
      expect(accrual.totalInterest).toBe('242250.00');
    });

    it('generates amortization schedule honoring interest-only periods and retiring balance to zero', () => {
      const schedule = generateAmortizationSchedule({
        principal: '4000000',
        annualRate: '0.0800',
        termMonths: 24,
        ioMonths: 6,
        paymentFrequency: 'quarterly',
        startDate: '2025-01-01',
      });

      expect(schedule).toHaveLength(8);
      expect(schedule[0].isInterestOnly).toBe(true);
      expect(schedule[0].scheduledPrincipal).toBe('0.00');
      expect(schedule[1].isInterestOnly).toBe(true);
      expect(schedule[2].isInterestOnly).toBe(false);
      expect(schedule[schedule.length - 1].endingBalance).toBe('0.00');
    });

    it('flags DSCR, leverage and LTV covenant breaches cleanly', () => {
      const clean = evaluateCovenants(
        { minDscr: 1.25, actualDscr: 1.6, maxLeverage: 5.5, actualLeverage: 4.1, maxLtv: 0.65 },
        '0.52'
      );
      expect(clean.compliant).toBe(true);
      expect(clean.breaches).toHaveLength(0);

      const breach = evaluateCovenants(
        { minDscr: 1.5, actualDscr: 1.15, maxLeverage: 4.0, actualLeverage: 4.8, maxLtv: 0.6 },
        '0.68'
      );
      expect(breach.compliant).toBe(false);
      expect(breach.breaches.map((b) => b.covenant)).toEqual(['minDscr', 'maxLeverage', 'maxLtv']);
    });
  });

  describe('Infrastructure Cash Flows & Inflation-Linked DCF', () => {
    it('computes EBITDA, FCF, DSCR, cash yield and MOIC', () => {
      const metrics = computeAssetMetrics({
        acquisitionCost: '50000000',
        currentValuation: '62500000',
        ownershipPercentage: '0.80',
        annualRevenue: '14000000',
        annualOpex: '4000000',
        annualCapex: '1000000',
        annualDebtService: '4000000',
      });

      expect(metrics.ebitda).toBe('10000000.00');
      expect(metrics.freeCashFlow).toBe('5000000.00');
      expect(metrics.dscr).toBe('2.50');
      expect(metrics.cashYieldOnCost).toBe('0.1000');
      expect(metrics.moic).toBe('1.2500');
      expect(metrics.attributableValuation).toBe('50000000.00');
      expect(metrics.attributableFreeCashFlow).toBe('4000000.00');
    });

    it('projects escalating revenue when inflationLinked=true and produces finite DCF NPV', () => {
      const linked = projectInflationAdjustedCashFlows(
        {
          annualRevenue: '10000000',
          annualOpex: '3000000',
          annualCapex: '500000',
          annualDebtService: '1500000',
          ownershipPercentage: '0.5',
          inflationLinked: true,
        },
        { horizonYears: 5, inflationRate: '0.03', discountRate: '0.08', terminalGrowthRate: '0.02' }
      );
      const unlinked = projectInflationAdjustedCashFlows(
        {
          annualRevenue: '10000000',
          annualOpex: '3000000',
          annualCapex: '500000',
          annualDebtService: '1500000',
          ownershipPercentage: '0.5',
          inflationLinked: false,
        },
        { horizonYears: 5, inflationRate: '0.03', discountRate: '0.08', terminalGrowthRate: '0.02' }
      );

      expect(linked.schedule).toHaveLength(5);
      expect(Number(linked.schedule[4].revenue)).toBeGreaterThan(Number(linked.schedule[0].revenue));
      expect(Number(unlinked.schedule[4].revenue)).toBe(10000000);
      expect(Number(linked.enterpriseNpv)).toBeGreaterThan(Number(unlinked.enterpriseNpv));
      expect(Number(linked.attributableNpv)).toBeCloseTo(Number(linked.enterpriseNpv) * 0.5, 1);
    });
  });

  describe('Automated PDF Rendering & Nodemailer Queue Dispatch', () => {
    it('renders a valid PDF notice via pdfkit and dispatches via nodemailer jsonTransport', async () => {
      const svc = new NotificationService();
      const pdf = await svc.renderCapitalCallNoticePdf({
        fundName: 'StratCap PE Fund I',
        fundCode: 'SC-PE1',
        currency: 'USD',
        eventType: 'capital_call',
        eventNumber: 'CC-2026-01',
        eventDate: '2026-01-15',
        dueDate: '2026-01-30',
        description: 'Deal funding',
        totalAmount: '5000000.00',
        investorName: 'Apex Pension Fund',
        allocationAmount: '2500000.00',
        unfundedCommitment: '22500000.00',
      });

      expect(Buffer.isBuffer(pdf)).toBe(true);
      expect(pdf.subarray(0, 5).toString('utf8')).toBe('%PDF-');

      const updateMock = jest.fn().mockResolvedValue(undefined);
      const createQueueSpy = jest.spyOn(NotificationQueue, 'createEmailNotification').mockResolvedValue({
        id: 77,
        status: 'pending',
        metadata: {},
        update: updateMock,
      } as any);

      const res = await svc.dispatchEmailWithQueue({
        recipientId: 12,
        recipientType: 'investor',
        toEmail: 'lp@apex.example.com',
        subject: 'SC-PE1 Notice',
        textBody: 'Attached.',
        attachments: [{ filename: 'notice.pdf', content: pdf, contentType: 'application/pdf' }],
        createdBy: 1,
        entityType: 'capital_activity',
        entityId: 9,
      });

      expect(createQueueSpy).toHaveBeenCalledTimes(1);
      expect(res.status).toBe('sent');
      expect(res.transportMode).toBe('json');
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'sent',
          metadata: expect.objectContaining({
            transportMode: 'json',
            attachmentFilenames: ['notice.pdf'],
          }),
        })
      );
    });

    it('dispatches capital activity PDFs & K-1 packages while skipping investors without emails', async () => {
      const svc = new NotificationService();
      const allocUpdate = jest.fn().mockResolvedValue(undefined);
      jest.spyOn(CapitalActivity, 'findByPk').mockResolvedValue({
        id: 5,
        fundId: 1,
        eventType: 'capital_call',
        eventNumber: 'CC-005',
        eventDate: new Date('2026-02-01'),
        dueDate: new Date('2026-02-15'),
        description: 'Capital call',
        totalAmount: '1000000.00',
        fund: { id: 1, name: 'Test Fund', code: 'TF1', currency: 'USD' },
        capitalAllocations: [
          {
            id: 101,
            investorEntityId: 11,
            allocationAmount: '600000.00',
            notificationsSent: {},
            investorEntity: { id: 11, name: 'LP One', legalName: 'LP One', primaryEmail: 'one@lp.example.com' },
            commitment: { unfundedCommitment: '1400000.00' },
            update: allocUpdate,
          },
          {
            id: 102,
            investorEntityId: 12,
            allocationAmount: '400000.00',
            notificationsSent: {},
            investorEntity: { id: 12, name: 'LP Two', primaryEmail: null },
            update: jest.fn(),
          },
        ],
      } as any);

      // P6: dispatch stores each PDF and queues an outbox row; the worker sends it later.
      const stored: string[] = [];
      resetStorageForTests({
        name: 'local',
        put: jest.fn(async (key: string, body: Buffer) => {
          stored.push(key);
          return { driver: 'local', key, size: body.length, contentType: 'application/pdf' };
        }),
        delete: jest.fn(),
      } as any);
      jest.spyOn(NotificationQueue, 'findOne').mockResolvedValue(null);
      jest.spyOn(NotificationQueue, 'create').mockImplementation((async (values: any) => ({
        id: 88,
        ...values,
        retryCount: 0,
      })) as any);

      const actRes = await svc.dispatchCapitalActivityNotices(5, 1);
      expect(actRes.dispatched).toBe(1);
      expect(actRes.queued).toBe(1);
      expect(stored).toHaveLength(1);
      expect(actRes.skipped).toBe(1);
      expect(allocUpdate).toHaveBeenCalledTimes(1);

      jest.spyOn(Fund, 'findByPk').mockResolvedValue({ id: 1, name: 'Test Fund', code: 'TF1', currency: 'USD' } as any);
      jest.spyOn(Commitment, 'findAll').mockResolvedValue([
        { investorEntityId: 11, investorEntity: { id: 11, name: 'LP One', primaryEmail: 'one@lp.example.com' } },
      ] as any);
      jest.spyOn(investorStatementService, 'generateScheduleK1Package').mockResolvedValue({ taxYear: 2025 } as any);
      jest.spyOn(investorStatementService, 'renderScheduleK1Pdf').mockResolvedValue(Buffer.from('%PDF-1.4\n'));

      const k1Res = await svc.dispatchFundK1Packages(1, 2025, 1);
      expect(k1Res.dispatched).toBe(1);
      expect(k1Res.failed).toBe(0);
      resetStorageForTests();
    });
  });
});
