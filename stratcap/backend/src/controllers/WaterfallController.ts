import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { Decimal } from 'decimal.js';
import WaterfallCalculationService from '../services/WaterfallCalculationService';
import PreferredReturnService from '../services/PreferredReturnService';
import CarriedInterestService from '../services/CarriedInterestService';
import TierAuditService from '../services/TierAuditService';
import DistributionAllocationService from '../services/DistributionAllocationService';
import WaterfallCalculation from '../models/WaterfallCalculation';
import WaterfallTier from '../models/WaterfallTier';
import DistributionEvent from '../models/DistributionEvent';
import TierAudit from '../models/TierAudit';
import Fund from '../models/Fund';
import { AppError, statusOf } from '../middleware/errorHandler';
import { holdForApproval } from '../services/governance/gate';
import { distributionPaidInput, waterfallApprovalInput } from '../services/governance/builtInActions';
import { pageInfo, sendError, sendOk } from '../utils/respond';

/**
 * Send an error response, honoring AppError status codes (404, 401, 400...) instead of always 500.
 */
const sendCaught = (res: Response, error: unknown, fallbackMessage = 'Internal server error'): void => {
  const status = statusOf(error, 500);
  if (error instanceof AppError || status !== 500) {
    sendError(res, status, (error as Error).message);
    return;
  }
  sendError(res, 500, fallbackMessage, error instanceof Error ? error.message : 'Unknown error');
};

/**
 * Resolve the authenticated user's id; never silently fall back to a hard-coded user.
 */
const requireUserId = (req: AuthRequest): number => {
  const id = Number(req.user?.id);
  if (!req.user || !Number.isFinite(id) || id <= 0) {
    throw new AppError('Authentication required', 401);
  }
  return id;
};

const WATERFALL_TYPES = ['european', 'american'] as const;
const COMPOUNDING_TYPES = ['simple', 'compound'] as const;

/** Optional non-negative Decimal from a request field; throws AppError(400) when malformed. */
const optionalDecimal = (value: unknown, field: string): Decimal | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  let d: Decimal;
  try {
    d = new Decimal(value as any);
  } catch {
    throw new AppError(`${field} must be a number`, 400);
  }
  if (!d.isFinite() || d.lt(0)) throw new AppError(`${field} must be a non-negative number`, 400);
  return d;
};

class WaterfallController {
  /**
   * Parse a calculation id and make sure the calculation exists (404 otherwise)
   */
  private async ensureCalculationExists(rawId: string): Promise<number> {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError('Waterfall calculation not found', 404);
    }
    const calculation = await WaterfallCalculation.findByPk(id);
    if (!calculation) {
      throw new AppError('Waterfall calculation not found', 404);
    }
    return id;
  }

  private waterfallService: WaterfallCalculationService;
  private preferredReturnService: PreferredReturnService;
  private carriedInterestService: CarriedInterestService;
  private tierAuditService: TierAuditService;
  private distributionAllocationService: DistributionAllocationService;

  constructor() {
    this.waterfallService = new WaterfallCalculationService();
    this.preferredReturnService = new PreferredReturnService();
    this.carriedInterestService = new CarriedInterestService();
    this.tierAuditService = new TierAuditService();
    this.distributionAllocationService = new DistributionAllocationService();
  }

  /**
   * Calculate waterfall distribution
   */
  calculateWaterfall = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const {
        fundId,
        distributionAmount,
        distributionDate,
        calculationType = 'distribution',
        capitalActivityId,
        customTiers,
        waterfallType,
        compounding,
        preferredReturnCompounding,
        investmentId,
        dealCostBasis,
        dealDate,
      } = req.body;
      const resolvedCompounding = compounding ?? preferredReturnCompounding;

      if (waterfallType !== undefined && !(WATERFALL_TYPES as readonly string[]).includes(waterfallType)) {
        sendError(res, 400, `Invalid waterfallType. Allowed: ${WATERFALL_TYPES.join(', ')}`);
        return;
      }
      if (resolvedCompounding !== undefined && !(COMPOUNDING_TYPES as readonly string[]).includes(resolvedCompounding)) {
        sendError(res, 400, `Invalid compounding. Allowed: ${COMPOUNDING_TYPES.join(', ')}`);
        return;
      }
      if (investmentId !== undefined && investmentId !== null && !(Number.isInteger(Number(investmentId)) && Number(investmentId) > 0)) {
        sendError(res, 400, 'Invalid investmentId');
        return;
      }
      if (waterfallType === 'american' && !investmentId && (dealCostBasis === undefined || dealCostBasis === null || dealCostBasis === '')) {
        sendError(res, 400, 'American (deal-by-deal) waterfall requires investmentId or dealCostBasis');
        return;
      }
      const dealCostBasisDecimal = optionalDecimal(dealCostBasis, 'dealCostBasis');
      const dealDateValue = dealDate ? new Date(dealDate) : undefined;
      if (dealDateValue && isNaN(dealDateValue.getTime())) {
        sendError(res, 400, 'Invalid dealDate');
        return;
      }

      // Validate inputs
      if (!fundId || !distributionAmount || !distributionDate) {
        sendError(res, 400, 'Missing required fields: fundId, distributionAmount, distributionDate');
        return;
      }

      const userId = requireUserId(req);

      // Validate fund exists
      const fund = await Fund.findByPk(fundId);
      if (!fund) {
        sendError(res, 404, `Fund with ID ${fundId} not found`);
        return;
      }

      // Validate distribution amount
      const distributionDecimal = new Decimal(distributionAmount);
      if (distributionDecimal.lte(0)) {
        sendError(res, 400, 'Distribution amount must be greater than 0');
        return;
      }

      // Calculate waterfall
      const result = await this.waterfallService.calculateWaterfall({
        fundId: parseInt(fundId),
        distributionAmount: distributionDecimal,
        distributionDate: new Date(distributionDate),
        calculationType,
        capitalActivityId,
        userId,
        customTiers,
        waterfallType,
        compounding: resolvedCompounding,
        investmentId: investmentId ? Number(investmentId) : undefined,
        dealCostBasis: dealCostBasisDecimal,
        dealDate: dealDateValue,
      });

      // Validate calculation
      const validation = this.waterfallService.validateCalculation(result);

      sendOk(res, {
        calculation: result.calculation,
        tiers: result.tiers.map(t => WaterfallCalculationService.formatTierMoney(t)),
        distributions: result.distributions,
        summary: {
          ...WaterfallCalculationService.formatSummaryMoney(result.summary),
          waterfallType: result.summary.waterfallType,
          compounding: result.summary.compounding,
          investmentId: result.summary.investmentId ?? null,
          clawbackExposure: result.summary.clawbackExposure ?? null,
        },
        validation,
        auditTrailCount: result.auditTrail.length,
      }, { status: 201, message: 'Waterfall calculation completed successfully' });
    } catch (error) {
      console.error('Waterfall calculation error:', error);
      sendCaught(res, error, 'Internal server error during waterfall calculation');
    }
  };

  /**
   * Get waterfall calculation by ID
   */
  getWaterfallCalculation = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { id } = req.params;

      const calculation = await WaterfallCalculation.findByPk(id, {
        include: [
          {
            model: WaterfallTier,
            as: 'tiers',
            order: [['tierLevel', 'ASC']],
          },
          {
            model: DistributionEvent,
            as: 'distributionEvents',
            include: ['investor', 'commitment'],
          },
          {
            model: TierAudit,
            as: 'tierAudits',
            order: [['stepNumber', 'ASC']],
          },
          { model: Fund, as: 'fund' },
        ],
      });

      if (!calculation) {
        sendError(res, 404, `Waterfall calculation with ID ${id} not found`);
        return;
      }

      sendOk(res, calculation);
    } catch (error) {
      console.error('Error fetching waterfall calculation:', error);
      sendCaught(res, error);
    }
  };

  /**
   * Get all waterfall calculations for a fund
   */
  getFundWaterfallCalculations = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { fundId } = req.params;
      const { status, calculationType, page = 1, limit = 10 } = req.query;

      const whereClause: any = { fundId: parseInt(fundId) };
      
      if (status) {
        whereClause.status = status;
      }
      
      if (calculationType) {
        whereClause.calculationType = calculationType;
      }

      const offset = (parseInt(page as string) - 1) * parseInt(limit as string);

      const { rows: calculations, count } = await WaterfallCalculation.findAndCountAll({
        where: whereClause,
        include: [
          { model: Fund, as: 'fund' },
          { model: WaterfallTier, as: 'tiers' },
        ],
        order: [['calculationDate', 'DESC']],
        limit: parseInt(limit as string),
        offset,
      });

      sendOk(res, calculations, { pagination: pageInfo(parseInt(page as string), parseInt(limit as string), count) });
    } catch (error) {
      console.error('Error fetching fund waterfall calculations:', error);
      sendCaught(res, error);
    }
  };

  /**
   * Create hypothetical waterfall scenarios
   */
  createHypotheticalScenarios = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { fundId, scenarios } = req.body;

      if (!fundId || !scenarios || !Array.isArray(scenarios)) {
        sendError(res, 400, 'Missing required fields: fundId, scenarios (array)');
        return;
      }

      // Validate scenarios
      for (const scenario of scenarios) {
        if (!scenario.distributionAmount || !scenario.date) {
          sendError(res, 400, 'Each scenario must have distributionAmount and date');
          return;
        }
      }

      const userId = requireUserId(req);

      // Convert scenarios to proper format
      const formattedScenarios = scenarios.map(scenario => ({
        distributionAmount: new Decimal(scenario.distributionAmount),
        date: new Date(scenario.date),
      }));

      const results = await this.waterfallService.createHypotheticalScenario(
        parseInt(fundId),
        formattedScenarios,
        userId
      );

      const formattedResults = results.map(result => ({
        calculation: result.calculation,
        summary: WaterfallCalculationService.formatSummaryMoney(result.summary),
        tierCount: result.tiers.length,
        distributionEventCount: result.distributions.length,
      }));

      sendOk(res, {
        scenarioResults: formattedResults,
        scenarioCount: results.length,
      }, { status: 201, message: 'Hypothetical scenarios calculated successfully' });
    } catch (error) {
      console.error('Error creating hypothetical scenarios:', error);
      sendCaught(res, error);
    }
  };

  /**
   * Get audit trail for calculation
   */
  getAuditTrail = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { format = 'summary' } = req.query;
      const calculationId = await this.ensureCalculationExists(req.params.calculationId);

      if (format === 'detailed') {
        const auditTrail = await this.tierAuditService.exportAuditTrail(calculationId);
        sendOk(res, auditTrail);
      } else {
        const summary = await this.tierAuditService.generateAuditSummary(calculationId);
        sendOk(res, summary);
      }
    } catch (error) {
      console.error('Error fetching audit trail:', error);
      sendCaught(res, error);
    }
  };

  /**
   * Validate waterfall calculation
   */
  validateCalculation = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const calculationId = await this.ensureCalculationExists(req.params.calculationId);

      const validation = await this.tierAuditService.validateWaterfallCalculation(calculationId);

      sendOk(res, validation);
    } catch (error) {
      console.error('Error validating calculation:', error);
      sendCaught(res, error);
    }
  };

  /**
   * Get distribution events for calculation
   */
  getDistributionEvents = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const calculationId = await this.ensureCalculationExists(req.params.calculationId);
      const { investorId, eventType, status } = req.query;

      const whereClause: any = { waterfallCalculationId: calculationId };
      
      if (investorId) {
        whereClause.investorEntityId = parseInt(investorId as string);
      }
      
      if (eventType) {
        whereClause.eventType = eventType;
      }
      
      if (status) {
        whereClause.paymentStatus = status;
      }

      const events = await DistributionEvent.findAll({
        where: whereClause,
        include: [
          { model: InvestorEntity, as: 'investor' },
          { model: Commitment, as: 'commitment' },
        ],
        order: [['investorEntityId', 'ASC'], ['eventType', 'ASC']],
      });

      sendOk(res, events);
    } catch (error) {
      console.error('Error fetching distribution events:', error);
      sendCaught(res, error);
    }
  };

  /**
   * Update distribution event status
   */
  updateDistributionEventStatus = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { eventId } = req.params;
      const { status, paymentDate, paymentReference, notes } = req.body;

      const validStatuses = ['pending', 'processed', 'paid', 'failed'];
      if (!validStatuses.includes(status)) {
        sendError(res, 400, `Invalid status. Must be one of: ${validStatuses.join(', ')}`);
        return;
      }

      const event = await DistributionEvent.findByPk(eventId);
      if (!event) {
        sendError(res, 404, `Distribution event with ID ${eventId} not found`);
        return;
      }

      if (status === 'paid' && await holdForApproval(req, res, 'waterfall_distribution_paid', () => distributionPaidInput(event, req.body))) return;

      const updateData: any = { paymentStatus: status };
      
      if (paymentDate) {
        updateData.paymentDate = new Date(paymentDate);
      }
      
      if (paymentReference) {
        updateData.paymentReference = paymentReference;
      }
      
      if (notes) {
        updateData.processingNotes = notes;
      }

      await event.update(updateData);

      sendOk(res, event, { message: 'Distribution event status updated successfully' });
    } catch (error) {
      console.error('Error updating distribution event status:', error);
      sendCaught(res, error);
    }
  };

  /**
   * Approve waterfall calculation
   */
  approveCalculation = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { calculationId } = req.params;
      const { approvalNotes } = req.body;
      const userId = requireUserId(req);

      const calculation = await WaterfallCalculation.findByPk(calculationId);
      if (!calculation) {
        sendError(res, 404, `Waterfall calculation with ID ${calculationId} not found`);
        return;
      }

      if (calculation.status !== 'calculated') {
        sendError(res, 400, 'Only calculated waterfall calculations can be approved');
        return;
      }

      // Validate calculation before approval
      const validation = await this.tierAuditService.validateWaterfallCalculation(
        parseInt(calculationId)
      );

      if (!validation.isValid) {
        sendError(res, 400, 'Cannot approve calculation with validation errors', { validationErrors: validation.issues });
        return;
      }

      // Maker-checker: with the policy on, park the approval for a second user (202) instead.
      if (await holdForApproval(req, res, 'waterfall_approval', () => waterfallApprovalInput(calculation, approvalNotes))) return;

      await calculation.update({
        status: 'approved',
        approvedBy: userId,
        approvedAt: new Date(),
        metadata: {
          ...calculation.metadata,
          approvalNotes,
          approvalTimestamp: new Date().toISOString(),
        },
      });

      sendOk(res, calculation, { message: 'Waterfall calculation approved successfully' });
    } catch (error) {
      console.error('Error approving calculation:', error);
      sendCaught(res, error);
    }
  };

  /**
   * Get allocation summary for calculation
   */
  getAllocationSummary = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const calculationId = await this.ensureCalculationExists(req.params.calculationId);

      const summary = await this.distributionAllocationService.createAllocationSummary(calculationId);

      const formattedSummary = {
        totalDistributed: summary.totalDistributed.toString(),
        lpTotal: summary.lpTotal.toString(),
        gpTotal: summary.gpTotal.toString(),
        investorBreakdown: summary.investorBreakdown.map(investor => ({
          ...investor,
          totalDistribution: investor.totalDistribution.toString(),
          eventBreakdown: investor.eventBreakdown.map(event => ({
            ...event,
            amount: event.amount.toString(),
            percentage: event.percentage.toString(),
          })),
        })),
        tierSummary: summary.tierSummary.map(tier => ({
          ...tier,
          totalDistributed: tier.totalDistributed.toString(),
          lpAmount: tier.lpAmount.toString(),
          gpAmount: tier.gpAmount.toString(),
        })),
      };

      sendOk(res, formattedSummary);
    } catch (error) {
      console.error('Error fetching allocation summary:', error);
      sendCaught(res, error);
    }
  };

  /**
   * Calculate preferred return only
   */
  calculatePreferredReturn = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const {
        capitalBase,
        annualRate,
        daysSinceContribution,
        previousPreferredPaid = '0',
        availableAmount,
        compounding = 'simple',
      } = req.body;

      if (!(COMPOUNDING_TYPES as readonly string[]).includes(compounding)) {
        sendError(res, 400, `Invalid compounding. Allowed: ${COMPOUNDING_TYPES.join(', ')}`);
        return;
      }

      if (!capitalBase || !annualRate || daysSinceContribution === undefined || !availableAmount) {
        sendError(res, 400, 'Missing required fields: capitalBase, annualRate, daysSinceContribution, availableAmount');
        return;
      }

      const result = await this.preferredReturnService.calculatePreferredReturn(
        new Decimal(capitalBase),
        new Decimal(annualRate),
        parseInt(daysSinceContribution),
        new Decimal(previousPreferredPaid),
        new Decimal(availableAmount),
        compounding
      );

      sendOk(res, {
        accruedAmount: result.accruedAmount.toString(),
        amountToDistribute: result.amountToDistribute.toString(),
        remainingAccrual: result.remainingAccrual.toString(),
        calculations: result.calculations,
      });
    } catch (error) {
      console.error('Error calculating preferred return:', error);
      sendCaught(res, error);
    }
  };

  /**
   * Calculate carried interest only
   */
  calculateCarriedInterest = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const {
        distributionAmount,
        carriedInterestRate,
        totalReturned,
        totalContributions,
        hurdleRate,
        previousCarriedPaid,
      } = req.body;

      if (!distributionAmount || !carriedInterestRate || !totalReturned || !totalContributions) {
        sendError(res, 400, 'Missing required fields: distributionAmount, carriedInterestRate, totalReturned, totalContributions');
        return;
      }

      const result = await this.carriedInterestService.calculateCarriedInterest(
        new Decimal(distributionAmount),
        new Decimal(carriedInterestRate),
        new Decimal(totalReturned),
        new Decimal(totalContributions),
        hurdleRate ? new Decimal(hurdleRate) : undefined,
        previousCarriedPaid ? new Decimal(previousCarriedPaid) : undefined
      );

      sendOk(res, {
        carriedInterestEarned: result.carriedInterestEarned.toString(),
        amountToDistribute: result.amountToDistribute.toString(),
        lpAmount: result.lpAmount.toString(),
        gpAmount: result.gpAmount.toString(),
        calculations: result.calculations,
      });
    } catch (error) {
      console.error('Error calculating carried interest:', error);
      sendCaught(res, error);
    }
  };

  /**
   * Calculate GP clawback / escrow exposure.
   *
   * With fundId, contributions, distributions, carry paid, NAV and preferred return are derived
   * from the fund's records (any of them can be overridden in the body). Without fundId the
   * caller supplies totalContributions, totalDistributions, carriedInterestPaid and
   * carriedInterestRate directly.
   */
  calculateClawback = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const body = req.body || {};
      const compounding = body.compounding;
      if (compounding !== undefined && !(COMPOUNDING_TYPES as readonly string[]).includes(compounding)) {
        throw new AppError(`Invalid compounding. Allowed: ${COMPOUNDING_TYPES.join(', ')}`, 400);
      }
      const asOfDate = body.asOfDate ? new Date(body.asOfDate) : undefined;
      if (asOfDate && isNaN(asOfDate.getTime())) {
        throw new AppError('Invalid asOfDate', 400);
      }
      const overrides = {
        totalContributions: optionalDecimal(body.totalContributions, 'totalContributions'),
        totalDistributions: optionalDecimal(body.totalDistributions, 'totalDistributions'),
        carriedInterestPaid: optionalDecimal(body.carriedInterestPaid, 'carriedInterestPaid'),
        unrealizedValue: optionalDecimal(body.unrealizedValue, 'unrealizedValue'),
        escrowBalance: optionalDecimal(body.escrowBalance, 'escrowBalance'),
        escrowPercentage: optionalDecimal(body.escrowPercentage, 'escrowPercentage'),
        gpTaxRate: optionalDecimal(body.gpTaxRate, 'gpTaxRate'),
      };

      if (body.fundId !== undefined && body.fundId !== null && body.fundId !== '') {
        const fundId = Number(body.fundId);
        if (!Number.isInteger(fundId) || fundId <= 0) throw new AppError('Invalid fundId', 400);
        const fund = await Fund.findByPk(fundId);
        if (!fund) throw new AppError(`Fund with ID ${fundId} not found`, 404);

        const exposure = await this.waterfallService.calculateFundClawback(fundId, {
          asOfDate,
          compounding,
          includeUnrealized: body.includeUnrealized !== false,
          ...Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined)),
        });
        sendOk(res, { fundId, ...exposure });
        return;
      }

      const missing = ['totalContributions', 'totalDistributions', 'carriedInterestPaid', 'carriedInterestRate']
        .filter(field => body[field] === undefined || body[field] === null || body[field] === '');
      if (missing.length > 0) {
        throw new AppError(`Provide fundId, or: ${missing.join(', ')}`, 400);
      }
      const carriedInterestRate = optionalDecimal(body.carriedInterestRate, 'carriedInterestRate')!;

      const result = await this.carriedInterestService.calculateClawback({
        totalContributions: overrides.totalContributions!,
        totalDistributions: overrides.totalDistributions!,
        carriedInterestPaid: overrides.carriedInterestPaid!,
        carriedInterestRate,
        preferredReturnAmount: optionalDecimal(body.preferredReturnAmount, 'preferredReturnAmount'),
        preferredReturnRate: optionalDecimal(body.preferredReturnRate, 'preferredReturnRate'),
        yearsOutstanding: optionalDecimal(body.yearsOutstanding, 'yearsOutstanding'),
        compounding,
        unrealizedValue: overrides.unrealizedValue,
        includeUnrealized: body.includeUnrealized !== false,
        escrowBalance: overrides.escrowBalance,
        escrowPercentage: overrides.escrowPercentage,
        gpTaxRate: overrides.gpTaxRate,
      });

      sendOk(res, {
        clawbackRequired: result.clawbackRequired.toFixed(2),
        entitledCarriedInterest: result.entitledCarriedInterest.toFixed(2),
        currentOverdistribution: result.currentOverdistribution.toFixed(2),
        netCarriedInterest: result.netCarriedInterest.toFixed(2),
        escrowBalance: result.escrowBalance.toFixed(2),
        escrowApplied: result.escrowApplied.toFixed(2),
        gpCashDue: result.gpCashDue.toFixed(2),
        calculations: result.calculations,
      });
    } catch (error) {
      if (!(error instanceof AppError) && error instanceof Error && /must be/.test(error.message)) {
        sendError(res, statusOf(error, 400), error.message);
        return;
      }
      console.error('Error calculating clawback:', error);
      sendCaught(res, error, 'Failed to calculate clawback');
    }
  };
}

// Import required models at the end to avoid circular dependencies
import InvestorEntity from '../models/InvestorEntity';
import Commitment from '../models/Commitment';

export default WaterfallController;