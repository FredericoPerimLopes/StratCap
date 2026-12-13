import { Transaction, Op, QueryTypes } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';
import { GLAccount } from '../models/GLAccount';
import { JournalEntry, JournalEntryLineItem } from '../models/JournalEntry';
import { GLAccountMapping } from '../models/GLAccountMapping';
import User from '../models/User';
import { AppError } from '../middleware/errorHandler';
import logger from '../utils/logger';

export const GL_ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const;
export const GL_ACCOUNT_CATEGORIES = [
  'current_assets',
  'non_current_assets',
  'current_liabilities',
  'non_current_liabilities',
  'equity',
  'operating_revenue',
  'non_operating_revenue',
  'operating_expenses',
  'non_operating_expenses',
] as const;
export const GL_NORMAL_BALANCES = ['debit', 'credit'] as const;

export type OperationalEventType =
  | 'capital_call'
  | 'distribution'
  | 'management_fee'
  | 'credit_drawdown'
  | 'credit_paydown'
  | 'property_debt_draw'
  | 're_distribution'
  | 'hedge_subscription'
  | 'hedge_redemption'
  | 'hedge_performance_fee'
  | 'credit_interest_accrual'
  | 'credit_principal_payment'
  | 'infrastructure_cashflow'
  | 'fx_translation_adjustment';

export const OPERATIONAL_EVENT_TYPES: OperationalEventType[] = [
  'capital_call',
  'distribution',
  'management_fee',
  'credit_drawdown',
  'credit_paydown',
  'property_debt_draw',
  're_distribution',
  'hedge_subscription',
  'hedge_redemption',
  'hedge_performance_fee',
  'credit_interest_accrual',
  'credit_principal_payment',
  'infrastructure_cashflow',
  'fx_translation_adjustment',
];

export interface OperationalEventRequest {
  eventType: OperationalEventType;
  fundId: number;
  amount: string | number | Decimal;
  currency?: string;
  functionalCurrency?: string;
  exchangeRate?: string | number | Decimal;
  entryDate?: Date | string;
  reference?: string;
  description?: string;
  userId?: number;
  /**
   * Optional split of the amount. For credit_paydown: { principal, interest, fees }.
   * For capital_call: { phase: 'called' | 'received' } selects accrual vs cash settlement.
   */
  breakdown?: Record<string, any>;
  sourceId?: string | number;
  investorId?: number;
  metadata?: Record<string, any>;
}

interface StandardAccountDefinition {
  accountNumber: string;
  accountName: string;
  accountType: (typeof GL_ACCOUNT_TYPES)[number];
  category: (typeof GL_ACCOUNT_CATEGORIES)[number];
  normalBalance: 'debit' | 'credit';
  description: string;
}

/** Standard fund chart of accounts used by automated subledger postings. */
export const STANDARD_ACCOUNTS: Record<string, StandardAccountDefinition> = {
  CASH: { accountNumber: '1000', accountName: 'Cash', accountType: 'asset', category: 'current_assets', normalBalance: 'debit', description: 'Operating cash' },
  CAPITAL_CALL_RECEIVABLE: { accountNumber: '1100', accountName: 'Capital Call Receivable', accountType: 'asset', category: 'current_assets', normalBalance: 'debit', description: 'Capital called from LPs but not yet received' },
  CREDIT_FACILITY_PAYABLE: { accountNumber: '2100', accountName: 'Credit Facility Payable', accountType: 'liability', category: 'current_liabilities', normalBalance: 'credit', description: 'Outstanding principal on subscription / credit facilities' },
  PROPERTY_DEBT_PAYABLE: { accountNumber: '2150', accountName: 'Property Debt Payable', accountType: 'liability', category: 'non_current_liabilities', normalBalance: 'credit', description: 'Outstanding property-level / construction debt' },
  MANAGEMENT_FEE_PAYABLE: { accountNumber: '2200', accountName: 'Management Fee Payable', accountType: 'liability', category: 'current_liabilities', normalBalance: 'credit', description: 'Management fees accrued but unpaid' },
  PERFORMANCE_FEE_PAYABLE: { accountNumber: '2250', accountName: 'Performance Fee Payable', accountType: 'liability', category: 'current_liabilities', normalBalance: 'credit', description: 'Crystallized performance / incentive fees payable to the manager' },
  PARTNERS_CAPITAL_CONTRIBUTIONS: { accountNumber: '3000', accountName: 'Partners Capital - Contributions', accountType: 'equity', category: 'equity', normalBalance: 'credit', description: 'Cumulative LP/GP capital contributions' },
  PARTNERS_CAPITAL_DISTRIBUTIONS: { accountNumber: '3100', accountName: 'Partners Capital - Distributions', accountType: 'equity', category: 'equity', normalBalance: 'debit', description: 'Cumulative distributions to partners (contra-equity)' },
  CTA_EQUITY: { accountNumber: '3200', accountName: 'Cumulative Translation Adjustment', accountType: 'equity', category: 'equity', normalBalance: 'credit', description: 'Multi-currency foreign exchange translation reserve' },
  INTEREST_INCOME: { accountNumber: '4100', accountName: 'Interest Income', accountType: 'revenue', category: 'operating_revenue', normalBalance: 'credit', description: 'Private credit and cash interest income' },
  INFRASTRUCTURE_REVENUE: { accountNumber: '4300', accountName: 'Infrastructure Operating Revenue', accountType: 'revenue', category: 'operating_revenue', normalBalance: 'credit', description: 'Infrastructure asset cash distributions and operating revenue' },
  MANAGEMENT_FEE_EXPENSE: { accountNumber: '5100', accountName: 'Management Fee Expense', accountType: 'expense', category: 'operating_expenses', normalBalance: 'debit', description: 'Management fees charged to the fund' },
  PERFORMANCE_FEE_EXPENSE: { accountNumber: '5150', accountName: 'Performance Fee Expense', accountType: 'expense', category: 'operating_expenses', normalBalance: 'debit', description: 'Performance / incentive fees charged to the fund' },
  INTEREST_EXPENSE: { accountNumber: '5200', accountName: 'Interest and Financing Expense', accountType: 'expense', category: 'non_operating_expenses', normalBalance: 'debit', description: 'Credit facility interest and fees' },
  // Period-end remeasurement of foreign-currency monetary items (P&L). CTA 3200 stays translation-only.
  UNREALIZED_FX_GAIN: { accountNumber: '4900', accountName: 'Unrealized FX Gain', accountType: 'revenue', category: 'non_operating_revenue', normalBalance: 'credit', description: 'Unrealized gain on remeasurement of foreign-currency monetary items' },
  UNREALIZED_FX_LOSS: { accountNumber: '5900', accountName: 'Unrealized FX Loss', accountType: 'expense', category: 'non_operating_expenses', normalBalance: 'debit', description: 'Unrealized loss on remeasurement of foreign-currency monetary items' },
};

type StandardAccountKey = keyof typeof STANDARD_ACCOUNTS;

export interface JournalEntryRequest {
  entryDate: Date;
  description: string;
  reference?: string;
  sourceType: 'manual' | 'automated' | 'import' | 'closing' | 'adjustment';
  sourceId?: string;
  fundId?: number;
  currency?: string;
  functionalCurrency?: string;
  exchangeRate?: string | number | Decimal;
  lineItems: JournalEntryLineItemRequest[];
  metadata?: Record<string, any>;
}

export interface JournalEntryLineItemRequest {
  glAccountId: number;
  debitAmount?: string | number | Decimal;
  creditAmount?: string | number | Decimal;
  description?: string;
  reference?: string;
  fundId?: number;
  investorId?: number;
  investmentId?: number;
  metadata?: Record<string, any>;
}

export interface AutoJournalEntryRequest {
  sourceSystem: string;
  sourceType: string;
  sourceSubType?: string;
  sourceId: string;
  sourceData: Record<string, any>;
  entryDate: Date;
  description: string;
  reference?: string;
  fundId?: number;
  metadata?: Record<string, any>;
}

export interface GLAccountRequest {
  accountNumber: string;
  accountName: string;
  accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  category: string;
  normalBalance?: 'debit' | 'credit';
  fundId?: number | null;
  subCategory?: string;
  parentAccountId?: number;
  requiresSubAccount?: boolean;
  allowsDirectPosting?: boolean;
  description?: string;
  metadata?: Record<string, any>;
}

export interface GLAccountFilters {
  fundId?: number;
  includeInactive?: boolean;
  accountType?: string;
  category?: string;
  /** When true with fundId, only accounts scoped to that fund (excludes the shared CoA). */
  fundOnly?: boolean;
}

export interface TrialBalanceOptions {
  asOfDate: Date;
  fundId?: number;
  includeInactive?: boolean;
  accountType?: string;
  category?: string;
}

export interface JournalEntryFilters {
  fundId?: number;
  status?: 'draft' | 'posted' | 'reversed';
  sourceType?: string;
  startDate?: Date;
  endDate?: Date;
  search?: string;
  page?: number;
  limit?: number;
}

export interface TrialBalanceAccount {
  accountId: number;
  accountNumber: string;
  accountName: string;
  accountType: string;
  category: string;
  normalBalance: 'debit' | 'credit';
  debitBalance: string;
  creditBalance: string;
  netBalance: string;
}

export interface GLAccountBalance {
  accountId: number;
  accountNumber: string;
  accountName: string;
  debitTotal: string;
  creditTotal: string;
  balance: string;
  balanceType: 'debit' | 'credit';
}

export class GeneralLedgerService {
  
  // System user ID for automated operations
  static readonly SYSTEM_USER_ID = 1;
  
  /**
   * Create a new GL account
   */
  async createGLAccount(request: GLAccountRequest, _createdBy: number, transaction?: Transaction): Promise<GLAccount> {
    // Validate enum fields before touching the DB so a bad value is a clean 400
    // rather than a Postgres enum error that aborts the surrounding transaction.
    GeneralLedgerService.validateGLAccountRequest(request);

    // Validate account number uniqueness
    const existingAccount = await GLAccount.findOne({
      where: { accountNumber: request.accountNumber },
      transaction,
    });

    if (existingAccount) {
      throw new AppError(`Account number ${request.accountNumber} already exists`, 409);
    }

    // Validate parent account if specified
    if (request.parentAccountId) {
      const parentAccount = await GLAccount.findByPk(request.parentAccountId, { transaction });
      if (!parentAccount) {
        throw new AppError('Parent account not found', 400);
      }
      if (!parentAccount.isActive) {
        throw new AppError('Parent account is not active', 400);
      }
    }

    // Use an explicit (validated) normal balance, otherwise derive it from the account type.
    const normalBalance = request.normalBalance || this.getNormalBalance(request.accountType);

    const glAccount = await GLAccount.create({
      accountNumber: request.accountNumber,
      accountName: request.accountName,
      accountType: request.accountType,
      category: request.category as any,
      subCategory: request.subCategory,
      parentAccountId: request.parentAccountId,
      fundId: request.fundId ?? null,
      isActive: true,
      requiresSubAccount: request.requiresSubAccount || false,
      allowsDirectPosting: request.allowsDirectPosting !== false,
      normalBalance,
      description: request.description,
      metadata: request.metadata,
    }, { transaction });

    return glAccount;
  }

  /**
   * Create a manual journal entry
   */
  async createJournalEntry(request: JournalEntryRequest, createdBy: number, transaction?: Transaction): Promise<JournalEntry> {
    const t = transaction || await sequelize.transaction();

    try {
      if (!Array.isArray(request.lineItems) || request.lineItems.length === 0) {
        throw new AppError('Journal entry must have at least one line item', 400);
      }
      // Validate line items
      await this.validateJournalEntryLineItems(request.lineItems, t);

      // Calculate totals
      const { totalDebit, totalCredit } = this.calculateJournalEntryTotals(request.lineItems);

      // Check if balanced
      if (!totalDebit.equals(totalCredit)) {
        throw new Error(`Journal entry is not balanced. Debits: ${totalDebit.toString()}, Credits: ${totalCredit.toString()}`);
      }

      const currency = String(request.currency || 'USD').trim().toUpperCase();
      const functionalCurrency = String(request.functionalCurrency || currency).trim().toUpperCase();
      let exchangeRate = new Decimal(1);
      if (request.exchangeRate !== undefined && request.exchangeRate !== null && request.exchangeRate !== '') {
        exchangeRate = new Decimal(request.exchangeRate);
        if (!exchangeRate.isFinite() || exchangeRate.lte(0)) {
          throw new AppError('exchangeRate must be a positive finite number', 400);
        }
      }

      // Generate entry number. The model helper only uses the last 6 digits of Date.now(),
      // so add a random suffix: automated flows can post several entries in the same millisecond.
      const entryNumber = `${JournalEntry.generateEntryNumber(new Date(request.entryDate))}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

      // Create journal entry
      const journalEntry = await JournalEntry.create({
        entryNumber,
        entryDate: request.entryDate,
        description: request.description,
        reference: request.reference,
        sourceType: request.sourceType,
        sourceId: request.sourceId,
        status: 'draft',
        totalDebitAmount: totalDebit.toString(),
        totalCreditAmount: totalCredit.toString(),
        currency,
        functionalCurrency,
        exchangeRate: exchangeRate.toFixed(8),
        fundId: request.fundId,
        createdBy,
        metadata: request.metadata,
      }, { transaction: t });

      // Create line items
      for (let i = 0; i < request.lineItems.length; i++) {
        const lineItem = request.lineItems[i];
        const debitDec = new Decimal(lineItem.debitAmount?.toString() || '0');
        const creditDec = new Decimal(lineItem.creditAmount?.toString() || '0');
        await JournalEntryLineItem.create({
          journalEntryId: journalEntry.id,
          lineNumber: i + 1,
          glAccountId: lineItem.glAccountId,
          debitAmount: debitDec.toString(),
          creditAmount: creditDec.toString(),
          functionalDebitAmount: debitDec.times(exchangeRate).toDecimalPlaces(4).toFixed(4),
          functionalCreditAmount: creditDec.times(exchangeRate).toDecimalPlaces(4).toFixed(4),
          description: lineItem.description,
          reference: lineItem.reference,
          fundId: lineItem.fundId,
          investorId: lineItem.investorId,
          investmentId: lineItem.investmentId,
          metadata: lineItem.metadata,
        }, { transaction: t });
      }

      // Read back inside the transaction: the new rows are not visible to other connections until commit.
      const created = await this.getJournalEntryById(journalEntry.id, t);

      if (!transaction) {
        await t.commit();
      }

      return created;
    } catch (error) {
      if (!transaction) {
        await t.rollback();
      }
      throw error;
    }
  }

  /**
   * Create automated journal entry from system transaction
   */
  async createAutomatedJournalEntry(
    request: AutoJournalEntryRequest,
    transaction?: Transaction,
    options: { autoPost?: boolean } = {},
  ): Promise<JournalEntry> {
    const t = transaction || await sequelize.transaction();

    try {
      // Find applicable mappings
      const mappings = await this.findApplicableMappings(
        request.sourceSystem,
        request.sourceType,
        request.sourceSubType,
        request.sourceData,
        request.fundId,
        t
      );

      if (mappings.length === 0) {
        throw new Error(`No GL account mappings found for ${request.sourceSystem}:${request.sourceType}`);
      }

      // Generate line items from mappings
      const lineItems = await this.generateLineItemsFromMappings(mappings, request.sourceData);

      // Create journal entry
      const journalEntryRequest: JournalEntryRequest = {
        entryDate: request.entryDate,
        description: request.description,
        reference: request.reference,
        sourceType: 'automated',
        sourceId: request.sourceId,
        fundId: request.fundId,
        lineItems,
        metadata: {
          ...request.metadata,
          sourceSystem: request.sourceSystem,
          sourceType: request.sourceType,
          sourceSubType: request.sourceSubType,
          autoGenerated: true,
        },
      };

      const journalEntry = await this.createJournalEntry(journalEntryRequest, GeneralLedgerService.SYSTEM_USER_ID, t);

      // Auto-post if configured
      // autoPost: false leaves a draft (a maker-checker gate then decides who posts it).
      if (options.autoPost !== false && this.shouldAutoPost(request.sourceSystem, request.sourceType)) {
        await this.postJournalEntry(journalEntry.id, GeneralLedgerService.SYSTEM_USER_ID, t);
      }

      if (!transaction) {
        await t.commit();
      }

      return journalEntry;
    } catch (error) {
      if (!transaction) {
        await t.rollback();
      }
      throw error;
    }
  }

  /**
   * Post a journal entry
   */
  async postJournalEntry(journalEntryId: number, postedBy: number, transaction?: Transaction): Promise<JournalEntry> {
    const t = transaction || await sequelize.transaction();

    try {
      const journalEntry = await JournalEntry.findByPk(journalEntryId, {
        include: [{ model: JournalEntryLineItem, as: 'lineItems' }],
        transaction: t,
      });

      if (!journalEntry) {
        throw new Error('Journal entry not found');
      }

      if (!journalEntry.canPost()) {
        throw new Error('Journal entry cannot be posted');
      }

      // Update status
      await journalEntry.update({
        status: 'posted',
        postedBy,
        postedAt: new Date(),
      }, { transaction: t });

      const posted = await this.getJournalEntryById(journalEntryId, t);

      if (!transaction) {
        await t.commit();
      }

      return posted;
    } catch (error) {
      if (!transaction) {
        await t.rollback();
      }
      throw error;
    }
  }

  /**
   * Reverse a journal entry
   */
  async reverseJournalEntry(
    journalEntryId: number,
    reversalReason: string,
    reversedBy: number,
    transaction?: Transaction,
    options?: { entryDate?: Date }
  ): Promise<JournalEntry> {
    const t = transaction || await sequelize.transaction();

    try {
      const originalEntry = await JournalEntry.findByPk(journalEntryId, {
        include: [{ model: JournalEntryLineItem, as: 'lineItems' }],
        transaction: t,
      });

      if (!originalEntry) {
        throw new Error('Original journal entry not found');
      }

      if (!originalEntry.canReverse()) {
        throw new Error('Journal entry cannot be reversed');
      }

      // Create reversal entry with opposite amounts
      const reversalLineItems: JournalEntryLineItemRequest[] = originalEntry.lineItems!.map(lineItem => ({
        glAccountId: lineItem.glAccountId,
        debitAmount: lineItem.creditAmount, // Swap debit and credit
        creditAmount: lineItem.debitAmount,
        description: `Reversal: ${lineItem.description || originalEntry.description}`,
        reference: lineItem.reference,
        fundId: lineItem.fundId,
        investorId: lineItem.investorId,
        investmentId: lineItem.investmentId,
        metadata: {
          ...lineItem.metadata,
          reversalOf: lineItem.id,
        },
      }));

      const reversalRequest: JournalEntryRequest = {
        entryDate: options?.entryDate || new Date(),
        description: `Reversal of ${originalEntry.entryNumber}: ${reversalReason}`,
        reference: originalEntry.reference,
        sourceType: 'adjustment',
        sourceId: originalEntry.sourceId,
        fundId: originalEntry.fundId,
        // Reverse at the original rate so functional amounts net to zero.
        currency: originalEntry.currency,
        functionalCurrency: originalEntry.functionalCurrency,
        exchangeRate: originalEntry.exchangeRate,
        lineItems: reversalLineItems,
        metadata: {
          ...originalEntry.metadata,
          reversalOf: originalEntry.id,
          reversalReason,
        },
      };

      const reversalEntry = await this.createJournalEntry(reversalRequest, reversedBy, t);

      // Auto-post the reversal entry
      const postedReversal = await this.postJournalEntry(reversalEntry.id, reversedBy, t);

      // Update original entry
      await originalEntry.update({
        status: 'reversed',
        reversalId: reversalEntry.id,
        reversedBy: reversedBy,
        reversedAt: new Date(),
        reversalReason,
      }, { transaction: t });

      if (!transaction) {
        await t.commit();
      }

      return postedReversal;
    } catch (error) {
      if (!transaction) {
        await t.rollback();
      }
      throw error;
    }
  }

  /**
   * Get trial balance
   */
  async getTrialBalance(options: TrialBalanceOptions): Promise<TrialBalanceAccount[]> {
    if (options.accountType && !(GL_ACCOUNT_TYPES as readonly string[]).includes(options.accountType)) {
      throw new AppError(`Invalid accountType "${options.accountType}". Allowed: ${GL_ACCOUNT_TYPES.join(', ')}`, 400);
    }
    if (options.category && !(GL_ACCOUNT_CATEGORIES as readonly string[]).includes(options.category)) {
      throw new AppError(`Invalid category "${options.category}". Allowed: ${GL_ACCOUNT_CATEGORIES.join(', ')}`, 400);
    }
    const fundId = options.fundId !== undefined && options.fundId !== null && Number.isInteger(Number(options.fundId))
      ? Number(options.fundId)
      : undefined;

    // Fund scoping: an activity line belongs to the fund when the line or its entry is tagged with it.
    // The account list is the shared CoA plus any accounts scoped to the fund.
    // A reversed entry still counts: its posted reversal entry (dated when reversed) offsets it.
    const lineFilter = fundId !== undefined ? 'AND (jel.fund_id = :fundId OR je.fund_id = :fundId)' : '';
    const accountFilters: string[] = [];
    if (!options.includeInactive) accountFilters.push('gl.is_active = true');
    if (options.accountType) accountFilters.push('gl.account_type = :accountType');
    if (options.category) accountFilters.push('gl.category = :category');
    if (fundId !== undefined) accountFilters.push('(gl.fund_id IS NULL OR gl.fund_id = :fundId)');
    const accountWhere = accountFilters.length ? `WHERE ${accountFilters.join(' AND ')}` : '';

    const query = `
      WITH account_balances AS (
        SELECT
          gl.id as account_id,
          gl.account_number as account_number,
          gl.account_name as account_name,
          gl.account_type as account_type,
          gl.category,
          gl.normal_balance as normal_balance,
          COALESCE(SUM(
            CASE WHEN je.status IN ('posted', 'reversed') AND je.entry_date <= :asOfDate ${lineFilter}
            THEN CAST(jel.debit_amount AS DECIMAL(20,4))
            ELSE 0 END
          ), 0) as total_debits,
          COALESCE(SUM(
            CASE WHEN je.status IN ('posted', 'reversed') AND je.entry_date <= :asOfDate ${lineFilter}
            THEN CAST(jel.credit_amount AS DECIMAL(20,4))
            ELSE 0 END
          ), 0) as total_credits
        FROM "GLAccounts" gl
        LEFT JOIN "JournalEntryLineItems" jel ON gl.id = jel.gl_account_id
        LEFT JOIN "JournalEntries" je ON jel.journal_entry_id = je.id
        ${accountWhere}
        GROUP BY gl.id, gl.account_number, gl.account_name, gl.account_type, gl.category, gl.normal_balance
      )
      SELECT
        account_id,
        account_number,
        account_name,
        account_type,
        category,
        normal_balance,
        total_debits,
        total_credits
      FROM account_balances
      WHERE total_debits > 0 OR total_credits > 0
      ORDER BY account_number
    `;

    const results = await sequelize.query(query, {
      type: QueryTypes.SELECT,
      replacements: {
        asOfDate: options.asOfDate,
        fundId: fundId ?? null,
        accountType: options.accountType ?? null,
        category: options.category ?? null,
      },
    }) as any[];

    return results.map(row => {
      // Net balance = debits - credits. A positive net sits in the debit column and a negative
      // net in the credit column, regardless of the account's normal balance, so an abnormal
      // balance is shown on the opposite side and total debits always equal total credits.
      const net = new Decimal(row.total_debits || 0).minus(new Decimal(row.total_credits || 0));
      return {
        accountId: row.account_id,
        accountNumber: row.account_number,
        accountName: row.account_name,
        accountType: row.account_type,
        category: row.category,
        normalBalance: row.normal_balance,
        debitBalance: net.gt(0) ? net.toFixed(2) : '0.00',
        creditBalance: net.lt(0) ? net.abs().toFixed(2) : '0.00',
        netBalance: net.toFixed(2),
      };
    });
  }

  /**
   * List chart-of-accounts entries: the shared (global) CoA plus, when fundId is given,
   * that fund's own accounts.
   */
  async getAccounts(filters: GLAccountFilters = {}): Promise<GLAccount[]> {
    if (filters.accountType && !(GL_ACCOUNT_TYPES as readonly string[]).includes(filters.accountType)) {
      throw new AppError(`Invalid accountType "${filters.accountType}". Allowed: ${GL_ACCOUNT_TYPES.join(', ')}`, 400);
    }
    if (filters.category && !(GL_ACCOUNT_CATEGORIES as readonly string[]).includes(filters.category)) {
      throw new AppError(`Invalid category "${filters.category}". Allowed: ${GL_ACCOUNT_CATEGORIES.join(', ')}`, 400);
    }
    const where: any = {};
    if (!filters.includeInactive) where.isActive = true;
    if (filters.accountType) where.accountType = filters.accountType;
    if (filters.category) where.category = filters.category;
    if (filters.fundId !== undefined && filters.fundId !== null) {
      if (!Number.isInteger(Number(filters.fundId))) {
        throw new AppError('Invalid fundId', 400);
      }
      where[Op.or] = filters.fundOnly
        ? [{ fundId: Number(filters.fundId) }]
        : [{ fundId: null }, { fundId: Number(filters.fundId) }];
    }

    return GLAccount.findAll({
      where,
      include: [
        { model: GLAccount, as: 'parent' },
        { model: GLAccount, as: 'children' },
      ],
      order: [['accountNumber', 'ASC']],
    });
  }

  /**
   * Validate the enum-valued fields of a GL account request. Throws AppError(400).
   */
  static validateGLAccountRequest(request: Partial<GLAccountRequest>): void {
    const missing = (['accountNumber', 'accountName', 'accountType', 'category'] as const)
      .filter(field => request[field] === undefined || request[field] === null || String(request[field]).trim() === '');
    if (missing.length > 0) {
      throw new AppError(`Missing required field(s): ${missing.join(', ')}`, 400);
    }
    if (!(GL_ACCOUNT_TYPES as readonly string[]).includes(String(request.accountType))) {
      throw new AppError(`Invalid accountType "${request.accountType}". Allowed: ${GL_ACCOUNT_TYPES.join(', ')}`, 400);
    }
    if (!(GL_ACCOUNT_CATEGORIES as readonly string[]).includes(String(request.category))) {
      throw new AppError(`Invalid category "${request.category}". Allowed: ${GL_ACCOUNT_CATEGORIES.join(', ')}`, 400);
    }
    if (request.normalBalance !== undefined && request.normalBalance !== null
      && !(GL_NORMAL_BALANCES as readonly string[]).includes(String(request.normalBalance))) {
      throw new AppError(`Invalid normalBalance "${request.normalBalance}". Allowed: ${GL_NORMAL_BALANCES.join(', ')}`, 400);
    }
    if (request.fundId !== undefined && request.fundId !== null && !Number.isInteger(Number(request.fundId))) {
      throw new AppError('Invalid fundId', 400);
    }
    if (String(request.accountNumber).length > 20) {
      throw new AppError('accountNumber must be at most 20 characters', 400);
    }
  }

  /**
   * Make sure the standard accounts used by automated postings exist.
   *
   * GLAccount.accountNumber is unique across the whole table, so the standard accounts are
   * kept in the shared CoA (fundId = null) and reused by every fund. Fund separation for the
   * trial balance comes from the fundId tagged on each JournalEntry and line item.
   * The fundId argument is accepted for API symmetry and future per-fund numbering.
   */
  async ensureDefaultAccounts(_fundId?: number, transaction?: Transaction): Promise<Record<StandardAccountKey, GLAccount>> {
    const result = {} as Record<StandardAccountKey, GLAccount>;
    for (const [key, def] of Object.entries(STANDARD_ACCOUNTS) as [StandardAccountKey, StandardAccountDefinition][]) {
      let account = await GLAccount.findOne({ where: { accountNumber: def.accountNumber }, transaction });
      if (!account) {
        [account] = await GLAccount.findOrCreate({
          where: { accountNumber: def.accountNumber },
          defaults: {
            accountNumber: def.accountNumber,
            accountName: def.accountName,
            accountType: def.accountType,
            category: def.category,
            normalBalance: def.normalBalance,
            fundId: null,
            isActive: true,
            requiresSubAccount: false,
            allowsDirectPosting: true,
            description: def.description,
            metadata: { systemAccount: true, standardKey: key },
          },
          transaction,
        });
      }
      result[key] = account;
    }
    return result;
  }

  /**
   * Post a balanced, automated journal entry for a subledger event
   * (capital call, distribution, management fee, credit drawdown / paydown).
   */
  async postOperationalEvent(request: OperationalEventRequest, transaction?: Transaction): Promise<JournalEntry> {
    if (!OPERATIONAL_EVENT_TYPES.includes(request.eventType)) {
      throw new AppError(`Unsupported operational event type "${request.eventType}"`, 400);
    }
    if (!request.fundId || !Number.isInteger(Number(request.fundId))) {
      throw new AppError('fundId is required to post an operational event', 400);
    }
    let amount: Decimal;
    try {
      amount = new Decimal(request.amount as any);
    } catch {
      throw new AppError(`Invalid amount "${request.amount}"`, 400);
    }
    if (!amount.isFinite() || amount.lte(0)) {
      throw new AppError('Operational event amount must be greater than zero', 400);
    }
    amount = amount.toDecimalPlaces(4);
    const fundId = Number(request.fundId);
    const entryDate = request.entryDate ? new Date(request.entryDate) : new Date();
    if (isNaN(entryDate.getTime())) {
      throw new AppError('Invalid entryDate', 400);
    }

    const t = transaction || await sequelize.transaction();
    try {
      const userId = await this.resolvePostingUserId(request.userId, t);
      const accounts = await this.ensureDefaultAccounts(fundId, t);
      const lines = this.buildOperationalLines(request, amount, accounts);

      const description = request.description || `Automated ${request.eventType.replace(/_/g, ' ')} posting`;
      const entry = await this.createJournalEntry({
        entryDate,
        description,
        reference: request.reference ? String(request.reference).slice(0, 100) : undefined,
        sourceType: 'automated',
        sourceId: request.sourceId !== undefined ? String(request.sourceId) : undefined,
        fundId,
        currency: request.currency,
        functionalCurrency: request.functionalCurrency,
        exchangeRate: request.exchangeRate,
        lineItems: lines.map(line => ({
          ...line,
          fundId,
          investorId: request.investorId,
          reference: request.reference ? String(request.reference).slice(0, 100) : undefined,
        })),
        metadata: {
          ...(request.metadata || {}),
          operationalEvent: request.eventType,
          breakdown: request.breakdown,
          autoGenerated: true,
        },
      }, userId, t);

      const posted = await this.postJournalEntry(entry.id, userId, t);

      if (!transaction) {
        await t.commit();
      }
      return posted;
    } catch (error) {
      if (!transaction) {
        await t.rollback();
      }
      throw error;
    }
  }

  /**
   * Best-effort GL posting for subledger flows. Runs inside a savepoint of the caller's
   * transaction (so a GL failure never aborts the business transaction), logs and
   * returns null on failure.
   */
  async safePostOperationalEvent(request: OperationalEventRequest, transaction?: Transaction): Promise<JournalEntry | null> {
    try {
      if (transaction) {
        // Passing `transaction` makes Sequelize open a SAVEPOINT inside the outer transaction.
        return await sequelize.transaction({ transaction }, (savepoint) =>
          this.postOperationalEvent(request, savepoint)
        );
      }
      return await this.postOperationalEvent(request);
    } catch (error) {
      logger.error('Automated GL posting failed', {
        eventType: request.eventType,
        fundId: request.fundId,
        reference: request.reference,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private buildOperationalLines(
    request: OperationalEventRequest,
    amount: Decimal,
    accounts: Record<StandardAccountKey, GLAccount>
  ): JournalEntryLineItemRequest[] {
    const dr = (account: GLAccount, value: Decimal, description: string): JournalEntryLineItemRequest =>
      ({ glAccountId: account.id, debitAmount: value.toFixed(4), creditAmount: '0', description });
    const cr = (account: GLAccount, value: Decimal, description: string): JournalEntryLineItemRequest =>
      ({ glAccountId: account.id, debitAmount: '0', creditAmount: value.toFixed(4), description });

    switch (request.eventType) {
      case 'capital_call': {
        const phase = request.breakdown?.phase === 'received' ? 'received' : 'called';
        if (phase === 'received') {
          return [
            dr(accounts.CASH, amount, 'Capital contribution received'),
            cr(accounts.CAPITAL_CALL_RECEIVABLE, amount, 'Capital call receivable settled'),
          ];
        }
        return [
          dr(accounts.CAPITAL_CALL_RECEIVABLE, amount, 'Capital called from partners'),
          cr(accounts.PARTNERS_CAPITAL_CONTRIBUTIONS, amount, 'Partners capital contributions'),
        ];
      }
      case 'distribution':
        return [
          dr(accounts.PARTNERS_CAPITAL_DISTRIBUTIONS, amount, 'Distribution to partners'),
          cr(accounts.CASH, amount, 'Cash paid for distribution'),
        ];
      case 'management_fee':
        return [
          dr(accounts.MANAGEMENT_FEE_EXPENSE, amount, 'Management fee expense'),
          cr(accounts.MANAGEMENT_FEE_PAYABLE, amount, 'Management fee payable'),
        ];
      case 'credit_drawdown':
        return [
          dr(accounts.CASH, amount, 'Credit facility drawdown proceeds'),
          cr(accounts.CREDIT_FACILITY_PAYABLE, amount, 'Credit facility principal outstanding'),
        ];
      case 'credit_paydown': {
        const toDec = (v: any) => {
          try { const d = new Decimal(v ?? 0); return d.isFinite() && d.gt(0) ? d : new Decimal(0); } catch { return new Decimal(0); }
        };
        const interest = toDec(request.breakdown?.interest).plus(toDec(request.breakdown?.fees)).toDecimalPlaces(4);
        // Principal is whatever is not interest/fees, so the entry always balances to `amount`.
        const principal = Decimal.max(amount.minus(interest), 0);
        const financing = amount.minus(principal);
        const lines: JournalEntryLineItemRequest[] = [];
        if (principal.gt(0)) lines.push(dr(accounts.CREDIT_FACILITY_PAYABLE, principal, 'Credit facility principal repaid'));
        if (financing.gt(0)) lines.push(dr(accounts.INTEREST_EXPENSE, financing, 'Credit facility interest and fees'));
        lines.push(cr(accounts.CASH, amount, 'Cash paid on credit facility'));
        return lines;
      }
      case 'property_debt_draw':
        return [
          dr(accounts.CASH, amount, 'Property debt draw proceeds'),
          cr(accounts.PROPERTY_DEBT_PAYABLE, amount, 'Property debt principal outstanding'),
        ];
      case 're_distribution':
        return [
          dr(accounts.PARTNERS_CAPITAL_DISTRIBUTIONS, amount, 'Real estate distribution to partners'),
          cr(accounts.CASH, amount, 'Cash paid for real estate distribution'),
        ];
      case 'hedge_subscription':
        return [
          dr(accounts.CASH, amount, 'Hedge fund subscription received'),
          cr(accounts.PARTNERS_CAPITAL_CONTRIBUTIONS, amount, 'Share class capital subscribed'),
        ];
      case 'hedge_redemption':
        return [
          dr(accounts.PARTNERS_CAPITAL_DISTRIBUTIONS, amount, 'Hedge fund redemption paid'),
          cr(accounts.CASH, amount, 'Cash paid for redemption'),
        ];
      case 'hedge_performance_fee':
        return [
          dr(accounts.PERFORMANCE_FEE_EXPENSE, amount, 'Performance fee crystallized'),
          cr(accounts.PERFORMANCE_FEE_PAYABLE, amount, 'Performance fee payable'),
        ];
      case 'credit_interest_accrual':
        return [
          dr(accounts.CAPITAL_CALL_RECEIVABLE, amount, 'Private credit interest accrued'),
          cr(accounts.INTEREST_INCOME, amount, 'Private credit interest income'),
        ];
      case 'credit_principal_payment':
        return [
          dr(accounts.CASH, amount, 'Private credit payment received'),
          cr(accounts.CAPITAL_CALL_RECEIVABLE, amount, 'Private credit loan principal/interest settled'),
        ];
      case 'infrastructure_cashflow':
        return [
          dr(accounts.CASH, amount, 'Infrastructure asset cash distribution received'),
          cr(accounts.INFRASTRUCTURE_REVENUE, amount, 'Infrastructure operating revenue'),
        ];
      case 'fx_translation_adjustment': {
        const isLoss = request.breakdown?.direction === 'loss';
        return isLoss
          ? [
              dr(accounts.CTA_EQUITY, amount, 'FX translation adjustment (loss)'),
              cr(accounts.CASH, amount, 'Cash remeasurement offset'),
            ]
          : [
              dr(accounts.CASH, amount, 'Cash remeasurement offset'),
              cr(accounts.CTA_EQUITY, amount, 'FX translation adjustment (gain)'),
            ];
      }
      default:
        throw new AppError(`Unsupported operational event type "${request.eventType}"`, 400);
    }
  }

  private async resolvePostingUserId(userId: number | undefined, transaction: Transaction): Promise<number> {
    if (userId && Number.isInteger(Number(userId))) {
      const user = await User.findByPk(Number(userId), { attributes: ['id'], transaction });
      if (user) return user.id;
    }
    const systemUser = await User.findByPk(GeneralLedgerService.SYSTEM_USER_ID, { attributes: ['id'], transaction });
    if (systemUser) return systemUser.id;
    const anyUser = await User.findOne({ attributes: ['id'], order: [['id', 'ASC']], transaction });
    if (!anyUser) {
      throw new Error('No user available to attribute the automated journal entry to');
    }
    return anyUser.id;
  }

  /**
   * Sum trial balance columns with Decimal precision
   */
  static sumTrialBalance(accounts: TrialBalanceAccount[]): { totalDebits: string; totalCredits: string; isBalanced: boolean } {
    const totalDebits = accounts.reduce((sum, a) => sum.plus(new Decimal(a.debitBalance || 0)), new Decimal(0));
    const totalCredits = accounts.reduce((sum, a) => sum.plus(new Decimal(a.creditBalance || 0)), new Decimal(0));
    return {
      totalDebits: totalDebits.toFixed(2),
      totalCredits: totalCredits.toFixed(2),
      isBalanced: totalDebits.equals(totalCredits),
    };
  }

  /**
   * List journal entries with optional filters and pagination
   */
  async getJournalEntries(filters: JournalEntryFilters = {}): Promise<{
    entries: JournalEntry[];
    pagination: { total: number; page: number; limit: number; totalPages: number };
  }> {
    const where: any = {};

    if (filters.fundId !== undefined && filters.fundId !== null && !Number.isNaN(Number(filters.fundId))) {
      where.fundId = Number(filters.fundId);
    }
    if (filters.status) {
      where.status = filters.status;
    }
    if (filters.sourceType) {
      where.sourceType = filters.sourceType;
    }
    if (filters.startDate || filters.endDate) {
      where.entryDate = {};
      if (filters.startDate) where.entryDate[Op.gte] = filters.startDate;
      if (filters.endDate) where.entryDate[Op.lte] = filters.endDate;
    }
    if (filters.search) {
      where[Op.or] = [
        { description: { [Op.iLike]: `%${filters.search}%` } },
        { reference: { [Op.iLike]: `%${filters.search}%` } },
        { entryNumber: { [Op.iLike]: `%${filters.search}%` } },
      ];
    }

    const limit = Math.min(Math.max(Number(filters.limit) || 50, 1), 500);
    const page = Math.max(Number(filters.page) || 1, 1);

    const { rows, count } = await JournalEntry.findAndCountAll({
      where,
      include: [
        {
          model: JournalEntryLineItem,
          as: 'lineItems',
          include: [{ model: GLAccount, as: 'glAccount' }],
        },
      ],
      order: [['entryDate', 'DESC'], ['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
      distinct: true,
    });

    return {
      entries: rows,
      pagination: {
        total: count,
        page,
        limit,
        totalPages: Math.ceil(count / limit),
      },
    };
  }

  /**
   * Get account balance for a specific account
   */
  async getAccountBalance(accountId: number, asOfDate: Date, fundId?: number): Promise<GLAccountBalance> {
    const query = `
      SELECT 
        gl.id as account_id,
        gl.account_number as account_number,
        gl.account_name as account_name,
        COALESCE(SUM(
          CASE WHEN je.status IN ('posted', 'reversed') AND je.entry_date <= :asOfDate
          ${fundId ? 'AND (jel.fund_id = :fundId OR je.fund_id = :fundId)' : ''}
          THEN CAST(jel.debit_amount AS DECIMAL(20,4))
          ELSE 0 END
        ), 0) as total_debits,
        COALESCE(SUM(
          CASE WHEN je.status IN ('posted', 'reversed') AND je.entry_date <= :asOfDate
          ${fundId ? 'AND (jel.fund_id = :fundId OR je.fund_id = :fundId)' : ''}
          THEN CAST(jel.credit_amount AS DECIMAL(20,4))
          ELSE 0 END
        ), 0) as total_credits
      FROM "GLAccounts" gl
      LEFT JOIN "JournalEntryLineItems" jel ON gl.id = jel.gl_account_id
      LEFT JOIN "JournalEntries" je ON jel.journal_entry_id = je.id
      WHERE gl.id = :accountId
      GROUP BY gl.id, gl.account_number, gl.account_name
    `;

    const results = await sequelize.query(query, {
      type: QueryTypes.SELECT,
      replacements: {
        accountId,
        asOfDate,
        fundId: fundId ?? null,
      },
    }) as any[];

    if (results.length === 0) {
      throw new Error('GL account not found');
    }

    const row = results[0];
    const debitTotal = new Decimal(row.total_debits || '0');
    const creditTotal = new Decimal(row.total_credits || '0');
    const balance = debitTotal.minus(creditTotal);

    return {
      accountId: row.account_id,
      accountNumber: row.account_number,
      accountName: row.account_name,
      debitTotal: debitTotal.toString(),
      creditTotal: creditTotal.toString(),
      balance: balance.abs().toString(),
      balanceType: balance.greaterThanOrEqualTo(0) ? 'debit' : 'credit',
    };
  }

  /**
   * Get journal entry by ID
   */
  async getJournalEntryById(journalEntryId: number, transaction?: Transaction): Promise<JournalEntry> {
    const journalEntry = await JournalEntry.findByPk(journalEntryId, {
      include: [
        {
          model: JournalEntryLineItem,
          as: 'lineItems',
          include: [{ model: GLAccount, as: 'glAccount' }],
        },
      ],
      transaction,
    });

    if (!journalEntry) {
      throw new Error('Journal entry not found');
    }

    return journalEntry;
  }

  /**
   * Private helper methods
   */

  private getNormalBalance(accountType: string): 'debit' | 'credit' {
    switch (accountType) {
      case 'asset':
      case 'expense':
        return 'debit';
      case 'liability':
      case 'equity':
      case 'revenue':
        return 'credit';
      default:
        throw new AppError(`Unknown account type: ${accountType}`, 400);
    }
  }

  private async validateJournalEntryLineItems(lineItems: JournalEntryLineItemRequest[], transaction: Transaction): Promise<void> {
    for (const lineItem of lineItems) {
      // Validate GL account exists and can accept postings
      const glAccount = await GLAccount.findByPk(lineItem.glAccountId, { transaction });
      if (!glAccount) {
        throw new Error(`GL account ${lineItem.glAccountId} not found`);
      }
      if (!glAccount.canPostDirectly()) {
        throw new Error(`GL account ${glAccount.accountName} does not allow direct posting`);
      }

      // Validate amounts
      const debitAmount = new Decimal(lineItem.debitAmount || '0');
      const creditAmount = new Decimal(lineItem.creditAmount || '0');

      if (debitAmount.lessThan(0) || creditAmount.lessThan(0)) {
        throw new Error('Debit and credit amounts must be non-negative');
      }

      if (debitAmount.equals(0) && creditAmount.equals(0)) {
        throw new Error('Line item must have either debit or credit amount');
      }

      if (debitAmount.greaterThan(0) && creditAmount.greaterThan(0)) {
        throw new Error('Line item cannot have both debit and credit amounts');
      }
    }
  }

  private calculateJournalEntryTotals(lineItems: JournalEntryLineItemRequest[]): { totalDebit: Decimal; totalCredit: Decimal } {
    let totalDebit = new Decimal(0);
    let totalCredit = new Decimal(0);

    for (const lineItem of lineItems) {
      totalDebit = totalDebit.plus(lineItem.debitAmount || '0');
      totalCredit = totalCredit.plus(lineItem.creditAmount || '0');
    }

    return { totalDebit, totalCredit };
  }

  private async findApplicableMappings(
    sourceSystem: string,
    sourceType: string,
    sourceSubType: string | undefined,
    sourceData: Record<string, any>,
    fundId: number | undefined,
    transaction: Transaction
  ): Promise<GLAccountMapping[]> {
    const whereClause: any = {
      sourceSystem,
      sourceType,
      isActive: true,
    };

    if (sourceSubType) {
      whereClause.sourceSubType = sourceSubType;
    }

    if (fundId) {
      whereClause[Op.or] = [
        { fundId },
        { fundId: null },
      ];
    }

    const mappings = await GLAccountMapping.findAll({
      where: whereClause,
      include: [
        { model: GLAccount, as: 'glAccount' },
        { model: GLAccount, as: 'debitAccount' },
        { model: GLAccount, as: 'creditAccount' },
      ],
      order: [['priority', 'ASC']],
      transaction,
    });

    // Filter by conditions
    return mappings.filter(mapping => mapping.matchesConditions(sourceData));
  }

  private async generateLineItemsFromMappings(
    mappings: GLAccountMapping[],
    sourceData: Record<string, any>
  ): Promise<JournalEntryLineItemRequest[]> {
    const lineItems: JournalEntryLineItemRequest[] = [];

    for (const mapping of mappings) {
      // Extract amount from source data
      const amount = this.extractAmountFromSourceData(sourceData, mapping);
      
      if (amount.greaterThan(0)) {
        // Create debit line item
        if (mapping.debitAccountId) {
          lineItems.push({
            glAccountId: mapping.debitAccountId,
            debitAmount: amount.toString(),
            creditAmount: '0',
            description: mapping.description || 'Automated entry',
            metadata: { mappingId: mapping.id },
          });
        }

        // Create credit line item
        if (mapping.creditAccountId) {
          lineItems.push({
            glAccountId: mapping.creditAccountId,
            debitAmount: '0',
            creditAmount: amount.toString(),
            description: mapping.description || 'Automated entry',
            metadata: { mappingId: mapping.id },
          });
        }

        // If only one account specified, determine side based on account type
        if (!mapping.debitAccountId && !mapping.creditAccountId) {
          const side = this.determineTransactionSide(mapping.glAccount!, sourceData);
          lineItems.push({
            glAccountId: mapping.glAccountId,
            debitAmount: side === 'debit' ? amount.toString() : '0',
            creditAmount: side === 'credit' ? amount.toString() : '0',
            description: mapping.description || 'Automated entry',
            metadata: { mappingId: mapping.id },
          });
        }
      }
    }

    return lineItems;
  }

  private extractAmountFromSourceData(sourceData: Record<string, any>, mapping: GLAccountMapping): Decimal {
    // This would be more sophisticated in practice, extracting amounts based on mapping configuration
    const amountField = mapping.metadata?.amountField || 'amount';
    return new Decimal(sourceData[amountField] || '0');
  }

  private determineTransactionSide(glAccount: GLAccount, sourceData: Record<string, any>): 'debit' | 'credit' {
    // Determine based on account type and transaction nature
    // This is a simplified implementation
    const transactionType = sourceData.transactionType || 'normal';
    
    if (transactionType === 'normal') {
      return glAccount.normalBalance;
    } else {
      return glAccount.normalBalance === 'debit' ? 'credit' : 'debit';
    }
  }

  shouldAutoPost(_sourceSystem: string, sourceType: string): boolean {
    // Configuration would determine which automated entries should be auto-posted
    const autoPostTypes = ['capital_activity', 'fee', 'distribution'];
    return autoPostTypes.includes(sourceType);
  }
}