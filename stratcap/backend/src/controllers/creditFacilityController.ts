import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { Transaction } from 'sequelize';
import { CreditFacilityService, CreditFacilityCreateRequest, CreditFacilityUpdateRequest } from '../services/CreditFacilityService';
import { DrawdownService } from '../services/DrawdownService';
import { PaydownService } from '../services/PaydownService';
import { BorrowingBaseService, BorrowingBaseRequest } from '../services/BorrowingBaseService';
import { CreditFacilityFeeService } from '../services/CreditFacilityFeeService';
import { getPosition, toDay } from '../services/creditLedger';
import { AppError } from '../middleware/errorHandler';
import sequelize from '../db/database';

const sendError = (res: Response, error: unknown): void => {
  res.status(error instanceof AppError ? error.statusCode : 400).json({
    success: false,
    message: error instanceof Error ? error.message : 'An error occurred',
  });
};

// Runs `work` in one transaction and replies with its result once that has committed.
const inTransaction = (
  message: string,
  work: (req: AuthRequest, transaction: Transaction) => Promise<unknown>,
  status = 200
) => async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const data = await sequelize.transaction((transaction) => work(req, transaction));
    res.status(status).json({ success: true, data, message });
  } catch (error) {
    sendError(res, error);
  }
};

export class CreditFacilityController {
  private creditFacilityService: CreditFacilityService;
  private drawdownService: DrawdownService;
  private paydownService: PaydownService;
  private borrowingBaseService: BorrowingBaseService;
  private feeService: CreditFacilityFeeService;

  constructor() {
    this.creditFacilityService = new CreditFacilityService();
    this.drawdownService = new DrawdownService();
    this.paydownService = new PaydownService();
    this.borrowingBaseService = new BorrowingBaseService();
    this.feeService = new CreditFacilityFeeService();
  }

  /**
   * Create a new credit facility
   */
  createFacility = async (req: AuthRequest, res: Response): Promise<void> => {
    const transaction: Transaction = await sequelize.transaction();
    
    try {
      const request: CreditFacilityCreateRequest = {
        fundId: Number(req.body.fundId),
        facilityName: req.body.facilityName,
        lender: req.body.lender,
        facilityType: req.body.facilityType,
        totalCommitment: req.body.totalCommitment,
        interestRate: req.body.interestRate,
        rateType: req.body.rateType,
        benchmarkRate: req.body.benchmarkRate,
        margin: req.body.margin,
        commitmentFeeRate: req.body.commitmentFeeRate,
        utilizationFeeRate: req.body.utilizationFeeRate,
        upfrontFeeRate: req.body.upfrontFeeRate,
        maturityDate: new Date(req.body.maturityDate),
        effectiveDate: new Date(req.body.effectiveDate),
        borrowingBaseRequired: req.body.borrowingBaseRequired || false,
        covenants: req.body.covenants,
        securityInterest: req.body.securityInterest,
        guarantors: req.body.guarantors,
        keyTerms: req.body.keyTerms,
      };

      const facility = await this.creditFacilityService.createFacility(request, transaction);
      
      await transaction.commit();
      
      res.status(201).json({
        success: true,
        data: facility,
        message: 'Credit facility created successfully',
      });
    } catch (error) {
      await transaction.rollback();
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(400).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Update an existing credit facility
   */
  updateFacility = async (req: AuthRequest, res: Response): Promise<void> => {
    const transaction: Transaction = await sequelize.transaction();
    
    try {
      const facilityId = Number(req.params.id);
      const updates: CreditFacilityUpdateRequest = req.body;

      const facility = await this.creditFacilityService.updateFacility(facilityId, updates, transaction);
      
      await transaction.commit();
      
      res.json({
        success: true,
        data: facility,
        message: 'Credit facility updated successfully',
      });
    } catch (error) {
      await transaction.rollback();
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(400).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Get facility by ID
   */
  getFacility = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const facilityId = Number(req.params.id);
      const facility = await this.creditFacilityService.getFacilityById(facilityId);
      
      res.json({
        success: true,
        data: facility,
      });
    } catch (error) {
      sendError(res, error);
    }
  };

  /**
   * List facilities, optionally filtered by ?fundId
   */
  listFacilities = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = req.query.fundId ? Number(req.query.fundId) : undefined;
      const facilities = await this.creditFacilityService.listFacilities(fundId);
      res.json({ success: true, data: facilities });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(500).json({ success: false, message });
    }
  };

  /**
   * Get facilities by fund
   */
  getFacilitiesByFund = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = Number(req.params.fundId);
      const facilities = await this.creditFacilityService.getFacilitiesByFund(fundId);
      
      res.json({
        success: true,
        data: facilities,
      });
    } catch (error) {
      res.status(400).json({
        success: false,
        message: error instanceof Error ? error.message : 'An error occurred',
      });
    }
  };

  /**
   * Get facility utilization summary
   */
  getFacilityUtilization = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const facilityId = Number(req.params.id);
      const utilization = await this.creditFacilityService.getFacilityUtilization(facilityId);
      
      res.json({
        success: true,
        data: utilization,
      });
    } catch (error) {
      res.status(400).json({
        success: false,
        message: error instanceof Error ? error.message : 'An error occurred',
      });
    }
  };

  /**
   * Get credit metrics for a fund
   */
  getCreditMetrics = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = Number(req.params.fundId);
      const metrics = await this.creditFacilityService.getCreditMetrics(fundId);
      
      res.json({
        success: true,
        data: metrics,
      });
    } catch (error) {
      res.status(400).json({
        success: false,
        message: error instanceof Error ? error.message : 'An error occurred',
      });
    }
  };

  /**
   * Terminate a credit facility
   */
  terminateFacility = async (req: AuthRequest, res: Response): Promise<void> => {
    const transaction: Transaction = await sequelize.transaction();
    
    try {
      const facilityId = Number(req.params.id);
      const { terminationDate, reason } = req.body;

      const facility = await this.creditFacilityService.terminateFacility(
        facilityId,
        new Date(terminationDate),
        reason,
        transaction
      );
      
      await transaction.commit();
      
      res.json({
        success: true,
        data: facility,
        message: 'Credit facility terminated successfully',
      });
    } catch (error) {
      await transaction.rollback();
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(400).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Where a facility stands on ?asOf (today by default); ?amount previews how a payment would apply
   */
  getFacilityPosition = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const facility = await this.creditFacilityService.getFacilityById(Number(req.params.id));
      const { asOf, amount } = req.query as { asOf?: string; amount?: string };
      const data = await getPosition(facility, toDay(asOf ?? new Date()), amount);
      res.json({ success: true, data });
    } catch (error) {
      sendError(res, error);
    }
  };

  // Drawdown endpoints

  requestDrawdown = inTransaction('Drawdown request submitted', (req, transaction) =>
    this.drawdownService.requestDrawdown({ ...req.body, requestedBy: req.user!.id }, transaction), 201);

  approveDrawdown = inTransaction('Drawdown approved', (req, transaction) =>
    this.drawdownService.approveDrawdown(Number(req.params.id), req.user!.id, req.body.approvalNotes, transaction));

  rejectDrawdown = inTransaction('Drawdown rejected', (req, transaction) =>
    this.drawdownService.rejectDrawdown(Number(req.params.id), req.user!.id, req.body.reason, transaction));

  cancelDrawdown = inTransaction('Drawdown cancelled', (req, transaction) =>
    this.drawdownService.cancelDrawdown(Number(req.params.id), req.user!.id, transaction));

  fundDrawdown = inTransaction('Drawdown funded', (req, transaction) =>
    this.drawdownService.fundDrawdown(Number(req.params.id), req.user!.id, req.body, transaction));

  /**
   * Get drawdowns for a facility
   */
  getDrawdowns = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const facilityId = Number(req.params.facilityId);
      const status = req.query.status as string;
      const limit = parseInt(req.query.limit as string) || 50;

      const drawdowns = await this.drawdownService.getDrawdownsByFacility(facilityId, status, limit);
      res.json({ success: true, data: drawdowns });
    } catch (error) {
      sendError(res, error);
    }
  };

  // Paydown endpoints

  initiatePaydown = inTransaction('Paydown initiated', (req, transaction) =>
    this.paydownService.initiatePaydown({ ...req.body, initiatedBy: req.user!.id }, transaction), 201);

  processPaydown = inTransaction('Paydown processed', (req, transaction) =>
    this.paydownService.processPaydown(Number(req.params.id), req.user!.id, req.body.paymentReference, transaction));

  cancelPaydown = inTransaction('Paydown cancelled', (req, transaction) =>
    this.paydownService.cancelPaydown(Number(req.params.id), req.user!.id, transaction));

  /**
   * Get paydowns for a facility
   */
  getPaydowns = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const facilityId = Number(req.params.facilityId);
      const status = req.query.status as string;
      const limit = parseInt(req.query.limit as string) || 50;

      const paydowns = await this.paydownService.getPaydownsByFacility(facilityId, status, limit);
      res.json({ success: true, data: paydowns });
    } catch (error) {
      sendError(res, error);
    }
  };

  // Borrowing Base endpoints

  /**
   * Create borrowing base calculation
   */
  createBorrowingBase = async (req: AuthRequest, res: Response): Promise<void> => {
    const transaction: Transaction = await sequelize.transaction();
    
    try {
      const request: BorrowingBaseRequest = {
        facilityId: Number(req.body.facilityId),
        calculatedBy: req.user!.id,
        reportingDate: new Date(req.body.reportingDate),
        eligibleAssets: req.body.eligibleAssets,
        ineligibleAssets: req.body.ineligibleAssets,
        advanceRate: req.body.advanceRate,
        concentrationLimits: req.body.concentrationLimits,
        assetDetails: req.body.assetDetails,
        exceptions: req.body.exceptions,
        nextReviewDate: req.body.nextReviewDate ? new Date(req.body.nextReviewDate) : undefined,
      };

      const borrowingBase = await this.borrowingBaseService.createBorrowingBase(request, transaction);
      
      await transaction.commit();
      
      res.status(201).json({
        success: true,
        data: borrowingBase,
        message: 'Borrowing base calculation created successfully',
      });
    } catch (error) {
      await transaction.rollback();
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(400).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Submit borrowing base for approval
   */
  submitBorrowingBase = async (req: AuthRequest, res: Response): Promise<void> => {
    const transaction: Transaction = await sequelize.transaction();
    
    try {
      const borrowingBaseId = Number(req.params.id);
      const borrowingBase = await this.borrowingBaseService.submitBorrowingBase(
        borrowingBaseId,
        req.user!.id,
        transaction
      );
      
      await transaction.commit();
      
      res.json({
        success: true,
        data: borrowingBase,
        message: 'Borrowing base submitted for approval',
      });
    } catch (error) {
      await transaction.rollback();
      const message = error instanceof Error ? error.message : 'An error occurred';
      res.status(400).json({
        success: false,
        message,
      });
    }
  };

  /**
   * Get borrowing base summary
   */
  getBorrowingBaseSummary = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const borrowingBaseId = Number(req.params.id);
      const summary = await this.borrowingBaseService.getBorrowingBaseSummary(borrowingBaseId);
      
      res.json({
        success: true,
        data: summary,
      });
    } catch (error) {
      res.status(400).json({
        success: false,
        message: error instanceof Error ? error.message : 'An error occurred',
      });
    }
  };

  // Fee endpoints

  /**
   * Calculate facility fees for a period
   */
  calculateFees = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const facilityId = Number(req.params.id);
      const periodStart = new Date(req.query.periodStart as string);
      const periodEnd = new Date(req.query.periodEnd as string);

      const feeCalculation = await this.feeService.calculatePeriodFees(facilityId, periodStart, periodEnd);
      
      res.json({
        success: true,
        data: feeCalculation,
      });
    } catch (error) {
      res.status(400).json({
        success: false,
        message: error instanceof Error ? error.message : 'An error occurred',
      });
    }
  };

  /**
   * Get daily fee accruals
   */
  getDailyAccruals = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const facilityId = Number(req.params.id);
      const accrualDate = req.query.date ? new Date(req.query.date as string) : new Date();

      const accruals = await this.feeService.calculateDailyAccruals(facilityId, accrualDate);
      
      res.json({
        success: true,
        data: accruals,
      });
    } catch (error) {
      res.status(400).json({
        success: false,
        message: error instanceof Error ? error.message : 'An error occurred',
      });
    }
  };

  /**
   * Generate fee schedule
   */
  generateFeeSchedule = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const facilityId = Number(req.params.id);
      const scheduleType = req.query.scheduleType as 'monthly' | 'quarterly' | 'annual' || 'quarterly';
      const periodsAhead = parseInt(req.query.periodsAhead as string) || 4;

      const schedule = await this.feeService.generateFeeSchedule(facilityId, scheduleType, periodsAhead);
      
      res.json({
        success: true,
        data: schedule,
      });
    } catch (error) {
      res.status(400).json({
        success: false,
        message: error instanceof Error ? error.message : 'An error occurred',
      });
    }
  };

  /**
   * Calculate effective interest rate
   */
  calculateEffectiveRate = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const facilityId = Number(req.params.id);
      const periodStart = new Date(req.query.periodStart as string);
      const periodEnd = new Date(req.query.periodEnd as string);

      const rates = await this.feeService.calculateEffectiveRate(facilityId, periodStart, periodEnd);
      
      res.json({
        success: true,
        data: rates,
      });
    } catch (error) {
      res.status(400).json({
        success: false,
        message: error instanceof Error ? error.message : 'An error occurred',
      });
    }
  };

  /**
   * Get facilities requiring attention
   */
  getFacilitiesRequiringAttention = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = req.query.fundId ? Number(req.query.fundId) : undefined;
      const attention = await this.creditFacilityService.getFacilitiesRequiringAttention(fundId);
      
      res.json({
        success: true,
        data: attention,
      });
    } catch (error) {
      res.status(400).json({
        success: false,
        message: error instanceof Error ? error.message : 'An error occurred',
      });
    }
  };
}