import { Transaction, Op } from 'sequelize';
import { CreditFacility, CreditFacilityCreationAttributes } from '../models/CreditFacility';
import { CreditDrawdown } from '../models/CreditDrawdown';
import { CreditPaydown } from '../models/CreditPaydown';
import { Decimal } from 'decimal.js';
import NotificationService from './NotificationService';
import Fund from '../models/Fund';
import { UpfrontFeeCharge } from '../models/CreditFacility';
import { AppError } from '../middleware/errorHandler';
import { amendTerms } from './creditAccrual';
import { hasActivity, lockFacility, termsOf, toDay } from './creditLedger';

export interface CreditFacilityCreateRequest {
  fundId: number;
  facilityName: string;
  lender: string;
  facilityType: 'revolving' | 'term_loan' | 'bridge' | 'subscription_line';
  totalCommitment: string;
  interestRate: string;
  rateType: 'fixed' | 'floating';
  benchmarkRate?: string;
  margin?: string;
  commitmentFeeRate?: string;
  utilizationFeeRate?: string;
  upfrontFeeRate?: string;
  maturityDate: Date;
  effectiveDate: Date;
  borrowingBaseRequired: boolean;
  covenants?: any;
  securityInterest?: any;
  guarantors?: string[];
  keyTerms?: any;
}

export interface CreditFacilityUpdateRequest {
  facilityName?: string;
  lender?: string;
  totalCommitment?: string;
  availableAmount?: string;
  interestRate?: string;
  rateType?: 'fixed' | 'floating';
  benchmarkRate?: string;
  margin?: string;
  commitmentFeeRate?: string;
  utilizationFeeRate?: string;
  upfrontFeeRate?: string;
  effectiveDate?: Date;
  maturityDate?: Date;
  terminationDate?: Date;
  facilityStatus?: 'active' | 'terminated' | 'matured' | 'suspended';
  borrowingBaseRequired?: boolean;
  borrowingBaseLimit?: string;
  covenants?: any;
  securityInterest?: any;
  guarantors?: string[];
  keyTerms?: any;
}

export interface FacilityUtilizationSummary {
  facilityId: number;
  facilityName: string;
  totalCommitment: Decimal;
  outstandingBalance: Decimal;
  availableAmount: Decimal;
  utilizationPercentage: Decimal;
  borrowingBaseLimit?: Decimal;
  borrowingBaseUtilization?: Decimal;
  status: string;
  maturityDate: Date;
  daysToMaturity: number;
  isOverdue: boolean;
  isNearMaturity: boolean;
}

export interface CreditMetrics {
  totalFacilities: number;
  totalCommitment: Decimal;
  totalOutstanding: Decimal;
  totalAvailable: Decimal;
  averageUtilization: Decimal;
  facilitiesByStatus: Record<string, number>;
  facilitiesByType: Record<string, number>;
  upcomingMaturities: CreditFacility[];
  overduePayments: CreditPaydown[];
  recentActivity: {
    drawdowns: CreditDrawdown[];
    paydowns: CreditPaydown[];
  };
}

// The upfront fee is charged once on its basis: the commitment at close, or an increase of it.
const upfrontFeeCharge = (rate: string | undefined, basis: Decimal, date: Date, reason: UpfrontFeeCharge['reason']): UpfrontFeeCharge[] => {
  if (!rate || new Decimal(rate).isZero()) return [];
  return [{
    date: new Date(date).toISOString().slice(0, 10),
    reason,
    basis: basis.toFixed(2),
    rate: new Decimal(rate).toString(),
    amount: basis.times(rate).toFixed(2),
  }];
};

export class CreditFacilityService {
  private notificationService: NotificationService;

  constructor() {
    this.notificationService = new NotificationService();
  }

  /**
   * Create a new credit facility
   */
  async createFacility(
    request: CreditFacilityCreateRequest,
    transaction?: Transaction
  ): Promise<CreditFacility> {
    // Calculate initial available amount
    const totalCommitment = new Decimal(request.totalCommitment);
    const availableAmount = totalCommitment; // Initially fully available

    const facilityData: CreditFacilityCreationAttributes = {
      ...request,
      upfrontFees: upfrontFeeCharge(request.upfrontFeeRate, totalCommitment, request.effectiveDate, 'close'),
      termsHistory: [termsOf(request, toDay(request.effectiveDate))],
      outstandingBalance: '0.00',
      availableAmount: availableAmount.toString(),
      facilityStatus: 'active',
      covenants: request.covenants || {},
      // A subscription line is secured by the investors' unfunded commitments unless stated otherwise.
      securityInterest: {
        ...(request.facilityType === 'subscription_line' ? { type: 'subscription_commitments' } : {}),
        ...(request.securityInterest || {}),
      },
      guarantors: request.guarantors || [],
      keyTerms: request.keyTerms || {},
    };

    const facility = await CreditFacility.create(facilityData, { transaction });

    // Send notification for new facility
    await this.notificationService.sendNotification({
      type: 'credit_facility_created',
      title: 'New Credit Facility Created',
      message: `Credit facility "${request.facilityName}" has been created with ${request.lender}`,
      recipients: ['credit_team', 'fund_managers'],
      metadata: {
        facilityId: facility.id,
        fundId: request.fundId,
        totalCommitment: request.totalCommitment,
        lender: request.lender,
      },
    });

    return facility;
  }

  /**
   * Update an existing credit facility
   */
  async updateFacility(
    facilityId: number,
    updates: CreditFacilityUpdateRequest,
    transaction?: Transaction
  ): Promise<CreditFacility> {
    // Locked, so a drawdown cannot be funded against the commitment while it changes.
    const facility = transaction
      ? await lockFacility(facilityId, transaction)
      : await this.getFacilityById(facilityId);
    if (facility.facilityStatus === 'terminated') {
      throw new AppError('A terminated facility cannot be changed', 400);
    }

    const changes: Record<string, any> = { ...updates };
    const effective = toDay(facility.effectiveDate);
    const movesEffectiveDate = !!updates.effectiveDate && toDay(updates.effectiveDate) !== effective;
    if (movesEffectiveDate && await hasActivity(facility.id, transaction)) {
      throw new AppError('The effective date cannot change once money has been drawn or repaid', 400);
    }
    const history = facility.termsHistory?.length ? facility.termsHistory : [termsOf(facility, effective)];

    // If updating total commitment, recalculate available amount
    if (updates.totalCommitment) {
      const newTotalCommitment = new Decimal(updates.totalCommitment);
      const currentOutstanding = facility.getOutstandingBalanceDecimal();
      if (newTotalCommitment.lessThan(currentOutstanding)) {
        throw new AppError(`Total commitment cannot be below the outstanding balance of ${currentOutstanding.toFixed(2)}`, 400);
      }
      changes.availableAmount = newTotalCommitment.minus(currentOutstanding).toFixed(2);

      // An increase is charged the upfront fee on the increase only.
      const increase = newTotalCommitment.minus(facility.getTotalCommitmentDecimal());
      if (increase.greaterThan(0)) {
        const rate = updates.upfrontFeeRate ?? facility.upfrontFeeRate;
        changes.upfrontFees = [...(facility.upfrontFees || []), ...upfrontFeeCharge(rate, increase, new Date(), 'increase')];
      }
    }

    await facility.update(changes, { transaction });
    // Read inside the caller's transaction; it has not committed yet.
    await facility.reload({ transaction });
    await facility.update({
      termsHistory: movesEffectiveDate
        ? [termsOf(facility, toDay(facility.effectiveDate))]
        : amendTerms(history, termsOf(facility, toDay(new Date()))),
    }, { transaction });

    // Send notification for significant changes
    if (updates.facilityStatus || updates.totalCommitment || updates.maturityDate) {
      await this.notificationService.sendNotification({
        type: 'credit_facility_updated',
        title: 'Credit Facility Updated',
        message: `Credit facility "${facility.facilityName}" has been updated`,
        recipients: ['credit_team', 'fund_managers'],
        metadata: {
          facilityId: facility.id,
          updates: Object.keys(updates),
        },
      });
    }

    return facility;
  }

  /**
   * Get facility by ID with related data
   */
  async getFacilityById(facilityId: number): Promise<CreditFacility> {
    const facility = await CreditFacility.findByPk(facilityId, {
      include: [{ model: Fund, as: 'fund', attributes: ['id', 'name', 'code'] }],
    });
    if (!facility) {
      throw new AppError(`Credit facility ${facilityId} not found`, 404);
    }
    return facility;
  }

  /**
   * Get all facilities for a fund
   */
  /**
   * List facilities, optionally for one fund, with the fund's name and code.
   */
  async listFacilities(fundId?: number): Promise<CreditFacility[]> {
    return await CreditFacility.findAll({
      where: fundId ? { fundId } : {},
      include: [{ model: Fund, as: 'fund', attributes: ['id', 'name', 'code'] }],
      order: [['createdAt', 'DESC']],
    });
  }

  async getFacilitiesByFund(fundId: number): Promise<CreditFacility[]> {
    return await CreditFacility.findAll({
      where: { fundId },
      order: [['createdAt', 'DESC']],
    });
  }

  /**
   * Get facility utilization summary
   */
  async getFacilityUtilization(facilityId: number): Promise<FacilityUtilizationSummary> {
    const facility = await this.getFacilityById(facilityId);
    
    const totalCommitment = facility.getTotalCommitmentDecimal();
    const outstandingBalance = facility.getOutstandingBalanceDecimal();
    const availableAmount = facility.getAvailableAmountDecimal();
    const utilizationPercentage = totalCommitment.isZero() 
      ? new Decimal(0) 
      : outstandingBalance.dividedBy(totalCommitment).times(100);

    const today = new Date();
    const daysToMaturity = Math.ceil((facility.maturityDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    let borrowingBaseLimit: Decimal | undefined;
    let borrowingBaseUtilization: Decimal | undefined;

    if (facility.borrowingBaseRequired && facility.borrowingBaseLimit) {
      borrowingBaseLimit = facility.getBorrowingBaseLimitDecimal();
      borrowingBaseUtilization = borrowingBaseLimit.isZero() 
        ? new Decimal(0) 
        : outstandingBalance.dividedBy(borrowingBaseLimit).times(100);
    }

    return {
      facilityId: facility.id,
      facilityName: facility.facilityName,
      totalCommitment,
      outstandingBalance,
      availableAmount,
      utilizationPercentage,
      borrowingBaseLimit,
      borrowingBaseUtilization,
      status: facility.facilityStatus,
      maturityDate: facility.maturityDate,
      daysToMaturity,
      isOverdue: facility.isOverdue(),
      isNearMaturity: facility.isNearMaturity(),
    };
  }

  /**
   * Calculate current interest and fees for a facility
   */
  async calculateCurrentInterestAndFees(facilityId: number, asOfDate: Date = new Date()): Promise<{
    dailyInterest: Decimal;
    commitmentFee: Decimal;
    utilizationFee: Decimal;
    totalDailyFees: Decimal;
  }> {
    const facility = await this.getFacilityById(facilityId);
    
    const dailyInterest = facility.calculateDailyInterest(asOfDate);
    const commitmentFee = facility.calculateCommitmentFee(asOfDate);
    
    // Calculate utilization fee if applicable
    let utilizationFee = new Decimal(0);
    if (facility.utilizationFeeRate) {
      const outstanding = facility.getOutstandingBalanceDecimal();
      const annualRate = facility.getUtilizationFeeRateDecimal();
      const dailyRate = annualRate.dividedBy(365);
      utilizationFee = outstanding.times(dailyRate);
    }

    const totalDailyFees = dailyInterest.plus(commitmentFee).plus(utilizationFee);

    return {
      dailyInterest,
      commitmentFee,
      utilizationFee,
      totalDailyFees,
    };
  }

  /**
   * Update borrowing base limit
   */
  async updateBorrowingBaseLimit(
    facilityId: number,
    newLimit: Decimal,
    transaction?: Transaction
  ): Promise<void> {
    const facility = await this.getFacilityById(facilityId);
    
    await facility.update({
      borrowingBaseLimit: newLimit.toString(),
    }, { transaction });

    // Check if current outstanding exceeds new borrowing base
    const currentOutstanding = facility.getOutstandingBalanceDecimal();
    if (currentOutstanding.greaterThan(newLimit)) {
      await this.notificationService.sendNotification({
        type: 'borrowing_base_violation',
        title: 'Borrowing Base Limit Exceeded',
        message: `Facility "${facility.facilityName}" outstanding balance exceeds new borrowing base limit`,
        recipients: ['credit_team', 'risk_management'],
        metadata: {
          facilityId: facility.id,
          outstanding: currentOutstanding.toString(),
          borrowingBase: newLimit.toString(),
          excess: currentOutstanding.minus(newLimit).toString(),
        },
      });
    }
  }

  /**
   * Get credit metrics for a fund
   */
  async getCreditMetrics(fundId: number): Promise<CreditMetrics> {
    const facilities = await this.getFacilitiesByFund(fundId);
    
    const totalCommitment = facilities.reduce(
      (sum, facility) => sum.plus(facility.getTotalCommitmentDecimal()),
      new Decimal(0)
    );
    
    const totalOutstanding = facilities.reduce(
      (sum, facility) => sum.plus(facility.getOutstandingBalanceDecimal()),
      new Decimal(0)
    );
    
    const totalAvailable = facilities.reduce(
      (sum, facility) => sum.plus(facility.getAvailableAmountDecimal()),
      new Decimal(0)
    );

    const averageUtilization = totalCommitment.isZero() 
      ? new Decimal(0) 
      : totalOutstanding.dividedBy(totalCommitment).times(100);

    // Group facilities by status and type
    const facilitiesByStatus = facilities.reduce((acc, facility) => {
      acc[facility.facilityStatus] = (acc[facility.facilityStatus] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

    const facilitiesByType = facilities.reduce((acc, facility) => {
      acc[facility.facilityType] = (acc[facility.facilityType] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

    // Get upcoming maturities (within 90 days)
    const ninetyDaysFromNow = new Date();
    ninetyDaysFromNow.setDate(ninetyDaysFromNow.getDate() + 90);
    
    const upcomingMaturities = facilities.filter(facility => 
      facility.maturityDate <= ninetyDaysFromNow && 
      facility.facilityStatus === 'active'
    );

    // Get recent activity (last 30 days)
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const recentDrawdowns = await CreditDrawdown.findAll({
      include: [{
        model: CreditFacility,
        as: 'facility',
        where: { fundId },
      }],
      where: {
        createdAt: { [Op.gte]: thirtyDaysAgo }
      },
      order: [['createdAt', 'DESC']],
      limit: 10,
    });

    const recentPaydowns = await CreditPaydown.findAll({
      include: [{
        model: CreditFacility,
        as: 'facility',
        where: { fundId },
      }],
      where: {
        createdAt: { [Op.gte]: thirtyDaysAgo }
      },
      order: [['createdAt', 'DESC']],
      limit: 10,
    });

    // Get overdue payments
    const today = new Date();
    const overduePayments = await CreditPaydown.findAll({
      include: [{
        model: CreditFacility,
        as: 'facility',
        where: { fundId },
      }],
      where: {
        status: 'pending',
        paymentDate: { [Op.lt]: today }
      },
    });

    return {
      totalFacilities: facilities.length,
      totalCommitment,
      totalOutstanding,
      totalAvailable,
      averageUtilization,
      facilitiesByStatus,
      facilitiesByType,
      upcomingMaturities,
      overduePayments,
      recentActivity: {
        drawdowns: recentDrawdowns,
        paydowns: recentPaydowns,
      },
    };
  }

  /**
   * Terminate a credit facility
   */
  async terminateFacility(
    facilityId: number,
    terminationDate: Date,
    reason?: string,
    transaction?: Transaction
  ): Promise<CreditFacility> {
    const facility = transaction
      ? await lockFacility(facilityId, transaction)
      : await this.getFacilityById(facilityId);
    
    // Terminating again would move the date the commitment fee stopped.
    if (facility.facilityStatus === 'terminated') {
      throw new AppError('Facility is already terminated', 400);
    }
    const currentOutstanding = facility.getOutstandingBalanceDecimal();
    if (currentOutstanding.greaterThan(0)) {
      throw new AppError('Cannot terminate facility with outstanding balance', 400);
    }

    await facility.update({
      facilityStatus: 'terminated',
      terminationDate,
      keyTerms: {
        ...facility.keyTerms,
        terminationReason: reason,
      },
    }, { transaction });

    await this.notificationService.sendNotification({
      type: 'credit_facility_terminated',
      title: 'Credit Facility Terminated',
      message: `Credit facility "${facility.facilityName}" has been terminated`,
      recipients: ['credit_team', 'fund_managers'],
      metadata: {
        facilityId: facility.id,
        terminationDate: terminationDate.toISOString(),
        reason,
      },
    });

    return facility;
  }

  /**
   * Get facilities requiring attention (near maturity, covenant violations, etc.)
   */
  async getFacilitiesRequiringAttention(fundId?: number): Promise<{
    nearMaturity: CreditFacility[];
    overdue: CreditFacility[];
    covenantViolations: CreditFacility[];
    borrowingBaseExceeded: CreditFacility[];
  }> {
    const whereClause = fundId ? { fundId } : {};
    const facilities = await CreditFacility.findAll({
      where: whereClause,
    });

    const nearMaturity = facilities.filter(facility => facility.isNearMaturity());
    const overdue = facilities.filter(facility => facility.isOverdue());
    
    // Note: Covenant violations and borrowing base checks would require 
    // additional logic based on specific covenant definitions
    const covenantViolations: CreditFacility[] = [];
    const borrowingBaseExceeded: CreditFacility[] = [];

    return {
      nearMaturity,
      overdue,
      covenantViolations,
      borrowingBaseExceeded,
    };
  }
}