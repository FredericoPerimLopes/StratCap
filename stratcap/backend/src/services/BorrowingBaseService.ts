import { Transaction } from 'sequelize';
import { BorrowingBase, BorrowingBaseCreationAttributes } from '../models/BorrowingBase';
import { CreditFacility } from '../models/CreditFacility';
import { User } from '../models/User';
import { Decimal } from 'decimal.js';
import { CreditFacilityService } from './CreditFacilityService';
import NotificationService from './NotificationService';
import ApprovalWorkflowService from './ApprovalWorkflowService';
import Commitment from '../models/Commitment';
import InvestorEntity from '../models/InvestorEntity';

export interface BorrowingBaseRequest {
  facilityId: string;
  calculatedBy: string;
  reportingDate: Date;
  /** Manual override. When omitted the base is calculated from the fund's commitments. */
  eligibleAssets?: string;
  ineligibleAssets?: string;
  advanceRate?: string;
  concentrationLimits?: any;
  assetDetails: any;
  exceptions?: any;
  nextReviewDate?: Date;
}

export interface BorrowingBaseApproval {
  borrowingBaseId: string;
  approvedBy: string;
  approvalNotes?: string;
  adjustments?: any;
}

export interface BorrowingBaseRejection {
  borrowingBaseId: string;
  rejectedBy: string;
  rejectionReason: string;
  requiredChanges?: string[];
}

export interface AssetEligibilityTest {
  assetId: string;
  assetType: string;
  assetValue: Decimal;
  eligibilityTests: {
    creditQuality: boolean;
    maturity: boolean;
    geographic: boolean;
    industry: boolean;
    obligor: boolean;
  };
  eligibleValue: Decimal;
  ineligibilityReasons: string[];
}

export interface ConcentrationTest {
  testType: 'industry' | 'geographic' | 'obligor' | 'rating';
  category: string;
  currentValue: Decimal;
  currentPercentage: Decimal;
  limit: Decimal;
  limitPercentage: Decimal;
  passed: boolean;
  excess?: Decimal;
}

export type InvestorBorrowingClass = 'institutional' | 'other' | 'excluded';

export interface BorrowingBaseCalculationOptions {
  /** Advance rates as fractions (0.9) or percentages (90). */
  advanceRates?: Partial<Record<InvestorBorrowingClass, Decimal.Value>>;
  /** Max share of the (pre-cap) borrowing base any single investor may contribute (fraction or %). */
  concentrationCap?: Decimal.Value;
  /** Investor entity ids to exclude from the base. */
  excludedInvestorIds?: Array<number | string>;
}

export interface InvestorBorrowingBaseLine {
  commitmentId: number;
  investorEntityId: number;
  investorName?: string;
  investorType?: string;
  classification: InvestorBorrowingClass;
  exclusionReason?: string;
  unfundedCommitment: string;
  advanceRate: string;
  grossAvailability: string;
  concentrationExcess: string;
  borrowingBaseContribution: string;
}

export interface DynamicBorrowingBaseResult {
  facilityId: string;
  fundId: number;
  eligibleAssets: Decimal;
  ineligibleAssets: Decimal;
  grossBorrowingBase: Decimal;
  concentrationExcess: Decimal;
  totalBorrowingBase: Decimal;
  effectiveAdvanceRate: Decimal; // percentage 0-100
  facilityCommitment: Decimal;
  outstandingBalance: Decimal;
  availability: Decimal;
  advanceRates: Record<InvestorBorrowingClass, string>;
  concentrationCap: string;
  investors: InvestorBorrowingBaseLine[];
}

const DEFAULT_ADVANCE_RATES: Record<InvestorBorrowingClass, Decimal> = {
  institutional: new Decimal('0.90'),
  other: new Decimal('0.65'),
  excluded: new Decimal(0),
};
const DEFAULT_CONCENTRATION_CAP = new Decimal('0.20');

/** Accept 0.9 or 90 for 90%. */
const toFraction = (value: Decimal.Value | undefined | null, fallback: Decimal): Decimal => {
  if (value === undefined || value === null || value === '') return fallback;
  const d = new Decimal(value);
  if (!d.isFinite() || d.lt(0)) return fallback;
  return d.gt(1) ? d.div(100) : d;
};

export interface BorrowingBaseSummary {
  borrowingBaseId: string;
  facilityId: string;
  reportingDate: Date;
  status: string;
  version: number;
  totalAssets: Decimal;
  eligibleAssets: Decimal;
  ineligibleAssets: Decimal;
  advanceRate: Decimal;
  totalBorrowingBase: Decimal;
  currentUtilization: Decimal;
  utilizationPercentage: Decimal;
  availableCapacity: Decimal;
  expirationDate?: Date;
  daysUntilExpiry?: number;
  testResults: {
    eligibilityPassed: boolean;
    concentrationPassed: boolean;
    overallPassed: boolean;
  };
}

export class BorrowingBaseService {
  private creditFacilityService: CreditFacilityService;
  private notificationService: NotificationService;
  private approvalWorkflowService: ApprovalWorkflowService;

  constructor() {
    this.creditFacilityService = new CreditFacilityService();
    this.notificationService = new NotificationService();
    this.approvalWorkflowService = new ApprovalWorkflowService();
  }

  /**
   * Create a new borrowing base calculation
   */
  async createBorrowingBase(
    request: BorrowingBaseRequest,
    transaction?: Transaction
  ): Promise<BorrowingBase> {
    const facility = await this.creditFacilityService.getFacilityById(request.facilityId);
    
    if (!facility.borrowingBaseRequired) {
      throw new Error('Facility does not require borrowing base calculations');
    }

    // Manual figures when supplied; otherwise derive the base from the fund's commitments.
    const hasManualFigures = request.eligibleAssets !== undefined && request.eligibleAssets !== null
      && String(request.eligibleAssets) !== '';
    let dynamicResult: DynamicBorrowingBaseResult | null = null;
    if (!hasManualFigures) {
      dynamicResult = await this.calculateBorrowingBase(request.facilityId, {
        advanceRates: request.concentrationLimits?.advanceRates,
        concentrationCap: request.concentrationLimits?.concentrationCap,
        excludedInvestorIds: request.concentrationLimits?.excludedInvestorIds,
      });
      request = {
        ...request,
        eligibleAssets: dynamicResult.eligibleAssets.toFixed(2),
        ineligibleAssets: dynamicResult.ineligibleAssets.toFixed(2),
        advanceRate: dynamicResult.effectiveAdvanceRate.toFixed(4),
        assetDetails: {
          ...(request.assetDetails || {}),
          source: 'commitments',
          investors: dynamicResult.investors,
          totalEligible: dynamicResult.eligibleAssets.toFixed(2),
        },
      };
    }

    // Calculate total borrowing base
    const eligibleAssets = new Decimal(request.eligibleAssets || 0);
    const advanceRate = new Decimal(request.advanceRate || 0);
    const totalBorrowingBase = dynamicResult
      ? dynamicResult.totalBorrowingBase
      : eligibleAssets.times(advanceRate.dividedBy(100));

    // Get next version number
    const latestVersion = await this.getLatestVersion(request.facilityId);
    const version = latestVersion + 1;

    // Run eligibility tests
    const eligibilityTests = await this.runEligibilityTests(request.assetDetails);
    
    // Run concentration tests
    const concentrationTests = await this.runConcentrationTests(
      request.assetDetails,
      request.concentrationLimits || {}
    );

    // Calculate next review date if not provided
    const nextReviewDate = request.nextReviewDate || this.calculateNextReviewDate(request.reportingDate);

    const borrowingBaseData: BorrowingBaseCreationAttributes = {
      facilityId: request.facilityId,
      calculatedBy: request.calculatedBy,
      reportingDate: request.reportingDate,
      calculationDate: new Date(),
      totalBorrowingBase: totalBorrowingBase.toFixed(2),
      eligibleAssets: eligibleAssets.toFixed(2),
      ineligibleAssets: new Decimal(request.ineligibleAssets || 0).toFixed(2),
      advanceRate: advanceRate.toString(),
      concentrationLimits: request.concentrationLimits || {},
      eligibilityTests,
      concentrationTests,
      status: 'draft',
      version,
      nextReviewDate,
      assetDetails: request.assetDetails,
      exceptions: request.exceptions || {},
      complianceChecks: {},
      certifications: {},
      documents: [],
      auditTrail: {
        created: {
          by: request.calculatedBy,
          date: new Date(),
          version,
        },
      },
      notifications: {},
      metadata: dynamicResult
        ? {
            calculationSource: 'commitments',
            grossBorrowingBase: dynamicResult.grossBorrowingBase.toFixed(2),
            concentrationExcess: dynamicResult.concentrationExcess.toFixed(2),
            availability: dynamicResult.availability.toFixed(2),
            outstandingBalance: dynamicResult.outstandingBalance.toFixed(2),
            advanceRates: dynamicResult.advanceRates,
            concentrationCap: dynamicResult.concentrationCap,
          }
        : { calculationSource: 'manual' },
    };

    const borrowingBase = await BorrowingBase.create(borrowingBaseData, { transaction });

    // Send notification
    await this.notificationService.sendSimpleNotification({
      type: 'borrowing_base_created',
      title: 'New Borrowing Base Calculation',
      message: `Borrowing base calculation created for facility "${facility.facilityName}"`,
      recipients: ['credit_team', 'risk_management'],
      metadata: {
        borrowingBaseId: borrowingBase.id,
        facilityId: request.facilityId,
        reportingDate: request.reportingDate.toISOString(),
        totalBorrowingBase: totalBorrowingBase.toString(),
      },
    });

    return borrowingBase;
  }

  /**
   * Borrowing base from the fund's active commitments (subscription line methodology).
   *
   * Each investor's unfunded commitment is advanced at a class rate (institutional 90%,
   * other 65%, excluded 0% by default); any single investor's contribution is capped at
   * concentrationCap of the pre-cap base. Availability = min(base, facility commitment and
   * borrowingBaseLimit) - outstanding balance.
   */
  async calculateBorrowingBase(
    facilityId: string,
    options: BorrowingBaseCalculationOptions = {}
  ): Promise<DynamicBorrowingBaseResult> {
    const facility = await this.creditFacilityService.getFacilityById(facilityId);
    const fundId = Number(facility.fundId);
    const terms = facility.keyTerms?.borrowingBase || facility.securityInterest?.borrowingBase || {};

    const rates: Record<InvestorBorrowingClass, Decimal> = {
      institutional: toFraction(options.advanceRates?.institutional ?? terms.advanceRates?.institutional, DEFAULT_ADVANCE_RATES.institutional),
      other: toFraction(options.advanceRates?.other ?? terms.advanceRates?.other, DEFAULT_ADVANCE_RATES.other),
      excluded: new Decimal(0),
    };
    const cap = toFraction(options.concentrationCap ?? terms.concentrationCap, DEFAULT_CONCENTRATION_CAP);
    const excludedIds = new Set(
      [...(options.excludedInvestorIds || []), ...(terms.excludedInvestorIds || [])].map(id => String(id))
    );

    const commitments = await Commitment.findAll({
      where: { fundId, status: 'active' },
      include: [{ model: InvestorEntity, as: 'investorEntity' }],
      order: [['id', 'ASC']],
    });

    type Line = {
      commitment: Commitment;
      investor?: InvestorEntity;
      classification: InvestorBorrowingClass;
      reason?: string;
      unfunded: Decimal;
      rate: Decimal;
      gross: Decimal;
    };
    const lines: Line[] = commitments.map(commitment => {
      const investor = (commitment as any).investorEntity as InvestorEntity | undefined;
      const unfunded = Decimal.max(0, new Decimal(commitment.unfundedCommitment || 0));
      let classification: InvestorBorrowingClass;
      let reason: string | undefined;
      if (excludedIds.has(String(commitment.investorEntityId))) {
        classification = 'excluded';
        reason = 'Excluded by facility terms';
      } else if (investor?.metadata?.excludedFromBorrowingBase) {
        classification = 'excluded';
        reason = 'Investor flagged as excluded from borrowing base';
      } else if (investor?.metadata?.isSystemGP) {
        classification = 'excluded';
        reason = 'GP commitment';
      } else if (investor && (investor.kycStatus === 'rejected' || investor.kycStatus === 'expired')) {
        classification = 'excluded';
        reason = `KYC ${investor.kycStatus}`;
      } else if (investor && (investor.type === 'institution' || investor.type === 'fund')) {
        classification = 'institutional';
      } else {
        classification = 'other';
      }
      const rate = rates[classification];
      return { commitment, investor, classification, reason, unfunded, rate, gross: unfunded.mul(rate) };
    });

    const grossBase = lines.reduce((sum, l) => sum.plus(l.gross), new Decimal(0));
    const capAmount = grossBase.mul(cap);
    let concentrationExcess = new Decimal(0);
    const investors: InvestorBorrowingBaseLine[] = lines.map(l => {
      const contribution = cap.gt(0) && l.gross.gt(capAmount) ? capAmount : l.gross;
      const excess = l.gross.minus(contribution);
      concentrationExcess = concentrationExcess.plus(excess);
      return {
        commitmentId: l.commitment.id,
        investorEntityId: l.commitment.investorEntityId,
        investorName: l.investor?.name,
        investorType: l.investor?.type,
        classification: l.classification,
        exclusionReason: l.reason,
        unfundedCommitment: l.unfunded.toFixed(2),
        advanceRate: l.rate.toString(),
        grossAvailability: l.gross.toFixed(2),
        concentrationExcess: excess.toFixed(2),
        borrowingBaseContribution: contribution.toFixed(2),
      };
    });

    const totalBorrowingBase = grossBase.minus(concentrationExcess).toDecimalPlaces(2);
    const eligibleAssets = lines.filter(l => l.classification !== 'excluded').reduce((sum, l) => sum.plus(l.unfunded), new Decimal(0));
    const ineligibleAssets = lines.filter(l => l.classification === 'excluded').reduce((sum, l) => sum.plus(l.unfunded), new Decimal(0));
    const effectiveAdvanceRate = eligibleAssets.gt(0) ? totalBorrowingBase.div(eligibleAssets).mul(100) : new Decimal(0);

    const facilityCommitment = new Decimal(facility.totalCommitment || 0);
    const outstandingBalance = new Decimal(facility.outstandingBalance || 0);
    let ceiling = Decimal.min(totalBorrowingBase, facilityCommitment);
    if (facility.borrowingBaseLimit) {
      ceiling = Decimal.min(ceiling, new Decimal(facility.borrowingBaseLimit));
    }
    const availability = Decimal.max(0, ceiling.minus(outstandingBalance));

    return {
      facilityId,
      fundId,
      eligibleAssets,
      ineligibleAssets,
      grossBorrowingBase: grossBase,
      concentrationExcess,
      totalBorrowingBase,
      effectiveAdvanceRate,
      facilityCommitment,
      outstandingBalance,
      availability,
      advanceRates: {
        institutional: rates.institutional.toString(),
        other: rates.other.toString(),
        excluded: '0',
      },
      concentrationCap: cap.toString(),
      investors,
    };
  }

  /**
   * Submit borrowing base for approval
   */
  async submitBorrowingBase(
    borrowingBaseId: string,
    submittedBy: string,
    transaction?: Transaction
  ): Promise<BorrowingBase> {
    const borrowingBase = await this.getBorrowingBaseById(borrowingBaseId);
    
    if (!borrowingBase.canSubmit()) {
      throw new Error('Borrowing base cannot be submitted in current status');
    }

    await borrowingBase.update({
      status: 'submitted',
      auditTrail: {
        ...borrowingBase.auditTrail,
        submitted: {
          by: submittedBy,
          date: new Date(),
        },
      },
    }, { transaction });

    // Start approval workflow
    await this.approvalWorkflowService.startWorkflow({
      workflowType: 'borrowing_base',
      entityId: borrowingBase.id,
      requestedBy: submittedBy,
      metadata: {
        facilityId: borrowingBase.facilityId,
        reportingDate: borrowingBase.reportingDate.toISOString(),
        totalBorrowingBase: borrowingBase.totalBorrowingBase,
      },
    });

    // Send notifications
    await this.notificationService.sendSimpleNotification({
      type: 'borrowing_base_submitted',
      title: 'Borrowing Base Submitted for Approval',
      message: `Borrowing base calculation submitted for approval`,
      recipients: ['credit_committee', 'senior_management'],
      metadata: {
        borrowingBaseId: borrowingBase.id,
        facilityId: borrowingBase.facilityId,
        submittedBy,
      },
    });

    return borrowingBase;
  }

  /**
   * Approve borrowing base
   */
  async approveBorrowingBase(
    approval: BorrowingBaseApproval,
    transaction?: Transaction
  ): Promise<BorrowingBase> {
    const borrowingBase = await this.getBorrowingBaseById(approval.borrowingBaseId);
    
    if (!borrowingBase.canApprove()) {
      throw new Error('Borrowing base cannot be approved in current status');
    }

    await borrowingBase.update({
      status: 'approved',
      approvedBy: approval.approvedBy,
      approvalDate: new Date(),
      auditTrail: {
        ...borrowingBase.auditTrail,
        approved: {
          by: approval.approvedBy,
          date: new Date(),
          notes: approval.approvalNotes,
          adjustments: approval.adjustments,
        },
      },
    }, { transaction });

    // Update facility borrowing base limit
    const newLimit = borrowingBase.getTotalBorrowingBaseDecimal();
    await this.creditFacilityService.updateBorrowingBaseLimit(
      borrowingBase.facilityId,
      newLimit,
      transaction
    );

    // Expire previous borrowing base versions
    await this.expirePreviousVersions(borrowingBase.facilityId, borrowingBase.id, transaction);

    // Complete approval workflow
    await this.approvalWorkflowService.completeWorkflow(borrowingBase.id, {
      approvedBy: approval.approvedBy,
      status: 'approved',
      notes: approval.approvalNotes,
    });

    // Send notifications
    await this.notificationService.sendSimpleNotification({
      type: 'borrowing_base_approved',
      title: 'Borrowing Base Approved',
      message: `Borrowing base calculation has been approved`,
      recipients: ['credit_team', 'fund_managers', borrowingBase.calculatedBy],
      metadata: {
        borrowingBaseId: borrowingBase.id,
        facilityId: borrowingBase.facilityId,
        approvedAmount: borrowingBase.totalBorrowingBase,
        approvedBy: approval.approvedBy,
      },
    });

    return borrowingBase;
  }

  /**
   * Reject borrowing base
   */
  async rejectBorrowingBase(
    rejection: BorrowingBaseRejection,
    transaction?: Transaction
  ): Promise<BorrowingBase> {
    const borrowingBase = await this.getBorrowingBaseById(rejection.borrowingBaseId);
    
    if (!borrowingBase.canReject()) {
      throw new Error('Borrowing base cannot be rejected in current status');
    }

    await borrowingBase.update({
      status: 'rejected',
      auditTrail: {
        ...borrowingBase.auditTrail,
        rejected: {
          by: rejection.rejectedBy,
          date: new Date(),
          reason: rejection.rejectionReason,
          requiredChanges: rejection.requiredChanges,
        },
      },
    }, { transaction });

    // Complete approval workflow
    await this.approvalWorkflowService.completeWorkflow(borrowingBase.id, {
      approvedBy: rejection.rejectedBy,
      status: 'rejected',
      notes: rejection.rejectionReason,
    });

    // Send notifications
    await this.notificationService.sendSimpleNotification({
      type: 'borrowing_base_rejected',
      title: 'Borrowing Base Rejected',
      message: `Borrowing base calculation has been rejected`,
      recipients: ['credit_team', borrowingBase.calculatedBy],
      metadata: {
        borrowingBaseId: borrowingBase.id,
        facilityId: borrowingBase.facilityId,
        rejectionReason: rejection.rejectionReason,
        rejectedBy: rejection.rejectedBy,
      },
    });

    return borrowingBase;
  }

  /**
   * Get borrowing base by ID
   */
  async getBorrowingBaseById(borrowingBaseId: string): Promise<BorrowingBase> {
    const borrowingBase = await BorrowingBase.findByPk(borrowingBaseId, {
      include: [
        { model: CreditFacility, as: 'facility' },
        { model: User, as: 'calculatedByUser' },
        { model: User, as: 'approvedByUser' },
      ],
    });
    
    if (!borrowingBase) {
      throw new Error(`Borrowing base with ID ${borrowingBaseId} not found`);
    }
    
    return borrowingBase;
  }

  /**
   * Get current active borrowing base for facility
   */
  async getCurrentBorrowingBase(facilityId: string): Promise<BorrowingBase | null> {
    return await BorrowingBase.findOne({
      where: {
        facilityId,
        status: 'approved',
      },
      order: [['reportingDate', 'DESC']],
    });
  }

  /**
   * Get borrowing base history for facility
   */
  async getBorrowingBaseHistory(
    facilityId: string,
    limit: number = 20
  ): Promise<BorrowingBase[]> {
    return await BorrowingBase.findAll({
      where: { facilityId },
      order: [['reportingDate', 'DESC']],
      limit,
      include: [
        { model: User, as: 'calculatedByUser' },
        { model: User, as: 'approvedByUser' },
      ],
    });
  }

  /**
   * Get borrowing base summary
   */
  async getBorrowingBaseSummary(borrowingBaseId: string): Promise<BorrowingBaseSummary> {
    const borrowingBase = await this.getBorrowingBaseById(borrowingBaseId);
    const facility = await this.creditFacilityService.getFacilityById(borrowingBase.facilityId);
    
    const totalAssets = borrowingBase.getEligibleAssetsDecimal().plus(borrowingBase.getIneligibleAssetsDecimal());
    const currentUtilization = facility.getOutstandingBalanceDecimal();
    const totalBorrowingBase = borrowingBase.getTotalBorrowingBaseDecimal();
    
    const utilizationPercentage = totalBorrowingBase.isZero() 
      ? new Decimal(0) 
      : currentUtilization.dividedBy(totalBorrowingBase).times(100);
    
    const availableCapacity = totalBorrowingBase.minus(currentUtilization);

    return {
      borrowingBaseId: borrowingBase.id,
      facilityId: borrowingBase.facilityId,
      reportingDate: borrowingBase.reportingDate,
      status: borrowingBase.status,
      version: borrowingBase.version,
      totalAssets,
      eligibleAssets: borrowingBase.getEligibleAssetsDecimal(),
      ineligibleAssets: borrowingBase.getIneligibleAssetsDecimal(),
      advanceRate: borrowingBase.getAdvanceRateDecimal(),
      totalBorrowingBase,
      currentUtilization,
      utilizationPercentage,
      availableCapacity,
      expirationDate: borrowingBase.nextReviewDate,
      daysUntilExpiry: borrowingBase.getDaysUntilExpiry() ?? undefined,
      testResults: {
        eligibilityPassed: borrowingBase.passesEligibilityTests(),
        concentrationPassed: borrowingBase.passesConcentrationTests(),
        overallPassed: borrowingBase.passesAllTests(),
      },
    };
  }

  /**
   * Run asset eligibility tests
   */
  private async runEligibilityTests(assetDetails: any): Promise<any> {
    const tests: any = {};
    
    // Credit quality test
    tests.credit_quality = this.testCreditQuality(assetDetails);
    
    // Asset type test
    tests.asset_type = this.testAssetType(assetDetails);
    
    // Maturity test
    tests.maturity = this.testMaturity(assetDetails);
    
    // Geographic test
    tests.geographic = this.testGeographic(assetDetails);
    
    return tests;
  }

  /**
   * Run concentration tests
   */
  private async runConcentrationTests(
    assetDetails: any,
    concentrationLimits: any
  ): Promise<ConcentrationTest[]> {
    const tests: ConcentrationTest[] = [];
    
    // Industry concentration test
    if (concentrationLimits.industryLimit && assetDetails.byIndustry) {
      for (const [industry, value] of Object.entries(assetDetails.byIndustry)) {
        const currentValue = new Decimal(value as string);
        const totalEligible = new Decimal(assetDetails.totalEligible || 0);
        const percentage = totalEligible.isZero() ? new Decimal(0) : currentValue.dividedBy(totalEligible).times(100);
        const limit = new Decimal(concentrationLimits.industryLimit);
        
        tests.push({
          testType: 'industry',
          category: industry,
          currentValue,
          currentPercentage: percentage,
          limit: currentValue,
          limitPercentage: limit,
          passed: percentage.lessThanOrEqualTo(limit),
          excess: percentage.greaterThan(limit) ? percentage.minus(limit) : undefined,
        });
      }
    }
    
    // Geographic concentration test
    if (concentrationLimits.geographicLimit && assetDetails.byGeography) {
      for (const [region, value] of Object.entries(assetDetails.byGeography)) {
        const currentValue = new Decimal(value as string);
        const totalEligible = new Decimal(assetDetails.totalEligible || 0);
        const percentage = totalEligible.isZero() ? new Decimal(0) : currentValue.dividedBy(totalEligible).times(100);
        const limit = new Decimal(concentrationLimits.geographicLimit);
        
        tests.push({
          testType: 'geographic',
          category: region,
          currentValue,
          currentPercentage: percentage,
          limit: currentValue,
          limitPercentage: limit,
          passed: percentage.lessThanOrEqualTo(limit),
          excess: percentage.greaterThan(limit) ? percentage.minus(limit) : undefined,
        });
      }
    }
    
    return tests;
  }

  /**
   * Test credit quality eligibility
   */
  private testCreditQuality(assetDetails: any): boolean {
    // Simplified credit quality test
    const minimumRating = 'BB-';
    const assets = assetDetails.assets || [];
    
    return assets.every((asset: any) => {
      const rating = asset.creditRating || 'NR';
      return this.isRatingAcceptable(rating, minimumRating);
    });
  }

  /**
   * Test asset type eligibility
   */
  private testAssetType(assetDetails: any): boolean {
    const eligibleTypes = ['corporate_loan', 'bond', 'note'];
    const assets = assetDetails.assets || [];
    
    return assets.every((asset: any) => {
      return eligibleTypes.includes(asset.assetType);
    });
  }

  /**
   * Test maturity eligibility
   */
  private testMaturity(assetDetails: any): boolean {
    const maxMaturityYears = 7;
    const assets = assetDetails.assets || [];
    const today = new Date();
    
    return assets.every((asset: any) => {
      if (!asset.maturityDate) return false;
      
      const maturityDate = new Date(asset.maturityDate);
      const yearsToMaturity = (maturityDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24 * 365);
      
      return yearsToMaturity <= maxMaturityYears;
    });
  }

  /**
   * Test geographic eligibility
   */
  private testGeographic(assetDetails: any): boolean {
    const eligibleCountries = ['US', 'CA', 'GB', 'DE', 'FR'];
    const assets = assetDetails.assets || [];
    
    return assets.every((asset: any) => {
      return eligibleCountries.includes(asset.country);
    });
  }

  /**
   * Check if credit rating is acceptable
   */
  private isRatingAcceptable(rating: string, minimumRating: string): boolean {
    const ratingOrder = ['AAA', 'AA+', 'AA', 'AA-', 'A+', 'A', 'A-', 'BBB+', 'BBB', 'BBB-', 'BB+', 'BB', 'BB-', 'B+', 'B', 'B-', 'CCC+', 'CCC', 'CCC-', 'CC', 'C', 'D'];
    
    const currentIndex = ratingOrder.indexOf(rating);
    const minimumIndex = ratingOrder.indexOf(minimumRating);
    
    return currentIndex !== -1 && minimumIndex !== -1 && currentIndex <= minimumIndex;
  }

  /**
   * Get latest version number for facility
   */
  private async getLatestVersion(facilityId: string): Promise<number> {
    const latest = await BorrowingBase.findOne({
      where: { facilityId },
      order: [['version', 'DESC']],
    });
    
    return latest ? latest.version : 0;
  }

  /**
   * Calculate next review date
   */
  private calculateNextReviewDate(reportingDate: Date): Date {
    const nextReview = new Date(reportingDate);
    nextReview.setMonth(nextReview.getMonth() + 3); // Quarterly review
    return nextReview;
  }

  /**
   * Expire previous borrowing base versions
   */
  private async expirePreviousVersions(
    facilityId: string,
    excludeId: string,
    transaction?: Transaction
  ): Promise<void> {
    await BorrowingBase.update(
      { status: 'expired' },
      {
        where: {
          facilityId,
          status: 'approved',
          id: { $ne: excludeId },
        },
        transaction,
      }
    );
  }

  /**
   * Get expired borrowing bases requiring update
   */
  async getExpiredBorrowingBases(): Promise<BorrowingBase[]> {
    const today = new Date();
    
    return await BorrowingBase.findAll({
      where: {
        status: 'approved',
        nextReviewDate: { $lt: today },
      },
      include: [
        { model: CreditFacility, as: 'facility' },
      ],
    });
  }
}