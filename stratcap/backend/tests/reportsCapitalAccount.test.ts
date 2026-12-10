import request from 'supertest';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import {
  User,
  FundFamily,
  Fund,
  InvestorEntity,
  InvestorClass,
  Commitment,
  CapitalActivity,
  FeeCalculation,
  FeeCharge,
} from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';
import DistributionAllocation from '../src/models/DistributionAllocation';
import portfolioService from '../src/services/PortfolioService';

let auth: string;
let familyId: number;
let fundId: number;
let alphaId: number;
let betaId: number;

beforeAll(async () => {
  const admin = await User.create({
    email: 'rep-admin@example.com',
    password: 'password123',
    firstName: 'Report',
    lastName: 'Admin',
    role: 'admin',
  } as any);
  auth = `Bearer ${generateToken(admin)}`;

  const family = await FundFamily.create({
    name: 'Reporting Family',
    code: 'RF',
    managementCompany: 'Apex GP LLC',
  } as any);
  familyId = family.id;

  const fund = await Fund.create({
    fundFamilyId: family.id,
    name: 'Apex Growth Fund I',
    code: 'RF1',
    type: 'master',
    vintage: 2024,
    targetSize: '1000000',
    managementFeeRate: '0.02',
    carriedInterestRate: '0.20',
    preferredReturnRate: '0.08',
    currency: 'USD',
    status: 'investing',
  } as any);
  fundId = fund.id;

  const cls = await InvestorClass.create({
    fundId: fund.id,
    name: 'Class A',
    code: 'CLSA',
    managementFeeRate: '0.02',
    carriedInterestRate: '0.20',
    preferredReturnRate: '0.08',
  } as any);

  const alpha = await InvestorEntity.create({
    name: 'LP Alpha',
    legalName: 'LP Alpha Institutional Partners LP',
    type: 'institution',
    domicile: 'US',
    primaryEmail: 'alpha@example.com',
  } as any);
  alphaId = alpha.id;

  const beta = await InvestorEntity.create({
    name: 'LP Beta',
    legalName: 'LP Beta Endowment Trust',
    type: 'trust',
    domicile: 'US',
    primaryEmail: 'beta@example.com',
  } as any);
  betaId = beta.id;

  const alphaCommit = await Commitment.create({
    fundId: fund.id,
    investorEntityId: alpha.id,
    investorClassId: cls.id,
    commitmentAmount: '600000.00',
    commitmentDate: new Date('2024-01-15'),
    status: 'active',
    capitalCalled: '450000.00',
    capitalReturned: '60000.00',
    unfundedCommitment: '150000.00',
  } as any);

  const betaCommit = await Commitment.create({
    fundId: fund.id,
    investorEntityId: beta.id,
    investorClassId: cls.id,
    commitmentAmount: '400000.00',
    commitmentDate: new Date('2024-01-15'),
    status: 'active',
    capitalCalled: '300000.00',
    capitalReturned: '40000.00',
    unfundedCommitment: '100000.00',
  } as any);

  // Period 1 (H1 2024): Capital Call 1 ($500k total: Alpha $300k, Beta $200k)
  const cc1 = await CapitalActivity.create({
    fundId: fund.id,
    eventType: 'capital_call',
    eventNumber: 'CC-001',
    eventDate: new Date('2024-02-01'),
    dueDate: new Date('2024-02-15'),
    description: 'Initial investment call',
    status: 'completed',
    totalAmount: '500000.00',
    baseAmount: '500000.00',
    feeAmount: '0.00',
    currency: 'USD',
  } as any);

  await CapitalAllocation.create({
    capitalActivityId: cc1.id,
    commitmentId: alphaCommit.id,
    fundId: fund.id,
    investorEntityId: alpha.id,
    investorClassId: cls.id,
    allocationAmount: '300000.00',
    feeAmount: '0.00',
    feeOutsideCommitment: '0.00',
    percentageOfCommitment: '0.500000',
    percentageOfTotal: '0.600000',
    allocationDate: new Date('2024-02-01'),
    dueDate: new Date('2024-02-15'),
    status: 'paid',
    paidAmount: '300000.00',
    paidDate: new Date('2024-02-10'),
  } as any);

  await CapitalAllocation.create({
    capitalActivityId: cc1.id,
    commitmentId: betaCommit.id,
    fundId: fund.id,
    investorEntityId: beta.id,
    investorClassId: cls.id,
    allocationAmount: '200000.00',
    feeAmount: '0.00',
    feeOutsideCommitment: '0.00',
    percentageOfCommitment: '0.500000',
    percentageOfTotal: '0.400000',
    allocationDate: new Date('2024-02-01'),
    dueDate: new Date('2024-02-15'),
    status: 'paid',
    paidAmount: '200000.00',
    paidDate: new Date('2024-02-10'),
  } as any);

  // Portfolio investment: $400k initial cost on 2024-03-01, marked up to $650k on 2024-10-01,
  // partial realization $200k proceeds + $500k remaining value on 2024-11-01.
  const inv = await portfolioService.create({
    fundId: fund.id,
    name: 'Acorn SaaS',
    code: 'ACORN',
    investmentType: 'equity',
    investmentDate: '2024-03-01',
    initialCost: '400000',
  });
  await portfolioService.record(inv.id, 'valuation', { date: '2024-10-01', value: '650000' }, admin.id);
  await portfolioService.record(
    inv.id,
    'realization',
    { date: '2024-11-01', proceeds: '200000', remainingValue: '500000' },
    admin.id,
  );

  // Q1 2024 Management Fee ($5,000 total: Alpha $3,000, Beta $2,000)
  const feeQ1 = await FeeCalculation.create({
    fundId: fund.id,
    periodStartDate: new Date('2024-01-01'),
    periodEndDate: new Date('2024-03-31'),
    calculationDate: new Date('2024-03-31'),
    feeType: 'management',
    basis: 'commitments',
    basisAmount: '1000000.00',
    feeRate: '0.0200',
    grossFeeAmount: '5000.00',
    netFeeAmount: '5000.00',
    status: 'paid',
    description: 'Q1 2024 Management Fee',
  } as any);

  await FeeCharge.create({
    feeCalculationId: feeQ1.id,
    investorEntityId: alpha.id,
    commitmentId: alphaCommit.id,
    chargeDate: new Date('2024-03-31'),
    feeType: 'management',
    chargeAmount: '3000.00',
    paidAmount: '3000.00',
    remainingAmount: '0.00',
    status: 'paid',
    description: 'Q1 2024 Management Fee - LP Alpha',
  } as any);

  await FeeCharge.create({
    feeCalculationId: feeQ1.id,
    investorEntityId: beta.id,
    commitmentId: betaCommit.id,
    chargeDate: new Date('2024-03-31'),
    feeType: 'management',
    chargeAmount: '2000.00',
    paidAmount: '2000.00',
    remainingAmount: '0.00',
    status: 'paid',
    description: 'Q1 2024 Management Fee - LP Beta',
  } as any);

  // Period 2 (H2 2024): Capital Call 2 ($250k total, including $5k fee: Alpha $150k, Beta $100k)
  const cc2 = await CapitalActivity.create({
    fundId: fund.id,
    eventType: 'capital_call',
    eventNumber: 'CC-002',
    eventDate: new Date('2024-08-01'),
    dueDate: new Date('2024-08-20'),
    description: 'Follow-on & fee call',
    status: 'completed',
    totalAmount: '250000.00',
    baseAmount: '245000.00',
    feeAmount: '5000.00',
    currency: 'USD',
  } as any);

  await CapitalAllocation.create({
    capitalActivityId: cc2.id,
    commitmentId: alphaCommit.id,
    fundId: fund.id,
    investorEntityId: alpha.id,
    investorClassId: cls.id,
    allocationAmount: '150000.00',
    feeAmount: '3000.00',
    feeOutsideCommitment: '0.00',
    percentageOfCommitment: '0.250000',
    percentageOfTotal: '0.600000',
    allocationDate: new Date('2024-08-01'),
    dueDate: new Date('2024-08-20'),
    status: 'paid',
    paidAmount: '150000.00',
    paidDate: new Date('2024-08-15'),
  } as any);

  await CapitalAllocation.create({
    capitalActivityId: cc2.id,
    commitmentId: betaCommit.id,
    fundId: fund.id,
    investorEntityId: beta.id,
    investorClassId: cls.id,
    allocationAmount: '100000.00',
    feeAmount: '2000.00',
    feeOutsideCommitment: '0.00',
    percentageOfCommitment: '0.250000',
    percentageOfTotal: '0.400000',
    allocationDate: new Date('2024-08-01'),
    dueDate: new Date('2024-08-20'),
    status: 'paid',
    paidAmount: '100000.00',
    paidDate: new Date('2024-08-15'),
  } as any);

  // Q3 2024 Management Fee ($5,000 total: Alpha $3,000, Beta $2,000)
  const feeQ3 = await FeeCalculation.create({
    fundId: fund.id,
    periodStartDate: new Date('2024-07-01'),
    periodEndDate: new Date('2024-09-30'),
    calculationDate: new Date('2024-09-30'),
    feeType: 'management',
    basis: 'commitments',
    basisAmount: '1000000.00',
    feeRate: '0.0200',
    grossFeeAmount: '5000.00',
    netFeeAmount: '5000.00',
    status: 'paid',
    description: 'Q3 2024 Management Fee',
  } as any);

  await FeeCharge.create({
    feeCalculationId: feeQ3.id,
    investorEntityId: alpha.id,
    commitmentId: alphaCommit.id,
    chargeDate: new Date('2024-09-30'),
    feeType: 'management',
    chargeAmount: '3000.00',
    paidAmount: '3000.00',
    remainingAmount: '0.00',
    status: 'paid',
    description: 'Q3 2024 Management Fee - LP Alpha',
  } as any);

  await FeeCharge.create({
    feeCalculationId: feeQ3.id,
    investorEntityId: beta.id,
    commitmentId: betaCommit.id,
    chargeDate: new Date('2024-09-30'),
    feeType: 'management',
    chargeAmount: '2000.00',
    paidAmount: '2000.00',
    remainingAmount: '0.00',
    status: 'paid',
    description: 'Q3 2024 Management Fee - LP Beta',
  } as any);

  // Period 2 Distribution ($150k total: ROC $100k, Gain $50k)
  const dist1 = await CapitalActivity.create({
    fundId: fund.id,
    eventType: 'distribution',
    eventNumber: 'DIST-001',
    eventDate: new Date('2024-12-01'),
    description: 'Partial exit proceeds distribution',
    status: 'completed',
    totalAmount: '150000.00',
    currency: 'USD',
  } as any);

  await DistributionAllocation.create({
    capitalActivityId: dist1.id,
    commitmentId: alphaCommit.id,
    fundId: fund.id,
    investorEntityId: alpha.id,
    investorClassId: cls.id,
    totalDistribution: '90000.00',
    returnOfCapital: '60000.00',
    gain: '30000.00',
    carriedInterest: '0.00',
    managementFees: '0.00',
    otherFees: '0.00',
    expenses: '0.00',
    netDistribution: '90000.00',
    percentageOfTotal: '0.600000',
    distributionDate: new Date('2024-12-01'),
    paymentDate: new Date('2024-12-10'),
    status: 'paid',
  } as any);

  await DistributionAllocation.create({
    capitalActivityId: dist1.id,
    commitmentId: betaCommit.id,
    fundId: fund.id,
    investorEntityId: beta.id,
    investorClassId: cls.id,
    totalDistribution: '60000.00',
    returnOfCapital: '40000.00',
    gain: '20000.00',
    carriedInterest: '0.00',
    managementFees: '0.00',
    otherFees: '0.00',
    expenses: '0.00',
    netDistribution: '60000.00',
    percentageOfTotal: '0.400000',
    distributionDate: new Date('2024-12-01'),
    paymentDate: new Date('2024-12-10'),
    status: 'paid',
  } as any);
});

const get = (url: string) => request(app).get(url).set('Authorization', auth);

describe('Capital Account Statements (JSON, PDF, CSV)', () => {
  it('computes exact H2 2024 Capital Account Statement for LP Alpha (60% ownership)', async () => {
    const res = await get(
      `/api/reports/capital-account/${fundId}/${alphaId}?startDate=2024-07-01&endDate=2024-12-31`,
    ).expect(200);

    const stmt = res.body.data;
    expect(stmt.ownership).toMatchObject({
      commitmentAmount: '600000.00',
      totalFundCommitments: '1000000.00',
      ownershipPercentage: '60.0000',
      ownershipShare: '0.600000',
      valuationShare: '0.600000',
    });

    // Opening balances as of 2024-06-30
    expect(stmt.openingBalances).toMatchObject({
      asOfDate: '2024-06-30',
      paidInCapital: '300000.00',
      distributions: '0.00',
      managementFees: '3000.00',
      capitalAccountBalance: '300000.00',
    });

    // Period activity (2024-07-01 .. 2024-12-31)
    expect(stmt.periodActivity).toMatchObject({
      contributionsTotal: '150000.00',
      contributionsBase: '147000.00',
      contributionsFee: '3000.00',
      managementFeesCharged: '3000.00',
      managementFeesPaid: '3000.00',
      distributionsGross: '90000.00',
      distributionsReturnOfCapital: '60000.00',
      distributionsCapitalGains: '30000.00',
      distributionsCarriedInterest: '0.00',
      distributionsNet: '90000.00',
      netValuationChange: '180000.00',
    });
    expect(stmt.periodActivity.contributions).toHaveLength(1);
    expect(stmt.periodActivity.fees).toHaveLength(1);
    expect(stmt.periodActivity.distributions).toHaveLength(1);

    // Ending position & NAV as of 2024-12-31
    expect(stmt.endingPosition).toMatchObject({
      asOfDate: '2024-12-31',
      commitmentAmount: '600000.00',
      cumulativePaidIn: '450000.00',
      unfundedCommitment: '150000.00',
      cumulativeDistributions: '90000.00',
      cumulativeFees: '6000.00',
      unrealizedPortfolioShare: '300000.00',
      uninvestedCashShare: '240000.00',
      endingCapitalAccount: '540000.00',
      fundUnrealizedPortfolio: '500000.00',
      fundUninvestedCash: '400000.00',
      fundNav: '900000.00',
    });

    // Investor-level multiples
    expect(stmt.metrics.dpi).toBeCloseTo(0.2, 4);
    expect(stmt.metrics.rvpi).toBeCloseTo(1.2, 4);
    expect(stmt.metrics.tvpi).toBeCloseTo(1.4, 4);
    expect(stmt.metrics.calledPercentage).toBeCloseTo(75, 2);
  });

  it('computes all-investor fund Capital Accounts summing to exact fund totals', async () => {
    const res = await get(`/api/reports/capital-account/${fundId}?endDate=2024-12-31`).expect(200);
    const data = res.body.data;
    expect(data.statements).toHaveLength(2);
    expect(data.totals).toMatchObject({
      investorCount: 2,
      totalCommitments: '1000000.00',
      cumulativePaidIn: '750000.00',
      cumulativeDistributions: '150000.00',
      unfundedCommitment: '250000.00',
      unrealizedPortfolio: '500000.00',
      uninvestedCash: '400000.00',
      endingNav: '900000.00',
      dpi: 0.2,
      rvpi: 1.2,
      tvpi: 1.4,
    });

    const betaStmt = data.statements.find((s: any) => s.investor.id === betaId);
    expect(betaStmt.ownership.ownershipPercentage).toBe('40.0000');
    expect(betaStmt.endingPosition.endingCapitalAccount).toBe('360000.00');
  });

  it('generates a valid PDF Capital Account Statement starting with %PDF', async () => {
    const res = await get(`/api/reports/capital-account/${fundId}/${alphaId}/pdf?endDate=2024-12-31`)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);

    expect(res.headers['content-type']).toMatch(/application\/pdf/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename=/);
    const buf = res.body as Buffer;
    expect(buf.slice(0, 5).toString('ascii')).toBe('%PDF-');
    expect(buf.length).toBeGreaterThan(1000);
  });

  it('generates a valid CSV Capital Account Statement with headers and figures', async () => {
    const res = await get(`/api/reports/capital-account/${fundId}/${alphaId}/csv?endDate=2024-12-31`).expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename=/);
    const lines = res.text.trim().split(/\r?\n/);
    expect(lines[0]).toBe('Section,Field,Date,Reference,Amount,Details');
    expect(res.text).toContain('LP Alpha Institutional Partners LP');
    expect(res.text).toContain('540000.00');
    expect(res.text).toContain('CC-001');
    expect(res.text).toContain('DIST-001');
  });
});

describe('Fund, Capital Activity, Commitment, Fee Reports & Streaming CSV Exports', () => {
  it('returns live Fund Performance report with exact NAV, multiples, and investor schedule', async () => {
    const res = await get(`/api/reports/fund/${fundId}/performance?endDate=2024-12-31`).expect(200);
    const data = res.body.data;
    expect(data.fundMetrics).toMatchObject({
      totalCommitments: '1000000.00',
      totalCalled: '750000.00',
      paidIn: '750000.00',
      unfunded: '250000.00',
      distributed: '150000.00',
      portfolioCost: '400000.00',
      portfolioUnrealized: '500000.00',
      portfolioRealized: '200000.00',
      uninvestedCash: '400000.00',
      estimatedNav: '900000.00',
      dpi: 0.2,
      rvpi: 1.2,
      tvpi: 1.4,
    });
    expect(data.investorSchedule).toHaveLength(2);
  });

  it('returns real Capital Activity report with paid and outstanding totals', async () => {
    const res = await get(`/api/reports/capital-activities?fundId=${fundId}`).expect(200);
    const data = res.body.data;
    expect(data.summary.activityCount).toBe(3);
    expect(data.summary.totalAmount).toBe('900000.00');
    expect(data.summary.paidAmount).toBe('900000.00');
    expect(data.summary.outstandingAmount).toBe('0.00');
    expect(data.activities).toHaveLength(3);
  });

  it('returns real Commitment report with paid-in, unfunded, and distributed schedules', async () => {
    const res = await get(`/api/reports/commitments?fundId=${fundId}&asOfDate=2024-12-31`).expect(200);
    const data = res.body.data;
    expect(data.summary).toMatchObject({
      commitmentCount: 2,
      totalCommitments: '1000000.00',
      totalCalled: '750000.00',
      totalPaidIn: '750000.00',
      totalDistributed: '150000.00',
      totalUnfunded: '250000.00',
    });
    expect(data.commitments).toHaveLength(2);
  });

  it('returns real Fee Summary report with calculations and investor charges', async () => {
    const res = await get(`/api/reports/fund/${fundId}/fees`).expect(200);
    const data = res.body.data;
    expect(data.summary).toMatchObject({
      calculationCount: 2,
      chargeCount: 4,
      totalGrossFees: '10000.00',
      totalNetFees: '10000.00',
      totalPaidFees: '10000.00',
      totalOutstandingFees: '0.00',
    });
    expect(data.calculations).toHaveLength(2);
    expect(data.investorCharges).toHaveLength(4);
  });

  it('streams CSV downloads for all five report types without broken file paths', async () => {
    const types = [
      `fund-performance?fundId=${fundId}&endDate=2024-12-31`,
      `capital-activities?fundId=${fundId}`,
      `commitments?fundId=${fundId}&endDate=2024-12-31`,
      `fees?fundId=${fundId}`,
      `capital-accounts?fundId=${fundId}&endDate=2024-12-31`,
    ];

    for (const pathAndQuery of types) {
      const res = await get(`/api/reports/export/${pathAndQuery}`).expect(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      expect(res.headers['content-disposition']).toMatch(/attachment; filename=/);
      const lines = res.text.trim().split(/\r?\n/);
      expect(lines.length).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('Fund Family aggregated totals', () => {
  it('returns real aggregated committed, called, distributed, and valueHeld on GET /api/fund-families/:id and /summary', async () => {
    const detail = await get(`/api/fund-families/${familyId}`).expect(200);
    expect(detail.body.data).toMatchObject({
      totalCommitted: '1000000.00',
      totalCalled: '750000.00',
      totalDistributed: '150000.00',
      totalValueHeld: '900000.00',
    });
    expect(detail.body.data.funds).toHaveLength(1);
    expect(detail.body.data.funds[0]).toMatchObject({
      committedCapital: '1000000.00',
      calledCapital: '750000.00',
      distributedCapital: '150000.00',
      valueHeld: '900000.00',
    });

    const summary = await get(`/api/fund-families/${familyId}/summary`).expect(200);
    expect(summary.body.data).toMatchObject({
      totalCommitted: '1000000.00',
      totalCalled: '750000.00',
      totalDistributed: '150000.00',
      totalValueHeld: '900000.00',
    });
    expect(summary.body.data.statistics).toMatchObject({
      totalFunds: 1,
      totalCommitted: '1000000.00',
      totalCalled: '750000.00',
      totalDistributed: '150000.00',
      totalValueHeld: '900000.00',
    });
  });
});
