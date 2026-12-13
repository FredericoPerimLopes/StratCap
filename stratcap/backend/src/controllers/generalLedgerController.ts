import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { Op, Transaction } from 'sequelize';
import { GeneralLedgerService, JournalEntryRequest, AutoJournalEntryRequest, GLAccountRequest, TrialBalanceOptions, JournalEntryFilters } from '../services/GeneralLedgerService';
import sequelize from '../db/database';
import { AppError } from '../middleware/errorHandler';
import { holdForApproval } from '../services/governance/gate';
import { approvalService } from '../services/governance';
import { journalEntryInput } from '../services/governance/builtInActions';

/** Map an error to its HTTP status: AppError carries one, anything else is a 400. */
const errorStatus = (error: unknown): number =>
  error instanceof AppError ? error.statusCode : 400;

const parseOptionalFundId = (raw: unknown): number | undefined | null => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

export class GeneralLedgerController {
  private generalLedgerService: GeneralLedgerService;

  constructor() {
    this.generalLedgerService = new GeneralLedgerService();
  }

  /**
   * Create a new GL account
   */
  createGLAccount = async (req: AuthRequest, res: Response): Promise<void> => {
    const request: GLAccountRequest = {
      accountNumber: req.body.accountNumber,
      accountName: req.body.accountName,
      accountType: req.body.accountType,
      category: req.body.category,
      normalBalance: req.body.normalBalance,
      fundId: req.body.fundId === undefined || req.body.fundId === null || req.body.fundId === '' ? null : req.body.fundId,
      subCategory: req.body.subCategory,
      parentAccountId: req.body.parentAccountId,
      requiresSubAccount: req.body.requiresSubAccount,
      allowsDirectPosting: req.body.allowsDirectPosting,
      description: req.body.description,
      metadata: req.body.metadata,
    };

    // Validate enums before opening a transaction: an invalid enum value sent to Postgres
    // would otherwise surface as "current transaction is aborted".
    try {
      GeneralLedgerService.validateGLAccountRequest(request);
      if (request.fundId !== null && request.fundId !== undefined) request.fundId = Number(request.fundId);
    } catch (error) {
      res.status(errorStatus(error)).json({
        success: false,
        message: error instanceof Error ? error.message : 'Invalid GL account',
      });
      return;
    }

    const transaction: Transaction = await sequelize.transaction();

    try {
      const glAccount = await this.generalLedgerService.createGLAccount(
        request,
        req.user?.id || 1,
        transaction
      );
      
      await transaction.commit();
      
      res.status(201).json({
        success: true,
        data: glAccount,
        message: 'GL account created successfully',
      });
    } catch (error) {
      await transaction.rollback();
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(errorStatus(error)).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Create a manual journal entry
   */
  createJournalEntry = async (req: AuthRequest, res: Response): Promise<void> => {
    const transaction: Transaction = await sequelize.transaction();
    
    try {
      const request: JournalEntryRequest = {
        entryDate: new Date(req.body.entryDate),
        description: req.body.description,
        reference: req.body.reference,
        sourceType: req.body.sourceType || 'manual',
        sourceId: req.body.sourceId,
        fundId: req.body.fundId,
        lineItems: req.body.lineItems,
        metadata: req.body.metadata,
      };

      const journalEntry = await this.generalLedgerService.createJournalEntry(
        request,
        req.user?.id || 1,
        transaction
      );
      
      await transaction.commit();
      
      res.status(201).json({
        success: true,
        data: journalEntry,
        message: 'Journal entry created successfully',
      });
    } catch (error) {
      await transaction.rollback();
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(errorStatus(error)).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Create automated journal entry
   */
  createAutomatedJournalEntry = async (req: AuthRequest, res: Response): Promise<void> => {
    // An auto-posting entry posts to the GL, so under the journal entry posting policy it is
    // created as a draft and its posting is held for a second user (202), like a manual post.
    let gated = false;
    try {
      gated = Boolean(req.user?.id)
        && this.generalLedgerService.shouldAutoPost(req.body?.sourceSystem, req.body?.sourceType)
        && Boolean((await approvalService.resolvePolicy('journal_entry_post'))?.enabled);
    } catch {
      res.status(503).json({ success: false, error: 'Approval policy check failed; the action was not performed' });
      return;
    }
    if (gated) {
      await this.createGatedAutomatedJournalEntry(req, res);
      return;
    }
    const transaction: Transaction = await sequelize.transaction();
    
    try {
      const request: AutoJournalEntryRequest = {
        sourceSystem: req.body.sourceSystem,
        sourceType: req.body.sourceType,
        sourceSubType: req.body.sourceSubType,
        sourceId: req.body.sourceId,
        sourceData: req.body.sourceData,
        entryDate: new Date(req.body.entryDate),
        description: req.body.description,
        reference: req.body.reference,
        fundId: req.body.fundId,
        metadata: req.body.metadata,
      };

      const journalEntry = await this.generalLedgerService.createAutomatedJournalEntry(
        request,
        transaction
      );
      
      await transaction.commit();
      
      res.status(201).json({
        success: true,
        data: journalEntry,
        message: 'Automated journal entry created successfully',
      });
    } catch (error) {
      await transaction.rollback();
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(errorStatus(error)).json({
        success: false,
        message,
      });
    }
  };

  private createGatedAutomatedJournalEntry = async (req: AuthRequest, res: Response): Promise<void> => {
    let draftId: number;
    try {
      const draft = await sequelize.transaction((t) => this.generalLedgerService.createAutomatedJournalEntry(
        { ...this.autoRequestFrom(req), entryDate: new Date(req.body.entryDate) },
        t,
        { autoPost: false },
      ));
      draftId = draft.id;
    } catch (error) {
      res.status(errorStatus(error)).json({ success: false, message: error instanceof Error ? error.message : 'An error occurred' });
      return;
    }
    if (await holdForApproval(req, res, 'journal_entry_post', () => journalEntryInput(draftId, 'post'))) return;
    // Under the policy threshold: post now, as the ungated path does.
    try {
      const journalEntry = await this.generalLedgerService.postJournalEntry(draftId, GeneralLedgerService.SYSTEM_USER_ID);
      res.status(201).json({ success: true, data: journalEntry, message: 'Automated journal entry created successfully' });
    } catch (error) {
      res.status(errorStatus(error)).json({ success: false, message: error instanceof Error ? error.message : 'An error occurred' });
    }
  };

  private autoRequestFrom = (req: AuthRequest): Omit<AutoJournalEntryRequest, 'entryDate'> => ({
    sourceSystem: req.body.sourceSystem,
    sourceType: req.body.sourceType,
    sourceSubType: req.body.sourceSubType,
    sourceId: req.body.sourceId,
    sourceData: req.body.sourceData,
    description: req.body.description,
    reference: req.body.reference,
    fundId: req.body.fundId,
    metadata: req.body.metadata,
  });

  /**
   * Post a journal entry
   */
  postJournalEntry = async (req: AuthRequest, res: Response): Promise<void> => {
    // Maker-checker: with the policy on, park the posting for a second user (202) instead.
    if (await holdForApproval(req, res, 'journal_entry_post', () => journalEntryInput(req.params.id, 'post'))) return;
    const transaction: Transaction = await sequelize.transaction();
    
    try {
      const journalEntryId = req.params.id;

      const journalEntry = await this.generalLedgerService.postJournalEntry(
        parseInt(journalEntryId),
        req.user?.id || 1,
        transaction
      );
      
      await transaction.commit();
      
      res.json({
        success: true,
        data: journalEntry,
        message: 'Journal entry posted successfully',
      });
    } catch (error) {
      await transaction.rollback();
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(errorStatus(error)).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Reverse a journal entry
   */
  reverseJournalEntry = async (req: AuthRequest, res: Response): Promise<void> => {
    if (await holdForApproval(req, res, 'journal_entry_reverse', () => journalEntryInput(req.params.id, 'reverse', req.body?.reversalReason))) return;
    const transaction: Transaction = await sequelize.transaction();
    
    try {
      const journalEntryId = req.params.id;
      const { reversalReason } = req.body;

      const reversalEntry = await this.generalLedgerService.reverseJournalEntry(
        parseInt(journalEntryId),
        reversalReason,
        req.user?.id || 1,
        transaction
      );
      
      await transaction.commit();
      
      res.json({
        success: true,
        data: reversalEntry,
        message: 'Journal entry reversed successfully',
      });
    } catch (error) {
      await transaction.rollback();
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(errorStatus(error)).json({
        success: false,
        message,
      });
    }
  };

  /**
   * List journal entries (GET /api/general-ledger/journal-entries)
   */
  getJournalEntries = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const parseDate = (value: unknown): Date | undefined => {
        if (!value) return undefined;
        const d = new Date(value as string);
        return isNaN(d.getTime()) ? undefined : d;
      };
      const validStatuses = ['draft', 'posted', 'reversed'];
      const status = req.query.status as string | undefined;
      if (status && !validStatuses.includes(status)) {
        res.status(400).json({ success: false, message: `Invalid status. Must be one of: ${validStatuses.join(', ')}` });
        return;
      }

      const filters: JournalEntryFilters = {
        fundId: req.query.fundId !== undefined && req.query.fundId !== '' ? Number(req.query.fundId) : undefined,
        status: status as JournalEntryFilters['status'],
        sourceType: req.query.sourceType as string | undefined,
        startDate: parseDate(req.query.startDate),
        endDate: parseDate(req.query.endDate),
        search: req.query.search as string | undefined,
        page: req.query.page ? Number(req.query.page) : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      };

      if (filters.fundId !== undefined && !Number.isInteger(filters.fundId)) {
        res.status(400).json({ success: false, message: 'Invalid fundId' });
        return;
      }

      const result = await this.generalLedgerService.getJournalEntries(filters);

      res.json({
        success: true,
        data: result.entries,
        pagination: result.pagination,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(500).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Get journal entry by ID
   */
  getJournalEntry = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const journalEntryId = req.params.id;
      const journalEntry = await this.generalLedgerService.getJournalEntryById(parseInt(journalEntryId));
      
      res.json({
        success: true,
        data: journalEntry,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(404).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Get trial balance
   */
  getTrialBalance = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const asOfDate = req.query.asOfDate ? new Date(req.query.asOfDate as string) : new Date();
      if (isNaN(asOfDate.getTime())) {
        res.status(400).json({ success: false, message: 'Invalid asOfDate' });
        return;
      }
      const fundId = parseOptionalFundId(req.query.fundId);
      if (fundId === null) {
        res.status(400).json({ success: false, message: 'Invalid fundId' });
        return;
      }
      const options: TrialBalanceOptions = {
        asOfDate,
        fundId,
        includeInactive: req.query.includeInactive === 'true',
        accountType: req.query.accountType as string,
        category: req.query.category as string,
      };

      const trialBalance = await this.generalLedgerService.getTrialBalance(options);
      const totals = GeneralLedgerService.sumTrialBalance(trialBalance);
      
      res.json({
        success: true,
        data: {
          asOfDate: options.asOfDate,
          fundId: options.fundId ?? null,
          accounts: trialBalance,
          totalDebits: totals.totalDebits,
          totalCredits: totals.totalCredits,
          isBalanced: totals.isBalanced,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(errorStatus(error)).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Get account balance
   */
  getAccountBalance = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const accountId = req.params.accountId;
      const asOfDate = new Date(req.query.asOfDate as string || new Date());
      const fundId = req.query.fundId as string;

      const balance = await this.generalLedgerService.getAccountBalance(
        parseInt(accountId),
        asOfDate,
        fundId ? parseInt(fundId) : undefined
      );
      
      res.json({
        success: true,
        data: balance,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(errorStatus(error)).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Get chart of accounts
   */
  getChartOfAccounts = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parseOptionalFundId(req.query.fundId);
      if (fundId === null) {
        res.status(400).json({ success: false, message: 'Invalid fundId' });
        return;
      }

      const accounts = await this.generalLedgerService.getAccounts({
        fundId,
        includeInactive: req.query.includeInactive === 'true',
        accountType: (req.query.accountType as string) || undefined,
        category: (req.query.category as string) || undefined,
        fundOnly: req.query.fundOnly === 'true',
      });

      res.json({
        success: true,
        data: accounts,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(errorStatus(error)).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Get account activity (journal entry line items for an account)
   */
  getAccountActivity = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const accountId = req.params.accountId;
      const startDate = req.query.startDate ? new Date(req.query.startDate as string) : null;
      const endDate = req.query.endDate ? new Date(req.query.endDate as string) : null;
      const fundId = req.query.fundId as string;
      const limit = parseInt(req.query.limit as string) || 50;
      const offset = parseInt(req.query.offset as string) || 0;

      const { JournalEntryLineItem } = await import('../models/JournalEntry');
      const { JournalEntry } = await import('../models/JournalEntry');
      const { GLAccount } = await import('../models/GLAccount');

      const whereClause: any = {
        glAccountId: accountId,
      };

      if (fundId) {
        whereClause.fundId = fundId;
      }

      const journalEntryWhere: any = {};
      if (startDate) {
        journalEntryWhere.entryDate = { ...journalEntryWhere.entryDate, [Op.gte]: startDate };
      }
      if (endDate) {
        journalEntryWhere.entryDate = { ...journalEntryWhere.entryDate, [Op.lte]: endDate };
      }

      const lineItems = await JournalEntryLineItem.findAndCountAll({
        where: whereClause,
        include: [
          {
            model: JournalEntry,
            as: 'journalEntry',
            where: journalEntryWhere,
            required: true,
          },
          {
            model: GLAccount,
            as: 'glAccount',
          },
        ],
        order: [['journalEntry', 'entryDate', 'DESC'], ['journalEntry', 'entryNumber', 'DESC']],
        limit,
        offset,
      });
      
      res.json({
        success: true,
        data: {
          lineItems: lineItems.rows,
          totalCount: lineItems.count,
          limit,
          offset,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(errorStatus(error)).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Get GL dashboard metrics
   */
  getDashboardMetrics = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = req.query.fundId as string;
      const asOfDate = new Date(req.query.asOfDate as string || new Date());

      // Get trial balance for calculations
      const trialBalance = await this.generalLedgerService.getTrialBalance({
        asOfDate,
        fundId: fundId ? parseInt(fundId) : undefined,
        includeInactive: false,
      });

      // Calculate key metrics from signed net balances (debit-normal: net, credit-normal: -net)
      const sumNet = (type: string, sign: 1 | -1) => trialBalance
        .filter(account => account.accountType === type)
        .reduce((sum, account) => sum + sign * parseFloat(account.netBalance || '0'), 0);

      const assets = sumNet('asset', 1);
      const liabilities = sumNet('liability', -1);
      const equity = sumNet('equity', -1);
      const revenue = sumNet('revenue', -1);
      const expenses = sumNet('expense', 1);

      const netIncome = revenue - expenses;

      // Get recent activity counts
      const { JournalEntry } = await import('../models/JournalEntry');
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

      const recentEntryCount = await JournalEntry.count({
        where: {
          createdAt: {
            [Op.gte]: thirtyDaysAgo,
          },
          ...(fundId && { fundId }),
        },
      });

      const pendingEntryCount = await JournalEntry.count({
        where: {
          status: 'draft',
          ...(fundId && { fundId }),
        },
      });

      res.json({
        success: true,
        data: {
          balanceSheet: {
            totalAssets: assets.toString(),
            totalLiabilities: liabilities.toString(),
            totalEquity: equity.toString(),
            balanceCheck: (assets - liabilities - equity).toString(),
          },
          incomeStatement: {
            totalRevenue: revenue.toString(),
            totalExpenses: expenses.toString(),
            netIncome: netIncome.toString(),
          },
          activity: {
            recentEntries: recentEntryCount,
            pendingEntries: pendingEntryCount,
          },
          asOfDate,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(errorStatus(error)).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Validate journal entry
   */
  validateJournalEntry = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { lineItems } = req.body;

      if (!lineItems || !Array.isArray(lineItems)) {
        res.status(400).json({
          success: false,
          message: 'Line items are required',
        });
        return;
      }

      const errors: string[] = [];
      const warnings: string[] = [];

      // Basic validation
      if (lineItems.length < 2) {
        errors.push('At least two line items are required');
      }

      let totalDebits = 0;
      let totalCredits = 0;

      for (let i = 0; i < lineItems.length; i++) {
        const lineItem = lineItems[i];
        const debitAmount = parseFloat(lineItem.debitAmount || '0');
        const creditAmount = parseFloat(lineItem.creditAmount || '0');

        if (debitAmount < 0 || creditAmount < 0) {
          errors.push(`Line item ${i + 1}: Amounts cannot be negative`);
        }

        if (debitAmount === 0 && creditAmount === 0) {
          errors.push(`Line item ${i + 1}: Must have either debit or credit amount`);
        }

        if (debitAmount > 0 && creditAmount > 0) {
          errors.push(`Line item ${i + 1}: Cannot have both debit and credit amounts`);
        }

        totalDebits += debitAmount;
        totalCredits += creditAmount;
      }

      // Check if balanced
      const difference = Math.abs(totalDebits - totalCredits);
      if (difference > 0.01) { // Allow for small rounding differences
        errors.push(`Entry is not balanced. Debits: ${totalDebits}, Credits: ${totalCredits}, Difference: ${difference}`);
      }

      // Check for potential issues
      if (totalDebits > 1000000) {
        warnings.push('Large transaction amount - please verify');
      }

      const isValid = errors.length === 0;

      res.json({
        success: true,
        data: {
          isValid,
          errors,
          warnings,
          totals: {
            debits: totalDebits.toString(),
            credits: totalCredits.toString(),
            difference: difference.toString(),
          },
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(errorStatus(error)).json({
        success: false,
        message,
      });
    }
  };
}