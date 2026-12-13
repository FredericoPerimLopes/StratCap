import { Op } from 'sequelize';
import { 
  Fund,
  Commitment,
  Transaction,
  InvestorEntity,
  CapitalActivity,
  FeeCalculation,
  InvestorClass,
  FundFamily,
  FeeOffset,
  FeeWaiver,
  Investment,
  RealEstateProperty,
  PropertyDebt
} from '../models';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import { Decimal } from 'decimal.js';
import PDFDocument from 'pdfkit';
import { AppError } from '../middleware/errorHandler';
import PerformanceAnalyticsService from './PerformanceAnalyticsService';
import { toDecimalRate } from './PreferredReturnService';

interface InvestorStatement {
  investor: {
    id: string;
    name: string;
    legalName: string;
    type: string;
    taxId: string;
    address: any;
  };
  fund: {
    id: string;
    name: string;
    code: string;
    vintage: number;
    fundFamily: string;
  };
  statementPeriod: {
    startDate: Date;
    endDate: Date;
    quarterEnding: Date;
  };
  capitalAccount: CapitalAccountSummary;
  activitySummary: ActivitySummary;
  performanceMetrics: PerformanceMetrics;
  cashFlowSummary: CashFlowSummary;
  feesSummary: FeesSummary;
  taxInformation: TaxInformation;
  investmentDetails: InvestmentDetails;
  disclosures: string[];
  attachments: StatementAttachment[];
}

interface CapitalAccountSummary {
  beginningBalance: number;
  capitalCalls: number;
  distributions: number;
  managementFees: number;
  otherCharges: number;
  endingBalance: number;
  unfundedCommitment: number;
  ownershipPercentage: number;
}

interface ActivitySummary {
  transactions: Array<{
    date: Date;
    type: string;
    description: string;
    amount: number;
    balance: number;
  }>;
  capitalCalls: Array<{
    date: Date;
    notice: string;
    requestedAmount: number;
    actualAmount: number;
    purpose: string;
  }>;
  distributions: Array<{
    date: Date;
    type: 'return_of_capital' | 'capital_gains' | 'income';
    grossAmount: number;
    taxes: number;
    netAmount: number;
    source: string;
  }>;
}

interface PerformanceMetrics {
  irr: number;
  moic: number;
  tvpi: number;
  dpi: number;
  rvpi: number;
  calledPercentage: number;
  distributedPercentage: number;
  sinceInception: {
    irr: number;
    moic: number;
    netCashFlow: number;
  };
  yearToDate: {
    capitalCalled: number;
    distributed: number;
    netCashFlow: number;
  };
}

interface CashFlowSummary {
  quarterlyActivity: Array<{
    quarter: string;
    capitalCalls: number;
    distributions: number;
    netCashFlow: number;
  }>;
  cumulativeHistory: Array<{
    date: Date;
    cumulativeCalled: number;
    cumulativeDistributed: number;
    netInvested: number;
  }>;
}

interface FeesSummary {
  managementFees: Array<{
    period: string;
    rate: number;
    basis: number;
    amount: number;
    paid: boolean;
  }>;
  carriedInterest: {
    accrued: number;
    paid: number;
    outstanding: number;
    rate: number;
  };
  otherFees: Array<{
    type: string;
    description: string;
    amount: number;
    date: Date;
  }>;
  totalFeesToDate: number;
}

interface TaxInformation {
  taxYear: number;
  k1Preview: {
    ordinaryIncome: number;
    capitalGains: {
      shortTerm: number;
      longTerm: number;
    };
    section1256Contracts: number;
    otherItems: Array<{
      description: string;
      amount: number;
      code: string;
    }>;
  };
  estimatedTaxes: {
    federal: number;
    state: number;
    total: number;
  };
  costBasis: number;
  unrealizedGains: number;
}

interface InvestmentDetails {
  commitmentDate: Date;
  originalCommitment: number;
  totalCalled: number;
  totalDistributed: number;
  currentNAV: number;
  investorClass: string;
  preferredReturnRate: number;
  carriedInterestRate: number;
  keyTerms: Array<{
    term: string;
    value: string;
  }>;
}

interface StatementAttachment {
  type: 'capital_call_notice' | 'distribution_notice' | 'tax_document' | 'audit_report';
  filename: string;
  description: string;
  date: Date;
  url?: string;
}

interface CapitalAccountStatement {
  investor: any;
  fund: any;
  asOfDate: Date;
  openingBalance: number;
  activity: Array<{
    date: Date;
    description: string;
    debit: number;
    credit: number;
    balance: number;
  }>;
  closingBalance: number;
  reconciliation: {
    beginningCapital: number;
    additionalContributions: number;
    allocatedIncome: number;
    allocatedExpenses: number;
    distributions: number;
    endingCapital: number;
  };
}

// ---------------------------------------------------------------------------------------------
// ILPA v2.0 quarterly report and Schedule K-1 (Form 1065) package
// ---------------------------------------------------------------------------------------------

export interface IlpaReportOptions {
  investorId?: number | string;
  startDate?: Date;
  endDate?: Date;
}

export interface IlpaQuarterlyReport {
  standard: 'ILPA_2.0';
  generatedAt: string;
  scope: 'fund' | 'investor';
  fundSummary: {
    id: number;
    name: string;
    code: string;
    vintage: number;
    assetClass: string;
    liquidityStructure: string;
    currency: string;
    totalCommitments: number;
    targetSize: number;
  };
  investor: { id: number; name: string; legalName: string; type: string } | null;
  period: { startDate: string; endDate: string; quarter: string };
  capitalAccountRollforward: {
    beginningBalance: number;
    contributions: number;
    distributions: number;
    managementFees: number;
    otherExpenses: number;
    realizedGainLoss: number;
    unrealizedAppreciation: number;
    endingBalance: number;
    unfundedCommitment: number;
  };
  feesAndExpensesBreakdown: {
    managementFeesGross: number;
    managementFeeOffsets: number;
    managementFeeWaivers: number;
    managementFeesNet: number;
    managementFeesCharged: number;
    carriedInterestAccrued: number;
    partnershipExpenses: number;
    otherFees: number;
    totalFeesAndExpenses: number;
  };
  performanceMetrics: {
    asOfDate: string;
    grossIrr: number | null;
    netIrr: number | null;
    tvpi: number;
    dpi: number;
    rvpi: number;
    moic: number;
    nav: number;
  };
  investorPositions: Array<{
    investorId: number;
    investorName: string;
    commitmentId: number;
    commitmentStatus: string;
    commitment: number;
    called: number;
    distributed: number;
    unfunded: number;
    ownershipPercentage: number;
  }>;
  cashFlows: Array<{
    date: string;
    type: 'contribution' | 'distribution';
    amount: number;
    signedAmount: number;
    investorId: number | null;
    commitmentId: number;
    inPeriod: boolean;
    source: 'ledger' | 'allocation';
  }>;
  notes: string[];
}

export interface ScheduleK1Package {
  form: '1065_Schedule_K1';
  taxYear: number;
  generatedAt: string;
  partnershipInfo: {
    fundId: number;
    name: string;
    code: string;
    taxStructure: string | null;
    assetClass: string;
    currency: string;
    einMasked: string;
  };
  partnerInfo: {
    investorId: number;
    name: string;
    legalName: string;
    type: string;
    domicile: string;
    taxResidence: string | null;
    taxIdMasked: string;
    isDomestic: boolean;
    ownershipShare: number;
    commitment: number;
  };
  boxes: {
    box1OrdinaryBusinessIncome: number;
    box2NetRentalRealEstateIncome: number;
    box5InterestIncome: number;
    box6aOrdinaryDividends: number;
    box8NetShortTermCapitalGain: number;
    box9aNetLongTermCapitalGain: number;
    box19Distributions: number;
    box20OtherInfo: { ubtiAmount: number; section199ADividends: number };
  };
  capitalAccountAnalysis: {
    method: 'Tax Basis';
    beginningCapital: number;
    capitalContributed: number;
    currentYearNetIncome: number;
    withdrawalsAndDistributions: number;
    endingCapital: number;
  };
  sources: string[];
  notes: string[];
}

/** One normalized LP cash-flow / charge row (ledger row, or synthesized from a paid allocation). */
interface ScopedFlow {
  type: string;
  amount: Decimal;
  date: Date;
  commitmentId: number;
  tag: string;
  source: 'ledger' | 'allocation';
}

interface TaxIncomeComponents {
  ordinaryIncome: Decimal;
  feeDeductions: Decimal;
  rental: Decimal;
  interest: Decimal;
  dividends: Decimal;
  shortTermGain: Decimal;
  longTermGain: Decimal;
  ubti: Decimal;
  section199A: Decimal;
  sources: Set<string>;
}

const ZERO = new Decimal(0);
const DAY_MS = 24 * 60 * 60 * 1000;

const toDec = (value: unknown): Decimal => {
  if (value === null || value === undefined || value === '') return ZERO;
  try {
    const d = new Decimal(value as Decimal.Value);
    return d.isFinite() ? d : ZERO;
  } catch {
    return ZERO;
  }
};

const money = (d: Decimal): number => d.toDecimalPlaces(2).toNumber();
const ratio = (d: Decimal | number): number => new Decimal(d || 0).toDecimalPlaces(6).toNumber();
const isoDate = (d: Date): string => new Date(d).toISOString().slice(0, 10);
const asDate = (d: Date | string): Date => (d instanceof Date ? d : new Date(d));
const inRange = (d: Date, from: Date | null, to: Date): boolean =>
  (from === null || d.getTime() >= from.getTime()) && d.getTime() <= to.getTime();

/** First numeric value present under any of `keys` (camelCase or snake_case) of a JSON blob. */
const pickTaxValue = (blob: Record<string, any> | null | undefined, keys: string[]): Decimal | null => {
  if (!blob || typeof blob !== 'object') return null;
  for (const key of keys) {
    if (blob[key] !== undefined && blob[key] !== null && blob[key] !== '') return toDec(blob[key]);
  }
  return null;
};

const TAX_KEYS = {
  ordinaryIncome: ['ordinaryIncome', 'ordinary_income', 'ordinaryBusinessIncome'],
  interest: ['interestIncome', 'interest_income', 'interest'],
  dividends: ['ordinaryDividends', 'ordinary_dividends', 'dividendIncome', 'dividends'],
  rental: ['netRentalRealEstateIncome', 'rentalIncome', 'rental_income', 'operatingIncome', 'operating_income'],
  shortTermGain: ['shortTermCapitalGain', 'short_term_capital_gain', 'netShortTermCapitalGain'],
  longTermGain: ['longTermCapitalGain', 'long_term_capital_gain', 'netLongTermCapitalGain'],
  ubti: ['ubti', 'ubtiAmount', 'ubti_amount'],
  section199A: ['section199ADividends', 'section199A', 'section_199a_dividends'],
};

const maskIdentifier = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return 'Not on file';
  const raw = String(value);
  if (raw.startsWith('enc:')) return 'On file (encrypted)';
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 4) return 'On file';
  return `***-**-${digits.slice(-4)}`;
};

const csvCell = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = String(value);
  // Neutralize spreadsheet formula injection in free-text cells (names, descriptions).
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const csvRow = (cells: unknown[]): string => cells.map(csvCell).join(',');

interface K1Context {
  share: Decimal;
  isRealEstate: boolean;
  flows: ScopedFlow[];
  distributionAllocations: DistributionAllocation[];
  managementCalcs: FeeCalculation[];
  exits: Investment[];
  properties: RealEstateProperty[];
  debts: PropertyDebt[];
  hasLedgerCharges: boolean;
}

export class InvestorStatementService {

  /**
   * Generate comprehensive investor statement for a specific period
   */
  async generateInvestorStatement(
    investorId: string,
    fundId: string,
    startDate: Date,
    endDate: Date,
    includeAttachments: boolean = true
  ): Promise<InvestorStatement> {
    // Get investor and fund information
    const investor = await InvestorEntity.findByPk(investorId);
    const fund = await Fund.findByPk(fundId, {
      include: [{ model: FundFamily, as: 'fundFamily' }]
    });

    if (!investor || !fund) {
      throw new AppError('Investor or Fund not found', 404);
    }

    // Get commitment information
    const commitment = await Commitment.findOne({
      where: { investorEntityId: investorId, fundId, status: 'active' },
      include: [{ model: InvestorClass, as: 'investorClass' }]
    });

    if (!commitment) {
      throw new AppError('No active commitment found for investor in this fund', 404);
    }

    // Get transactions for the period
    const transactions = await Transaction.findAll({
      where: {
        commitmentId: commitment.id,
        transactionDate: { [Op.between]: [startDate, endDate] }
      },
      order: [['transactionDate', 'asc']]
    });

    // Get all historical transactions for cumulative calculations
    const allTransactions = await Transaction.findAll({
      where: {
        commitmentId: commitment.id,
        transactionDate: { [Op.lte]: endDate }
      },
      order: [['transactionDate', 'asc']]
    });

    // Build statement components
    const capitalAccount = await this.buildCapitalAccountSummary(
      commitment,
      allTransactions,
      startDate,
      endDate
    );

    const activitySummary = await this.buildActivitySummary(
      commitment,
      transactions,
      startDate,
      endDate
    );

    const performanceMetrics = await this.buildPerformanceMetrics(
      investorId,
      fundId,
      endDate
    );

    const cashFlowSummary = await this.buildCashFlowSummary(
      commitment,
      allTransactions,
      endDate
    );

    const feesSummary = await this.buildFeesSummary(
      commitment,
      startDate,
      endDate
    );

    const taxInformation = await this.buildTaxInformation(
      commitment,
      endDate.getFullYear()
    );

    const investmentDetails = this.buildInvestmentDetails(commitment);

    const disclosures = this.getStandardDisclosures();

    let attachments: StatementAttachment[] = [];
    if (includeAttachments) {
      attachments = await this.gatherStatementAttachments(
        investorId,
        fundId,
        startDate,
        endDate
      );
    }

    return {
      investor: {
        id: investor.id.toString(),
        name: investor.name,
        legalName: investor.legalName,
        type: investor.type || 'Unknown',
        taxId: investor.taxId || 'Unknown',
        address: investor.address
      },
      fund: {
        id: fund.id.toString(),
        name: fund.name,
        code: fund.code,
        vintage: fund.vintage,
        fundFamily: fund.fundFamily?.name || ''
      },
      statementPeriod: {
        startDate,
        endDate,
        quarterEnding: this.getQuarterEnd(endDate)
      },
      capitalAccount,
      activitySummary,
      performanceMetrics,
      cashFlowSummary,
      feesSummary,
      taxInformation,
      investmentDetails,
      disclosures,
      attachments
    };
  }

  /**
   * Generate capital account statement with detailed transaction history
   */
  async generateCapitalAccountStatement(
    investorId: string,
    fundId: string,
    asOfDate: Date
  ): Promise<CapitalAccountStatement> {
    const investor = await InvestorEntity.findByPk(investorId);
    const fund = await Fund.findByPk(fundId);
    const commitment = await Commitment.findOne({
      where: { investorEntityId: investorId, fundId, status: 'active' }
    });

    if (!investor || !fund || !commitment) {
      throw new AppError('Required entities not found', 404);
    }

    const transactions = await Transaction.findAll({
      where: {
        commitmentId: commitment.id,
        transactionDate: { [Op.lte]: asOfDate }
      },
      order: [['transactionDate', 'asc']]
    });

    let runningBalance = 0;
    const activity = transactions.map(transaction => {
      const amount = parseFloat(transaction.amount);
      let debit = 0;
      let credit = 0;

      switch (transaction.transactionType) {
        case 'capital_call':
          debit = amount;
          runningBalance += amount;
          break;
        case 'distribution':
          credit = amount;
          runningBalance -= amount;
          break;
        case 'fee':
          debit = amount;
          runningBalance += amount;
          break;
      }

      return {
        date: transaction.transactionDate,
        description: this.getTransactionDescription(transaction),
        debit,
        credit,
        balance: runningBalance
      };
    });

    // Calculate reconciliation components
    const reconciliation = this.calculateCapitalReconciliation(transactions, commitment);

    return {
      investor,
      fund,
      asOfDate,
      openingBalance: 0, // Would be calculated based on previous period
      activity,
      closingBalance: runningBalance,
      reconciliation
    };
  }

  /**
   * Generate quarterly statements for all investors in a fund
   */
  async generateQuarterlyStatements(
    fundId: string,
    quarterEndDate: Date,
    options: {
      includeAttachments?: boolean;
      emailDelivery?: boolean;
      customTemplate?: string;
    } = {}
  ): Promise<Array<{
    investor: any;
    statement: InvestorStatement;
    deliveryStatus: 'pending' | 'sent' | 'failed';
  }>> {
    const quarterStartDate = this.getQuarterStart(quarterEndDate);
    
    const commitments = await Commitment.findAll({
      where: { fundId, status: 'active' },
      include: [
        { model: InvestorEntity, as: 'investorEntity' }
      ]
    });

    const results = [];

    for (const commitment of commitments) {
      try {
        const statement = await this.generateInvestorStatement(
          commitment.investorEntityId.toString(),
          fundId.toString(),
          quarterStartDate,
          quarterEndDate,
          options.includeAttachments
        );

        let deliveryStatus: 'pending' | 'sent' | 'failed' = 'pending';
        
        if (options.emailDelivery) {
          deliveryStatus = await this.deliverStatement(
            commitment.investorEntity,
            statement,
            options.customTemplate
          );
        }

        results.push({
          investor: commitment.investorEntity,
          statement,
          deliveryStatus
        });

      } catch (error) {
        console.error(`Failed to generate statement for investor ${commitment.investorEntityId}:`, error);
        results.push({
          investor: commitment.investorEntity,
          statement: null as any,
          deliveryStatus: 'failed' as 'pending' | 'sent' | 'failed'
        });
      }
    }

    return results;
  }

  /**
   * Generate annual tax package for investor
   */
  async generateAnnualTaxPackage(
    investorId: string,
    fundId: string,
    taxYear: number
  ): Promise<{
    k1Statement: any;
    capitalAccountStatement: CapitalAccountStatement;
    transactionHistory: any[];
    taxSummary: TaxInformation;
    supportingDocuments: StatementAttachment[];
  }> {
    const yearStart = new Date(taxYear, 0, 1);
    const yearEnd = new Date(taxYear, 11, 31);

    const statement = await this.generateInvestorStatement(
      investorId,
      fundId,
      yearStart,
      yearEnd,
      true
    );

    const capitalAccountStatement = await this.generateCapitalAccountStatement(
      investorId,
      fundId,
      yearEnd
    );

    const transactionHistory = await this.getAnnualTransactionHistory(
      investorId,
      fundId,
      taxYear
    );

    const k1Statement = await this.generateK1Statement(
      investorId,
      fundId,
      taxYear
    );

    const supportingDocuments = await this.gatherTaxSupportingDocuments(
      investorId,
      fundId,
      taxYear
    );

    return {
      k1Statement,
      capitalAccountStatement,
      transactionHistory,
      taxSummary: statement.taxInformation,
      supportingDocuments
    };
  }

  /**
   * Build capital account summary
   */
  private async buildCapitalAccountSummary(
    commitment: any,
    allTransactions: any[],
    startDate: Date,
    endDate: Date
  ): Promise<CapitalAccountSummary> {
    // Get beginning balance (transactions before start date)
    const priorTransactions = allTransactions.filter(t => 
      t.transactionDate < startDate
    );

    const periodTransactions = allTransactions.filter(t => 
      t.transactionDate >= startDate && t.transactionDate <= endDate
    );

    const beginningBalance = this.calculateBalanceFromTransactions(priorTransactions);
    
    const periodSummary = periodTransactions.reduce((acc, transaction) => {
      const amount = parseFloat(transaction.amount);
      
      switch (transaction.transactionType) {
        case 'capital_call':
          acc.capitalCalls += amount;
          break;
        case 'distribution':
          acc.distributions += amount;
          break;
        case 'fee':
          if (transaction.feeType === 'management') {
            acc.managementFees += amount;
          } else {
            acc.otherCharges += amount;
          }
          break;
      }
      
      return acc;
    }, {
      capitalCalls: 0,
      distributions: 0,
      managementFees: 0,
      otherCharges: 0
    });

    const endingBalance = beginningBalance + 
      periodSummary.capitalCalls - 
      periodSummary.distributions - 
      periodSummary.managementFees - 
      periodSummary.otherCharges;

    const totalCalled = allTransactions
      .filter(t => t.transactionType === 'capital_call')
      .reduce((sum, t) => sum + parseFloat(t.amount), 0);

    const unfundedCommitment = Math.max(0, 
      parseFloat(commitment.commitmentAmount) - totalCalled
    );

    // Calculate ownership percentage (simplified)
    const ownershipPercentage = 0.05; // Would be calculated based on fund structure

    return {
      beginningBalance,
      ...periodSummary,
      endingBalance,
      unfundedCommitment,
      ownershipPercentage
    };
  }

  /**
   * Build activity summary
   */
  private async buildActivitySummary(
    commitment: any,
    transactions: any[],
    startDate: Date,
    endDate: Date
  ): Promise<ActivitySummary> {
    let runningBalance = 0;

    const transactionList = transactions.map(transaction => {
      const amount = parseFloat(transaction.amount);
      
      if (transaction.transactionType === 'capital_call') {
        runningBalance += amount;
      } else if (transaction.transactionType === 'distribution') {
        runningBalance -= amount;
      }

      return {
        date: transaction.transactionDate,
        type: transaction.transactionType,
        description: this.getTransactionDescription(transaction),
        amount,
        balance: runningBalance
      };
    });

    // Get capital calls
    const capitalCalls = await CapitalActivity.findAll({
      where: {
        fundId: commitment.fundId,
        eventDate: { [Op.between]: [startDate, endDate] },
        eventType: 'capital_call'
      }
    });

    const capitalCallsList = capitalCalls.map(call => ({
      date: call.eventDate,
      notice: call.metadata?.noticeId || 'N/A',
      requestedAmount: parseFloat(call.totalAmount),
      actualAmount: parseFloat(call.totalAmount), // Simplified
      purpose: call.description || 'Investment purposes'
    }));

    // Get distributions
    const distributions = transactions
      .filter(t => t.transactionType === 'distribution')
      .map(dist => ({
        date: dist.transactionDate,
        type: 'return_of_capital' as const, // Simplified
        grossAmount: parseFloat(dist.amount),
        taxes: 0, // Would be calculated
        netAmount: parseFloat(dist.amount),
        source: 'Portfolio realization'
      }));

    return {
      transactions: transactionList,
      capitalCalls: capitalCallsList,
      distributions
    };
  }

  /**
   * Build performance metrics
   */
  private async buildPerformanceMetrics(
    investorId: string,
    fundId: string,
    asOfDate: Date
  ): Promise<PerformanceMetrics> {
    const metrics = await PerformanceAnalyticsService.calculateInvestorPerformance(
      investorId,
      fundId,
      asOfDate
    );

    // Calculate year-to-date metrics
    const yearStart = new Date(asOfDate.getFullYear(), 0, 1);
    const ytdMetrics = await this.calculateYTDMetrics(investorId, fundId, yearStart, asOfDate);

    return {
      ...metrics,
      sinceInception: {
        irr: metrics.irr,
        moic: metrics.moic,
        netCashFlow: 0 // Would be calculated
      },
      yearToDate: ytdMetrics
    };
  }

  /**
   * Build cash flow summary
   */
  private async buildCashFlowSummary(
    _commitment: any,
    allTransactions: any[],
    _endDate: Date
  ): Promise<CashFlowSummary> {
    // Group transactions by quarter
    const quarterlyMap = new Map();
    
    allTransactions.forEach(transaction => {
      const quarter = this.getQuarterKey(transaction.transactionDate);
      if (!quarterlyMap.has(quarter)) {
        quarterlyMap.set(quarter, { capitalCalls: 0, distributions: 0 });
      }
      
      const amount = parseFloat(transaction.amount);
      const quarterData = quarterlyMap.get(quarter);
      
      if (transaction.transactionType === 'capital_call') {
        quarterData.capitalCalls += amount;
      } else if (transaction.transactionType === 'distribution') {
        quarterData.distributions += amount;
      }
    });

    const quarterlyActivity = Array.from(quarterlyMap.entries()).map(([quarter, data]) => ({
      quarter,
      capitalCalls: data.capitalCalls,
      distributions: data.distributions,
      netCashFlow: data.distributions - data.capitalCalls
    }));

    // Build cumulative history
    let cumulativeCalled = 0;
    let cumulativeDistributed = 0;

    const cumulativeHistory = allTransactions.map(transaction => {
      const amount = parseFloat(transaction.amount);
      
      if (transaction.transactionType === 'capital_call') {
        cumulativeCalled += amount;
      } else if (transaction.transactionType === 'distribution') {
        cumulativeDistributed += amount;
      }

      return {
        date: transaction.transactionDate,
        cumulativeCalled,
        cumulativeDistributed,
        netInvested: cumulativeCalled - cumulativeDistributed
      };
    });

    return {
      quarterlyActivity,
      cumulativeHistory
    };
  }

  /**
   * Build fees summary
   */
  private async buildFeesSummary(
    commitment: any,
    startDate: Date,
    endDate: Date
  ): Promise<FeesSummary> {
    const feeCalculations = await FeeCalculation.findAll({
      where: {
        fundId: commitment.fundId,
        calculationDate: { [Op.between]: [startDate, endDate] }
      }
    });

    const managementFees = feeCalculations
      .filter(fee => fee.feeType === 'management')
      .map(fee => ({
        period: this.getQuarterKey(fee.calculationDate),
        rate: parseFloat(fee.feeRate),
        basis: parseFloat(fee.basisAmount),
        amount: parseFloat(fee.netFeeAmount),
        paid: fee.status === 'paid'
      }));

    // Get carried interest information
    const carriedInterest = {
      accrued: 0,
      paid: 0,
      outstanding: 0,
      rate: 0.20 // Default 20%
    };

    const otherFees: any[] = []; // Would be populated from other fee types

    const totalFeesToDate = feeCalculations.reduce((sum, fee) => 
      sum + parseFloat(fee.netFeeAmount), 0
    );

    return {
      managementFees,
      carriedInterest,
      otherFees,
      totalFeesToDate
    };
  }

  /**
   * Build tax information
   */
  private async buildTaxInformation(
    _commitment: any,
    taxYear: number
  ): Promise<TaxInformation> {
    // This would integrate with tax calculation services
    // For now, returning simplified structure
    
    return {
      taxYear,
      k1Preview: {
        ordinaryIncome: 0,
        capitalGains: {
          shortTerm: 0,
          longTerm: 0
        },
        section1256Contracts: 0,
        otherItems: []
      },
      estimatedTaxes: {
        federal: 0,
        state: 0,
        total: 0
      },
      costBasis: 0,
      unrealizedGains: 0
    };
  }

  /**
   * Build investment details
   */
  private buildInvestmentDetails(commitment: any): InvestmentDetails {
    return {
      commitmentDate: commitment.commitmentDate,
      originalCommitment: parseFloat(commitment.commitmentAmount),
      totalCalled: 0, // Would be calculated
      totalDistributed: 0, // Would be calculated
      currentNAV: 0, // Would be calculated
      investorClass: commitment.investorClass?.name || 'General',
      preferredReturnRate: 0.08, // 8% default
      carriedInterestRate: 0.20, // 20% default
      keyTerms: [
        { term: 'Fund Term', value: '10 years + 2 year extension' },
        { term: 'Management Fee', value: '2% on committed capital' },
        { term: 'Carried Interest', value: '20% above 8% preferred return' }
      ]
    };
  }

  // Helper methods

  private calculateBalanceFromTransactions(transactions: any[]): number {
    return transactions.reduce((balance, transaction) => {
      const amount = parseFloat(transaction.amount);
      
      if (transaction.transactionType === 'capital_call') {
        balance += amount;
      } else if (transaction.transactionType === 'distribution') {
        balance -= amount;
      }
      
      return balance;
    }, 0);
  }

  private getTransactionDescription(transaction: any): string {
    const typeMap = {
      capital_call: 'Capital Call',
      distribution: 'Distribution',
      fee: 'Management Fee',
      carried_interest: 'Carried Interest'
    };
    
    return typeMap[transaction.transactionType as keyof typeof typeMap] || transaction.transactionType;
  }

  private calculateCapitalReconciliation(_transactions: any[], _commitment: any): any {
    // Simplified reconciliation calculation
    return {
      beginningCapital: 0,
      additionalContributions: 0,
      allocatedIncome: 0,
      allocatedExpenses: 0,
      distributions: 0,
      endingCapital: 0
    };
  }

  private getQuarterEnd(date: Date): Date {
    const quarter = Math.floor(date.getMonth() / 3);
    const quarterEndMonth = (quarter + 1) * 3 - 1;
    return new Date(date.getFullYear(), quarterEndMonth, 31);
  }

  private getQuarterStart(quarterEnd: Date): Date {
    const quarter = Math.floor(quarterEnd.getMonth() / 3);
    const quarterStartMonth = quarter * 3;
    return new Date(quarterEnd.getFullYear(), quarterStartMonth, 1);
  }

  private getQuarterKey(date: Date): string {
    const quarter = Math.floor(date.getMonth() / 3) + 1;
    return `Q${quarter} ${date.getFullYear()}`;
  }

  private async calculateYTDMetrics(
    _investorId: string,
    _fundId: string,
    _yearStart: Date,
    _asOfDate: Date
  ): Promise<any> {
    // Simplified YTD calculation
    return {
      capitalCalled: 0,
      distributed: 0,
      netCashFlow: 0
    };
  }

  private getStandardDisclosures(): string[] {
    return [
      'This statement is for informational purposes only and does not constitute an offer to sell or solicitation of an offer to buy any security.',
      'Past performance is not indicative of future results.',
      'All amounts are subject to final audit adjustments.',
      'Please retain this statement for your tax records.'
    ];
  }

  private async gatherStatementAttachments(
    _investorId: string,
    _fundId: string,
    _startDate: Date,
    _endDate: Date
  ): Promise<StatementAttachment[]> {
    // Would gather actual attachments from document storage
    return [];
  }

  private async deliverStatement(
    _investor: any,
    _statement: InvestorStatement,
    _customTemplate?: string
  ): Promise<'sent' | 'failed'> {
    // Would integrate with email delivery service
    return 'sent';
  }

  private async getAnnualTransactionHistory(
    _investorId: string,
    _fundId: string,
    _taxYear: number
  ): Promise<any[]> {
    // Would return detailed transaction history for tax purposes
    return [];
  }

  private async generateK1Statement(
    _investorId: string,
    _fundId: string,
    _taxYear: number
  ): Promise<any> {
    // Would generate actual K-1 tax document
    return {};
  }

  private async gatherTaxSupportingDocuments(
    _investorId: string,
    _fundId: string,
    _taxYear: number
  ): Promise<StatementAttachment[]> {
    // Would gather tax-related supporting documents
    return [];
  }

  // ===========================================================================================
  // ILPA v2.0 quarterly report
  // ===========================================================================================

  /**
   * ILPA v2.0 standardized quarterly report for a fund, or for one investor's position in it.
   *
   * Contributions, distributions and fees come from the Transactions ledger (paid allocations
   * stand in when the ledger has no call / distribution rows, as in PerformanceAnalyticsService).
   * NAV, IRRs and multiples come from PerformanceAnalyticsService. The roll-forward ties to the
   * period-end NAV: unrealized appreciation is the residual between the book roll-forward and NAV.
   */
  async generateIlpaQuarterlyReport(
    fundId: string | number,
    options: IlpaReportOptions = {}
  ): Promise<IlpaQuarterlyReport> {
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    const investorId = this.parseOptionalId(options.investorId, 'investorId');
    let investor: InvestorEntity | null = null;
    if (investorId !== undefined) {
      investor = await InvestorEntity.findByPk(investorId);
      if (!investor) {
        throw new AppError('Investor not found', 404);
      }
    }

    const { startDate, endDate } = this.resolveReportPeriod(options.startDate, options.endDate);
    const notes: string[] = [];

    const commitments = await Commitment.findAll({
      where: { fundId: fund.id, status: { [Op.ne]: 'pending' } },
      include: [{ model: InvestorEntity, as: 'investorEntity', attributes: ['id', 'name', 'legalName', 'type'] }],
      order: [['id', 'asc']],
    });
    const activeTotal = this.sumCommitments(commitments.filter(c => c.status === 'active'));
    const scoped = investorId === undefined
      ? commitments
      : commitments.filter(c => Number(c.investorEntityId) === investorId);
    if (investorId !== undefined && scoped.length === 0) {
      throw new AppError('No commitment found for investor in this fund', 404);
    }

    const shareOf = (rows: Commitment[]): Decimal =>
      activeTotal.gt(0) ? this.sumCommitments(rows.filter(c => c.status === 'active')).div(activeTotal) : ZERO;
    // Fraction of fund-level amounts (fee calculations) that belongs to this report's scope.
    const scopeShare = investorId === undefined ? new Decimal(1) : shareOf(scoped);

    const scopedIds = scoped.map(c => c.id);
    const [flows, distributionAllocations, feeCalculations] = await Promise.all([
      this.loadScopedFlows(fund.id, scopedIds, endDate),
      scopedIds.length > 0
        ? DistributionAllocation.findAll({
            where: {
              commitmentId: { [Op.in]: scopedIds },
              status: { [Op.ne]: 'cancelled' },
              distributionDate: { [Op.lte]: endDate },
            },
            attributes: ['id', 'commitmentId', 'gain', 'distributionDate'],
          })
        : Promise.resolve([] as DistributionAllocation[]),
      FeeCalculation.findAll({
        where: { fundId: fund.id, status: { [Op.in]: ['posted', 'paid'] }, periodEndDate: { [Op.lte]: endDate } },
        attributes: ['id', 'feeType', 'periodEndDate', 'grossFeeAmount', 'netFeeAmount'],
      }),
    ]);

    const before = (d: Date) => d.getTime() < startDate.getTime();
    const during = (d: Date) => inRange(d, startDate, endDate);
    const total = (rows: ScopedFlow[]) => rows.reduce((s, f) => s.plus(f.amount), ZERO);
    const isManagementFee = (f: ScopedFlow) => f.type === 'fee' && /management/.test(f.tag);
    const isOtherCharge = (f: ScopedFlow) => f.type === 'expense' || (f.type === 'fee' && !/management/.test(f.tag));
    const hasLedgerFees = flows.some(f => f.type === 'fee');

    const managementCalcs = feeCalculations.filter(f => f.feeType === 'management');
    const calcFees = (pred: (d: Date) => boolean) =>
      managementCalcs
        .filter(f => pred(asDate(f.periodEndDate)))
        .reduce((s, f) => s.plus(toDec(f.netFeeAmount)), ZERO)
        .times(scopeShare);
    const managementFeesFor = (pred: (d: Date) => boolean) =>
      hasLedgerFees ? total(flows.filter(f => isManagementFee(f) && pred(f.date))) : calcFees(pred);
    if (!hasLedgerFees && managementCalcs.length > 0) {
      notes.push('No management fee rows on the LP ledger; management fees are the scope\'s pro-rata share (by active commitment) of posted / paid fund fee calculations.');
    }

    const realizedFor = (pred: (d: Date) => boolean) =>
      distributionAllocations
        .filter(a => pred(asDate(a.distributionDate)))
        .reduce((s, a) => s.plus(toDec(a.gain)), ZERO);

    // Period activity
    const contributions = total(flows.filter(f => f.type === 'capital_call' && during(f.date)));
    const distributions = total(flows.filter(f => f.type === 'distribution' && during(f.date)));
    const managementFees = managementFeesFor(during);
    const otherExpenses = total(flows.filter(f => isOtherCharge(f) && during(f.date)));
    const realizedGainLoss = realizedFor(during);

    // Performance and NAV (PerformanceAnalyticsService) at period end and just before period start
    const performance = await this.loadIlpaPerformance(fund.id, investorId, endDate, notes);
    const navAtStart = await this.loadIlpaNav(fund.id, investorId, new Date(startDate.getTime() - 1));

    const bookBeginning = total(flows.filter(f => f.type === 'capital_call' && before(f.date)))
      .minus(total(flows.filter(f => f.type === 'distribution' && before(f.date))))
      .minus(managementFeesFor(before))
      .minus(total(flows.filter(f => isOtherCharge(f) && before(f.date))))
      .plus(realizedFor(before));
    const beginningBalance = navAtStart !== null && navAtStart.gt(0) ? navAtStart : bookBeginning;

    const bookEnding = beginningBalance
      .plus(contributions)
      .minus(distributions)
      .minus(managementFees)
      .minus(otherExpenses)
      .plus(realizedGainLoss);
    const navAtEnd = performance.metrics ? toDec(performance.metrics.nav) : null;
    let endingBalance = bookEnding;
    let unrealizedAppreciation = ZERO;
    if (navAtEnd !== null && navAtEnd.gt(0)) {
      endingBalance = navAtEnd;
      unrealizedAppreciation = navAtEnd.minus(bookEnding);
    } else {
      notes.push('No investment valuations as of period end; ending balance is the book roll-forward and unrealized appreciation is zero.');
    }

    // Per-commitment positions (inception to period end)
    const investorPositions = scoped.map(c => {
      const own = flows.filter(f => f.commitmentId === c.id);
      const called = total(own.filter(f => f.type === 'capital_call'));
      const distributed = total(own.filter(f => f.type === 'distribution'));
      const amount = toDec(c.commitmentAmount);
      const open = c.status === 'active' || c.status === 'suspended';
      return {
        investorId: Number(c.investorEntityId),
        investorName: (c as any).investorEntity?.name || `Investor ${c.investorEntityId}`,
        commitmentId: c.id,
        commitmentStatus: c.status,
        commitment: money(amount),
        called: money(called),
        distributed: money(distributed),
        unfunded: money(open ? Decimal.max(amount.minus(called), 0) : ZERO),
        ownershipPercentage: ratio(c.status === 'active' && activeTotal.gt(0) ? amount.div(activeTotal).times(100) : ZERO),
      };
    });
    const unfundedCommitment = investorPositions.reduce((s, p) => s.plus(p.unfunded), ZERO);

    // Fees and expenses breakdown for the period
    const periodCalcs = feeCalculations.filter(f => during(asDate(f.periodEndDate)));
    const periodManagementCalcs = periodCalcs.filter(f => f.feeType === 'management');
    const managementFeesGross = periodManagementCalcs.reduce((s, f) => s.plus(toDec(f.grossFeeAmount)), ZERO).times(scopeShare);
    const managementFeesNet = periodManagementCalcs.reduce((s, f) => s.plus(toDec(f.netFeeAmount)), ZERO).times(scopeShare);
    const carriedInterestAccrued = periodCalcs
      .filter(f => f.feeType === 'carried_interest')
      .reduce((s, f) => s.plus(toDec(f.netFeeAmount)), ZERO)
      .times(scopeShare);
    const { offsets, waivers } = await this.loadFeeOffsetsAndWaivers(
      periodManagementCalcs,
      investorId,
      scopeShare,
      (id: number) => shareOf(commitments.filter(c => Number(c.investorEntityId) === id))
    );
    const partnershipExpenses = total(flows.filter(f => f.type === 'expense' && during(f.date)));
    const otherFees = total(flows.filter(f => f.type === 'fee' && !/management/.test(f.tag) && during(f.date)));

    // Performance metrics: service figures when available, otherwise multiples from the scoped ledger.
    const calledToDate = total(flows.filter(f => f.type === 'capital_call'));
    const distributedToDate = total(flows.filter(f => f.type === 'distribution'));
    const multiple = (numerator: Decimal) => (calledToDate.gt(0) ? numerator.div(calledToDate) : ZERO);
    const m = performance.metrics;
    const finiteOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? ratio(v) : null);
    const performanceMetrics = {
      asOfDate: endDate.toISOString(),
      grossIrr: finiteOrNull(performance.grossIrr),
      netIrr: m ? finiteOrNull(m.netIrr ?? m.irr) : null,
      tvpi: m ? ratio(m.tvpi) : ratio(multiple(distributedToDate.plus(endingBalance))),
      dpi: m ? ratio(m.dpi) : ratio(multiple(distributedToDate)),
      rvpi: m ? ratio(m.rvpi) : ratio(multiple(endingBalance)),
      moic: m ? ratio(m.moic) : ratio(multiple(distributedToDate.plus(endingBalance))),
      nav: money(endingBalance),
    };

    const investorByCommitment = new Map(scoped.map(c => [c.id, Number(c.investorEntityId)]));
    const cashFlows = flows
      .filter(f => f.type === 'capital_call' || f.type === 'distribution')
      .map(f => ({
        date: isoDate(f.date),
        type: (f.type === 'capital_call' ? 'contribution' : 'distribution') as 'contribution' | 'distribution',
        amount: money(f.amount),
        signedAmount: money(f.type === 'capital_call' ? f.amount.neg() : f.amount),
        investorId: investorByCommitment.get(f.commitmentId) ?? null,
        commitmentId: f.commitmentId,
        inPeriod: during(f.date),
        source: f.source,
      }));
    if (flows.some(f => f.source === 'allocation')) {
      notes.push('Some contributions / distributions are taken from paid capital or distribution allocations because the ledger has no matching rows.');
    }

    return {
      standard: 'ILPA_2.0',
      generatedAt: new Date().toISOString(),
      scope: investorId === undefined ? 'fund' : 'investor',
      fundSummary: {
        id: fund.id,
        name: fund.name,
        code: fund.code,
        vintage: fund.vintage,
        assetClass: fund.assetClass,
        liquidityStructure: fund.liquidityStructure,
        currency: fund.currency,
        totalCommitments: money(activeTotal),
        targetSize: money(toDec(fund.targetSize)),
      },
      investor: investor
        ? { id: investor.id, name: investor.name, legalName: investor.legalName, type: investor.type }
        : null,
      period: {
        startDate: isoDate(startDate),
        endDate: isoDate(endDate),
        quarter: `${endDate.getUTCFullYear()}-Q${Math.floor(endDate.getUTCMonth() / 3) + 1}`,
      },
      capitalAccountRollforward: {
        beginningBalance: money(beginningBalance),
        contributions: money(contributions),
        distributions: money(distributions),
        managementFees: money(managementFees),
        otherExpenses: money(otherExpenses),
        realizedGainLoss: money(realizedGainLoss),
        unrealizedAppreciation: money(unrealizedAppreciation),
        endingBalance: money(endingBalance),
        unfundedCommitment: money(unfundedCommitment),
      },
      feesAndExpensesBreakdown: {
        managementFeesGross: money(managementFeesGross),
        managementFeeOffsets: money(offsets),
        managementFeeWaivers: money(waivers),
        managementFeesNet: money(managementFeesNet),
        managementFeesCharged: money(managementFees),
        carriedInterestAccrued: money(carriedInterestAccrued),
        partnershipExpenses: money(partnershipExpenses),
        otherFees: money(otherFees),
        totalFeesAndExpenses: money(managementFees.plus(partnershipExpenses).plus(otherFees)),
      },
      performanceMetrics,
      investorPositions,
      cashFlows,
      notes,
    };
  }

  /** CSV rendering of an ILPA report: summary sections as Section,Field,Value rows, then two tables. */
  formatIlpaReportCsv(report: IlpaQuarterlyReport): string {
    const lines: string[] = [csvRow(['Section', 'Field', 'Value'])];
    const section = (name: string, values: Record<string, unknown>) => {
      Object.entries(values).forEach(([field, value]) => {
        if (value !== null && typeof value === 'object') return;
        lines.push(csvRow([name, field, value]));
      });
    };
    section('Report', {
      standard: report.standard,
      scope: report.scope,
      generatedAt: report.generatedAt,
      startDate: report.period.startDate,
      endDate: report.period.endDate,
      quarter: report.period.quarter,
    });
    section('Fund Summary', report.fundSummary);
    if (report.investor) section('Investor', report.investor);
    section('Capital Account Rollforward', report.capitalAccountRollforward);
    section('Fees and Expenses', report.feesAndExpensesBreakdown);
    section('Performance Metrics', report.performanceMetrics);

    lines.push('');
    lines.push(csvRow(['Investor Positions']));
    lines.push(csvRow(['Investor ID', 'Investor Name', 'Commitment ID', 'Status', 'Commitment', 'Called', 'Distributed', 'Unfunded', 'Ownership %']));
    report.investorPositions.forEach(p => lines.push(csvRow([
      p.investorId, p.investorName, p.commitmentId, p.commitmentStatus,
      p.commitment, p.called, p.distributed, p.unfunded, p.ownershipPercentage,
    ])));

    lines.push('');
    lines.push(csvRow(['Cash Flows']));
    lines.push(csvRow(['Date', 'Type', 'Amount', 'Signed Amount', 'Investor ID', 'Commitment ID', 'In Period', 'Source']));
    report.cashFlows.forEach(f => lines.push(csvRow([
      f.date, f.type, f.amount, f.signedAmount, f.investorId, f.commitmentId, f.inPeriod ? 'yes' : 'no', f.source,
    ])));

    if (report.notes.length > 0) {
      lines.push('');
      lines.push(csvRow(['Notes']));
      report.notes.forEach(n => lines.push(csvRow([n])));
    }
    return `${lines.join('\r\n')}\r\n`;
  }

  // ===========================================================================================
  // Schedule K-1 (Form 1065)
  // ===========================================================================================

  /**
   * Schedule K-1 package for one partner of a fund for a tax year, aggregated from recorded
   * activity. Income character comes, in order of preference, from DistributionAllocation
   * taxAllocations, categorized ledger rows, investment exits (holding period decides short vs
   * long term), property NOI (real estate funds) and finally allocated distribution gains.
   * Fund-level amounts are allocated by the partner's share of active commitments.
   */
  async generateScheduleK1Package(
    investorId: string | number,
    fundId: string | number,
    taxYear: number
  ): Promise<ScheduleK1Package> {
    const year = Number(taxYear);
    if (!Number.isInteger(year) || year < 1900 || year > 2100) {
      throw new AppError('taxYear must be a four-digit year', 400);
    }
    const yearStart = new Date(Date.UTC(year, 0, 1));
    const yearEnd = new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999));
    if (yearStart.getTime() > Date.now()) {
      throw new AppError('taxYear cannot be in the future', 400);
    }

    const investor = await InvestorEntity.findByPk(investorId);
    if (!investor) {
      throw new AppError('Investor not found', 404);
    }
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    const fundCommitments = await Commitment.findAll({
      where: { fundId: fund.id, status: { [Op.ne]: 'pending' } },
      attributes: ['id', 'investorEntityId', 'commitmentAmount', 'status'],
    });
    const own = fundCommitments.filter(c => Number(c.investorEntityId) === Number(investor.id));
    if (own.length === 0) {
      throw new AppError('No commitment found for investor in this fund', 404);
    }

    const notes: string[] = [];
    const activeTotal = this.sumCommitments(fundCommitments.filter(c => c.status === 'active'));
    const ownActive = this.sumCommitments(own.filter(c => c.status === 'active'));
    const share = activeTotal.gt(0) ? ownActive.div(activeTotal) : ZERO;
    if (ownActive.isZero()) {
      notes.push('Partner has no active commitment; fund-level items are not allocated to it (ownership share 0).');
    }

    const ids = own.map(c => c.id);
    const isRealEstate = fund.assetClass === 'real_estate';
    const [flows, distributionAllocations, managementCalcs, exits, properties, debts] = await Promise.all([
      this.loadScopedFlows(fund.id, ids, yearEnd),
      DistributionAllocation.findAll({
        where: {
          commitmentId: { [Op.in]: ids },
          status: { [Op.ne]: 'cancelled' },
          distributionDate: { [Op.lte]: yearEnd },
        },
        attributes: ['id', 'commitmentId', 'gain', 'distributionDate', 'taxAllocations'],
      }),
      FeeCalculation.findAll({
        where: {
          fundId: fund.id,
          feeType: 'management',
          status: { [Op.in]: ['posted', 'paid'] },
          periodEndDate: { [Op.lte]: yearEnd },
        },
        attributes: ['id', 'periodEndDate', 'netFeeAmount'],
      }),
      Investment.findAll({
        where: { fundId: fund.id, exitDate: { [Op.ne]: null, [Op.lte]: yearEnd } } as any,
        attributes: ['id', 'investmentDate', 'exitDate', 'initialCost', 'realizedValue'],
      }),
      isRealEstate ? RealEstateProperty.findAll({ where: { fundId: fund.id } }) : Promise.resolve([] as RealEstateProperty[]),
      isRealEstate
        ? PropertyDebt.findAll({ where: { fundId: fund.id, status: { [Op.ne]: 'paid_off' } } })
        : Promise.resolve([] as PropertyDebt[]),
    ]);

    const ctx: K1Context = {
      share,
      isRealEstate,
      flows,
      distributionAllocations,
      managementCalcs,
      exits,
      properties,
      debts,
      hasLedgerCharges: flows.some(f => f.type === 'fee' || f.type === 'expense'),
    };
    const current = this.computeTaxIncome(ctx, yearStart, yearEnd);
    const prior = this.computeTaxIncome(ctx, null, new Date(yearStart.getTime() - 1));

    const box1 = current.ordinaryIncome.minus(current.feeDeductions);
    const netIncome = (c: TaxIncomeComponents) =>
      c.ordinaryIncome.minus(c.feeDeductions).plus(c.rental).plus(c.interest).plus(c.dividends)
        .plus(c.shortTermGain).plus(c.longTermGain);
    const sumFlows = (type: string, from: Date | null, to: Date) =>
      flows.filter(f => f.type === type && inRange(f.date, from, to)).reduce((s, f) => s.plus(f.amount), ZERO);

    const beforeYear = new Date(yearStart.getTime() - 1);
    const beginningCapital = sumFlows('capital_call', null, beforeYear)
      .minus(sumFlows('distribution', null, beforeYear))
      .plus(netIncome(prior));
    const capitalContributed = sumFlows('capital_call', yearStart, yearEnd);
    const distributionsPaid = sumFlows('distribution', yearStart, yearEnd);
    const currentYearNetIncome = netIncome(current);
    const endingCapital = beginningCapital.plus(capitalContributed).plus(currentYearNetIncome).minus(distributionsPaid);

    if (fund.taxStructure && fund.taxStructure !== 'partnership') {
      notes.push(`Fund tax structure is "${fund.taxStructure}". Entities taxed as corporations or REITs report on Form 1099 rather than Schedule K-1; these figures are informational.`);
    }
    if (isRealEstate) {
      notes.push('Box 2 is property NOI less debt interest (current balance x rate), pro-rated for ownership and days held; depreciation is not modeled.');
    }
    notes.push('Tax-basis capital is derived from recorded activity; depreciation, Section 704(c) and other book-tax differences are not modeled. Review with the fund tax preparer before filing.');

    const domicile = (investor.domicile || '').toUpperCase();
    const ownCommitment = this.sumCommitments(own);
    const settings = (fund.settings || {}) as Record<string, any>;

    return {
      form: '1065_Schedule_K1',
      taxYear: year,
      generatedAt: new Date().toISOString(),
      partnershipInfo: {
        fundId: fund.id,
        name: fund.name,
        code: fund.code,
        taxStructure: fund.taxStructure ?? null,
        assetClass: fund.assetClass,
        currency: fund.currency,
        einMasked: maskIdentifier(settings.ein ?? settings.EIN ?? settings.federalEin ?? settings.taxId),
      },
      partnerInfo: {
        investorId: investor.id,
        name: investor.name,
        legalName: investor.legalName,
        type: investor.type,
        domicile: investor.domicile,
        taxResidence: investor.taxResidence ?? null,
        taxIdMasked: maskIdentifier(investor.taxId),
        isDomestic: ['US', 'USA', 'UNITED STATES'].includes(domicile),
        ownershipShare: ratio(share.times(100)),
        commitment: money(ownCommitment),
      },
      boxes: {
        box1OrdinaryBusinessIncome: money(box1),
        box2NetRentalRealEstateIncome: money(current.rental),
        box5InterestIncome: money(current.interest),
        box6aOrdinaryDividends: money(current.dividends),
        box8NetShortTermCapitalGain: money(current.shortTermGain),
        box9aNetLongTermCapitalGain: money(current.longTermGain),
        box19Distributions: money(distributionsPaid),
        box20OtherInfo: {
          ubtiAmount: money(current.ubti),
          section199ADividends: money(current.section199A),
        },
      },
      capitalAccountAnalysis: {
        method: 'Tax Basis',
        beginningCapital: money(beginningCapital),
        capitalContributed: money(capitalContributed),
        currentYearNetIncome: money(currentYearNetIncome),
        withdrawalsAndDistributions: money(distributionsPaid),
        endingCapital: money(endingCapital),
      },
      sources: Array.from(current.sources),
      notes,
    };
  }

  /** Render a Schedule K-1 package as a PDF document. */
  async renderScheduleK1Pdf(k1: ScheduleK1Package): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const doc = new PDFDocument({
        size: 'LETTER',
        margin: 50,
        info: {
          Title: `Schedule K-1 (Form 1065) ${k1.taxYear} - ${k1.partnerInfo.name}`,
          Author: 'StratCap',
          Subject: `${k1.partnershipInfo.name} partner tax package`,
        },
      });
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const currency = k1.partnershipInfo.currency || 'USD';
      const fmt = (n: number) =>
        `${n < 0 ? '(' : ''}${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${n < 0 ? ')' : ''}`;
      const row = (label: string, value: string) => {
        const y = doc.y;
        doc.font('Helvetica').fontSize(10).text(label, 50, y, { width: 360 });
        const labelBottom = doc.y;
        doc.text(value, 410, y, { width: 150, align: 'right' });
        doc.y = Math.max(labelBottom, doc.y) + 2;
      };
      const heading = (text: string) => {
        doc.moveDown(0.6);
        doc.font('Helvetica-Bold').fontSize(12).text(text, 50);
        doc.moveTo(50, doc.y + 2).lineTo(560, doc.y + 2).stroke();
        doc.moveDown(0.5);
      };

      doc.font('Helvetica-Bold').fontSize(16).text('Schedule K-1 (Form 1065)', { align: 'center' });
      doc.font('Helvetica').fontSize(11)
        .text(`Partner's Share of Income, Deductions, Credits, etc. - Tax Year ${k1.taxYear}`, { align: 'center' });
      doc.fontSize(8).text(`Generated ${k1.generatedAt}. Amounts in ${currency}.`, { align: 'center' });

      heading('Part I - Information About the Partnership');
      row('Partnership name', k1.partnershipInfo.name);
      row('Fund code', k1.partnershipInfo.code);
      row('Employer identification number', k1.partnershipInfo.einMasked);
      row('Tax structure', k1.partnershipInfo.taxStructure || 'Not specified');
      row('Asset class', k1.partnershipInfo.assetClass);

      heading('Part II - Information About the Partner');
      row('Partner name', k1.partnerInfo.legalName || k1.partnerInfo.name);
      row('Partner type', k1.partnerInfo.type);
      row('Taxpayer identification number', k1.partnerInfo.taxIdMasked);
      row('Domicile', `${k1.partnerInfo.domicile}${k1.partnerInfo.isDomestic ? ' (domestic partner)' : ' (foreign partner)'}`);
      row('Capital commitment', fmt(k1.partnerInfo.commitment));
      row("Partner's share of capital (ending)", `${k1.partnerInfo.ownershipShare.toFixed(4)}%`);

      heading('Part III - Partner\'s Share of Current Year Income');
      const b = k1.boxes;
      row('1  Ordinary business income (loss)', fmt(b.box1OrdinaryBusinessIncome));
      row('2  Net rental real estate income (loss)', fmt(b.box2NetRentalRealEstateIncome));
      row('5  Interest income', fmt(b.box5InterestIncome));
      row('6a Ordinary dividends', fmt(b.box6aOrdinaryDividends));
      row('8  Net short-term capital gain (loss)', fmt(b.box8NetShortTermCapitalGain));
      row('9a Net long-term capital gain (loss)', fmt(b.box9aNetLongTermCapitalGain));
      row('19 Distributions (A - cash and marketable securities)', fmt(b.box19Distributions));
      row('20 Other information - unrelated business taxable income', fmt(b.box20OtherInfo.ubtiAmount));
      row('20 Other information - Section 199A dividends', fmt(b.box20OtherInfo.section199ADividends));

      heading(`Item L - Partner's Capital Account Analysis (${k1.capitalAccountAnalysis.method})`);
      const ca = k1.capitalAccountAnalysis;
      row('Beginning capital account', fmt(ca.beginningCapital));
      row('Capital contributed during the year', fmt(ca.capitalContributed));
      row('Current year net income (loss)', fmt(ca.currentYearNetIncome));
      row('Withdrawals and distributions', fmt(-ca.withdrawalsAndDistributions));
      row('Ending capital account', fmt(ca.endingCapital));

      if (k1.notes.length > 0) {
        heading('Notes');
        doc.font('Helvetica').fontSize(8);
        k1.notes.forEach(note => doc.text(`- ${note}`, 50, doc.y, { width: 510 }));
      }

      doc.end();
    });
  }

  // ===========================================================================================
  // ILPA / K-1 helpers
  // ===========================================================================================

  private parseOptionalId(value: unknown, name: string): number | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError(`${name} must be a positive integer`, 400);
    }
    return id;
  }

  /** Period defaults to the quarter containing endDate (today when omitted); a date-only endDate covers the whole day (UTC). */
  private resolveReportPeriod(start?: Date, end?: Date): { startDate: Date; endDate: Date } {
    const endDate = end ? new Date(end) : new Date();
    if (Number.isNaN(endDate.getTime())) {
      throw new AppError('Invalid endDate', 400);
    }
    if (end && endDate.getUTCHours() === 0 && endDate.getUTCMinutes() === 0
      && endDate.getUTCSeconds() === 0 && endDate.getUTCMilliseconds() === 0) {
      endDate.setUTCHours(23, 59, 59, 999);
    }
    const startDate = start
      ? new Date(start)
      : new Date(Date.UTC(endDate.getUTCFullYear(), Math.floor(endDate.getUTCMonth() / 3) * 3, 1));
    if (Number.isNaN(startDate.getTime())) {
      throw new AppError('Invalid startDate', 400);
    }
    if (startDate.getTime() > endDate.getTime()) {
      throw new AppError('startDate must be on or before endDate', 400);
    }
    return { startDate, endDate };
  }

  private sumCommitments(rows: Commitment[]): Decimal {
    return rows.reduce((s, c) => s.plus(toDec(c.commitmentAmount)), ZERO);
  }

  /**
   * Ledger rows for the given commitments up to endDate (reversed rows and their reversals
   * excluded). When the ledger has no capital_call / distribution rows, paid allocations for the
   * same commitments stand in, mirroring PerformanceAnalyticsService.
   */
  private async loadScopedFlows(fundId: number, commitmentIds: number[], endDate: Date): Promise<ScopedFlow[]> {
    if (commitmentIds.length === 0) return [];
    const ledger = await Transaction.findAll({
      where: {
        fundId,
        commitmentId: { [Op.in]: commitmentIds },
        transactionDate: { [Op.lte]: endDate },
        isReversed: { [Op.not]: true },
        reversalOfId: { [Op.is]: null },
      } as any,
      order: [['transactionDate', 'asc'], ['id', 'asc']],
    });

    const flows: ScopedFlow[] = ledger.map(t => {
      const meta = (t.metadata || {}) as Record<string, any>;
      return {
        type: t.transactionType,
        amount: toDec(t.amount).abs(),
        date: asDate(t.transactionDate),
        commitmentId: Number(t.commitmentId),
        tag: [t.category, t.subCategory, meta.feeType, meta.incomeType, meta.taxCharacter]
          .filter(Boolean)
          .join(' ')
          .toLowerCase(),
        source: 'ledger' as const,
      };
    });
    // Fee rows without a category are classified by their code / description.
    ledger.forEach((t, i) => {
      if ((t.transactionType === 'fee') && !flows[i].tag) {
        flows[i].tag = `${t.transactionCode || ''} ${t.description || ''}`.toLowerCase();
      }
    });

    const hasCalls = flows.some(f => f.type === 'capital_call');
    const hasDistributions = flows.some(f => f.type === 'distribution');
    if (!hasCalls) {
      const allocations = await CapitalAllocation.findAll({
        where: { commitmentId: { [Op.in]: commitmentIds }, paidDate: { [Op.ne]: null, [Op.lte]: endDate } } as any,
        attributes: ['id', 'commitmentId', 'paidAmount', 'paidDate'],
      });
      allocations.forEach(a => {
        const amount = toDec(a.paidAmount);
        if (amount.gt(0) && a.paidDate) {
          flows.push({ type: 'capital_call', amount, date: asDate(a.paidDate), commitmentId: Number(a.commitmentId), tag: '', source: 'allocation' });
        }
      });
    }
    if (!hasDistributions) {
      const allocations = await DistributionAllocation.findAll({
        where: { commitmentId: { [Op.in]: commitmentIds }, status: 'paid' },
        attributes: ['id', 'commitmentId', 'totalDistribution', 'paymentDate', 'distributionDate'],
      });
      allocations.forEach(a => {
        const amount = toDec(a.totalDistribution);
        const date = a.paymentDate || a.distributionDate;
        if (amount.gt(0) && date && asDate(date).getTime() <= endDate.getTime()) {
          flows.push({ type: 'distribution', amount, date: asDate(date), commitmentId: Number(a.commitmentId), tag: '', source: 'allocation' });
        }
      });
    }

    return flows.sort((a, b) => a.date.getTime() - b.date.getTime());
  }

  /** Fund (or investor) performance from PerformanceAnalyticsService; gross IRR is always fund-level. */
  private async loadIlpaPerformance(
    fundId: number,
    investorId: number | undefined,
    asOf: Date,
    notes: string[]
  ): Promise<{ metrics: any | null; grossIrr: number | null }> {
    let fundMetrics: any = null;
    try {
      fundMetrics = await PerformanceAnalyticsService.calculateFundPerformance(String(fundId), asOf, true);
    } catch (error) {
      notes.push(`Fund performance unavailable: ${(error as Error).message}`);
    }
    if (investorId === undefined) {
      return { metrics: fundMetrics, grossIrr: fundMetrics?.grossIrr ?? null };
    }
    let investorMetrics: any = null;
    try {
      investorMetrics = await PerformanceAnalyticsService.calculateInvestorPerformance(String(investorId), String(fundId), asOf);
    } catch (error) {
      notes.push(`Investor performance unavailable (${(error as Error).message}); multiples are computed from the investor's ledger.`);
    }
    if (investorMetrics) {
      notes.push('Gross IRR is fund-level (deal cash flows); net IRR and multiples are the investor\'s own.');
    }
    return { metrics: investorMetrics, grossIrr: fundMetrics?.grossIrr ?? null };
  }

  private async loadIlpaNav(fundId: number, investorId: number | undefined, asOf: Date): Promise<Decimal | null> {
    try {
      const metrics = investorId === undefined
        ? await PerformanceAnalyticsService.calculateFundPerformance(String(fundId), asOf, true)
        : await PerformanceAnalyticsService.calculateInvestorPerformance(String(investorId), String(fundId), asOf);
      return toDec(metrics.nav);
    } catch {
      return null;
    }
  }

  /**
   * Approved fee offsets and active waivers on the period's management fee calculations, for the
   * report scope. Fund-wide waivers and offsets are pro-rated by scopeShare; an investor-specific
   * waiver counts in full for that investor's report and at that investor's share for the fund.
   */
  private async loadFeeOffsetsAndWaivers(
    calcs: FeeCalculation[],
    investorId: number | undefined,
    scopeShare: Decimal,
    investorShare: (id: number) => Decimal
  ): Promise<{ offsets: Decimal; waivers: Decimal }> {
    if (calcs.length === 0) return { offsets: ZERO, waivers: ZERO };
    const ids = calcs.map(c => c.id);
    const grossById = new Map(calcs.map(c => [c.id, toDec(c.grossFeeAmount)]));
    const [offsetRows, waiverRows] = await Promise.all([
      FeeOffset.findAll({ where: { feeCalculationId: { [Op.in]: ids }, isApproved: true }, attributes: ['id', 'offsetAmount'] }),
      FeeWaiver.findAll({
        where: { feeCalculationId: { [Op.in]: ids }, isApproved: true, isActive: true },
        attributes: ['id', 'feeCalculationId', 'investorEntityId', 'waiverType', 'waiverAmount', 'waiverPercentage'],
      }),
    ]);

    const offsets = offsetRows.reduce((s, o) => s.plus(toDec(o.offsetAmount)), ZERO).times(scopeShare);
    const waivers = waiverRows.reduce((s, w) => {
      const gross = grossById.get(w.feeCalculationId) ?? ZERO;
      const specificInvestor = w.investorEntityId ? Number(w.investorEntityId) : null;
      if (specificInvestor !== null && investorId !== undefined && specificInvestor !== investorId) return s;
      // Share of the fee calculation the waiver applies to.
      const base = specificInvestor === null
        ? scopeShare
        : (investorId === undefined ? investorShare(specificInvestor) : scopeShare);
      let amount: Decimal;
      if (w.waiverType === 'full') amount = gross.times(base);
      else if (w.waiverType === 'percentage') amount = gross.times(toDecimalRate(w.waiverPercentage)).times(base);
      else amount = specificInvestor === null ? toDec(w.waiverAmount).times(scopeShare) : toDec(w.waiverAmount);
      return s.plus(amount);
    }, ZERO);

    return { offsets, waivers };
  }

  /** Partner's taxable income components for [from, to] (from = null means since inception). */
  private computeTaxIncome(ctx: K1Context, from: Date | null, to: Date): TaxIncomeComponents {
    const out: TaxIncomeComponents = {
      ordinaryIncome: ZERO, feeDeductions: ZERO, rental: ZERO, interest: ZERO, dividends: ZERO,
      shortTermGain: ZERO, longTermGain: ZERO, ubti: ZERO, section199A: ZERO, sources: new Set<string>(),
    };
    const allocations = ctx.distributionAllocations.filter(a => inRange(asDate(a.distributionDate), from, to));
    const explicit = (keys: string[]): Decimal | null => {
      let found = false;
      let sum = ZERO;
      allocations.forEach(a => {
        const value = pickTaxValue(a.taxAllocations, keys);
        if (value !== null) {
          found = true;
          sum = sum.plus(value);
        }
      });
      if (found) out.sources.add('DistributionAllocation.taxAllocations');
      return found ? sum : null;
    };
    const ledger = ctx.flows.filter(f => f.source === 'ledger' && inRange(f.date, from, to));
    const ledgerIncome = (pattern: RegExp, exclude?: RegExp): Decimal => {
      const rows = ledger.filter(f => f.type === 'distribution' && pattern.test(f.tag) && !(exclude && exclude.test(f.tag)));
      if (rows.length > 0) out.sources.add('Transaction (categorized distributions)');
      return rows.reduce((s, f) => s.plus(f.amount), ZERO);
    };

    out.ordinaryIncome = explicit(TAX_KEYS.ordinaryIncome) ?? ZERO;

    if (ctx.hasLedgerCharges) {
      out.feeDeductions = ledger
        .filter(f => f.type === 'fee' || f.type === 'expense')
        .reduce((s, f) => s.plus(f.amount), ZERO);
      out.sources.add('Transaction (fees and expenses)');
    } else {
      const calcs = ctx.managementCalcs.filter(c => inRange(asDate(c.periodEndDate), from, to));
      out.feeDeductions = calcs.reduce((s, c) => s.plus(toDec(c.netFeeAmount)), ZERO).times(ctx.share);
      if (calcs.length > 0) out.sources.add('FeeCalculation (pro-rata management fees)');
    }

    out.interest = explicit(TAX_KEYS.interest) ?? ledgerIncome(/interest/);
    out.dividends = explicit(TAX_KEYS.dividends) ?? ledgerIncome(/dividend/);

    const explicitRental = explicit(TAX_KEYS.rental);
    if (explicitRental !== null) {
      out.rental = explicitRental;
    } else if (ctx.isRealEstate) {
      out.rental = this.propertyIncome(ctx, from, to);
      if (ctx.properties.length > 0) out.sources.add('RealEstateProperty (NOI less debt interest)');
    } else {
      out.rental = ledgerIncome(/operating_income|rental/);
    }

    const explicitShort = explicit(TAX_KEYS.shortTermGain);
    const explicitLong = explicit(TAX_KEYS.longTermGain);
    const shortPattern = /short[_ -]?term/;
    const ledgerShort = ledgerIncome(shortPattern);
    const ledgerLong = ledgerIncome(/long[_ -]?term|capital[_ -]?gain/, shortPattern);
    const exits = ctx.exits.filter(i => i.exitDate && inRange(asDate(i.exitDate), from, to));
    if (explicitShort !== null || explicitLong !== null) {
      out.shortTermGain = explicitShort ?? ZERO;
      out.longTermGain = explicitLong ?? ZERO;
    } else if (ledgerShort.gt(0) || ledgerLong.gt(0)) {
      out.shortTermGain = ledgerShort;
      out.longTermGain = ledgerLong;
    } else if (exits.length > 0) {
      exits.forEach(inv => {
        const gain = toDec(inv.realizedValue).minus(toDec(inv.initialCost)).times(ctx.share);
        const heldDays = (asDate(inv.exitDate as Date).getTime() - asDate(inv.investmentDate).getTime()) / DAY_MS;
        if (heldDays > 365) out.longTermGain = out.longTermGain.plus(gain);
        else out.shortTermGain = out.shortTermGain.plus(gain);
      });
      out.sources.add('Investment (realized exits, holding period)');
    } else {
      const gains = allocations.reduce((s, a) => s.plus(toDec(a.gain)), ZERO);
      if (!gains.isZero()) {
        out.longTermGain = gains;
        out.sources.add('DistributionAllocation.gain (treated as long-term)');
      }
    }

    out.ubti = explicit(TAX_KEYS.ubti) ?? ZERO;
    out.section199A = explicit(TAX_KEYS.section199A) ?? ZERO;
    return out;
  }

  /** Partner share of property NOI less debt interest, pro-rated for days held within [from, to]. */
  private propertyIncome(ctx: K1Context, from: Date | null, to: Date): Decimal {
    const yearMs = 365 * DAY_MS;
    let total = ZERO;
    ctx.properties.forEach(p => {
      if (p.status === 'pipeline') return;
      const acquired = p.acquisitionDate ? asDate(p.acquisitionDate) : null;
      const exitRaw = p.status === 'exited' ? (p.metadata as any)?.exitDate : null;
      if (p.status === 'exited' && !exitRaw) return; // sale date unknown: cannot place the income
      const start = acquired && from ? (acquired > from ? acquired : from) : (acquired ?? from);
      if (!start) return; // since-inception range and no acquisition date
      const exitAt = exitRaw ? new Date(exitRaw) : null;
      const end = exitAt && exitAt < to ? exitAt : to;
      if (end.getTime() <= start.getTime()) return;

      const interest = ctx.debts
        .filter(d => Number(d.propertyId) === Number(p.id))
        .reduce((s, d) => s.plus(toDec(d.currentBalance).times(toDecimalRate(d.interestRate))), ZERO);
      const years = new Decimal(end.getTime() - start.getTime()).div(yearMs);
      total = total.plus(
        toDec(p.annualNoi).minus(interest).times(toDecimalRate(p.ownershipPercentage)).times(years)
      );
    });
    return total.times(ctx.share);
  }
}

export default new InvestorStatementService();