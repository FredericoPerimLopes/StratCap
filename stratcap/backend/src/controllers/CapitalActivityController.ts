import { Request, Response } from 'express';
import { validationResult } from 'express-validator';
import CapitalActivity from '../models/CapitalActivity';
import { writableFields } from '../middleware/writableFields';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import Fund from '../models/Fund';
import InvestorEntity from '../models/InvestorEntity';
import InvestorClass from '../models/InvestorClass';
import Commitment from '../models/Commitment';
import CapitalCallService from '../services/CapitalCallService';
import DistributionService from '../services/DistributionService';
import AllocationService from '../services/AllocationService';
import NotificationService from '../services/NotificationService';
import { AppError } from '../middleware/errorHandler';
import { holdForApproval } from '../services/governance/gate';
import { capitalActivityActionType, capitalActivityApprovalInput } from '../services/governance/builtInActions';
import { pageInfo, sendError, sendOk } from '../utils/respond';

/**
 * Map service errors to HTTP status codes: AppError keeps its status, "not found" becomes 404.
 */
const sendActivityError = (res: Response, error: unknown, fallbackMessage: string) => {
  if (error instanceof AppError) {
    return sendError(res, error.statusCode, error.message);
  }
  if ((error as any)?.name === 'SequelizeUniqueConstraintError') {
    return sendError(res, 409, 'A capital activity with this event number already exists for this fund');
  }
  const message = error instanceof Error ? error.message : fallbackMessage;
  const status = /not found/i.test(message) ? 404 : 500;
  return sendError(res, status, message || fallbackMessage);
};

/** Parse a positive integer route id, or null if it isn't one */
const parseId = (raw: unknown): number | null => {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
};

export const PROTECTED_ACTIVITY_FIELDS = [
  'id', 'fundId', 'eventType', 'status', 'approvedBy', 'approvedAt', 'completedAt', 'metadata', 'createdAt', 'updatedAt',
];
/** What PUT /capital-activities/:id may change. */
const EDITABLE_ACTIVITY_FIELDS = [
  'eventNumber', 'eventDate', 'dueDate', 'description', 'totalAmount', 'baseAmount', 'feeAmount', 'expenseAmount',
  'currency', 'purpose', 'notices', 'calculations', 'notes',
];

const COMMITMENT_INCLUDE = {
  model: Commitment,
  as: 'commitments',
  include: [
    { model: InvestorEntity, as: 'investorEntity' },
    { model: InvestorClass, as: 'investorClass' },
  ],
};

class CapitalActivityController {
  private capitalCallService: CapitalCallService;
  private distributionService: DistributionService;
  private allocationService: AllocationService;
  private notificationService: NotificationService;

  constructor() {
    this.capitalCallService = new CapitalCallService();
    this.distributionService = new DistributionService();
    this.allocationService = new AllocationService();
    this.notificationService = new NotificationService();
  }

  /**
   * Get all capital activities for a fund
   */
  async getCapitalActivities(req: Request, res: Response) {
    try {
      // Served at /funds/:fundId/capital-activities and at /capital-activities,
      // where the fund is optional (?fundId=) and omitting it lists every fund's activities.
      const fundId = req.params.fundId ?? req.query.fundId;
      const { eventType, status, page = 1, limit = 20 } = req.query;

      const whereClause: any = {};
      if (fundId !== undefined) {
        const parsedFundId = parseInt(String(fundId));
        if (isNaN(parsedFundId)) {
          return sendError(res, 400, 'Invalid fund ID provided');
        }
        whereClause.fundId = parsedFundId;
      }
      
      if (eventType) {
        whereClause.eventType = eventType;
      }
      
      if (status) {
        whereClause.status = status;
      }

      const offset = (parseInt(page as string) - 1) * parseInt(limit as string);

      const { rows: activities, count } = await CapitalActivity.findAndCountAll({
        where: whereClause,
        include: [
          {
            model: Fund,
            as: 'fund',
          },
        ],
        order: [['eventDate', 'DESC']],
        limit: parseInt(limit as string),
        offset,
      });

      return sendOk(res, activities, { pagination: pageInfo(parseInt(page as string), parseInt(limit as string), count) });
    } catch (error) {
      console.error('Error fetching capital activities:', error);
      return sendError(res, 500, 'Failed to fetch capital activities');
    }
  }

  /**
   * Get specific capital activity with allocations
   */
  async getCapitalActivity(req: Request, res: Response) {
    try {
      const { id } = req.params;

      const activity = parseId(id) === null ? null : await CapitalActivity.findByPk(parseId(id)!, {
        include: [
          {
            model: Fund,
            as: 'fund',
          },
        ],
      });

      if (!activity) {
        return sendError(res, 404, 'Capital activity not found');
      }

      // Get allocations based on activity type
      let allocations;
      if (activity.eventType === 'capital_call') {
        allocations = await CapitalAllocation.findAll({
          where: { capitalActivityId: activity.id },
          include: [
            {
              model: InvestorEntity,
              as: 'investorEntity',
            },
            {
              model: InvestorClass,
              as: 'investorClass',
            },
            {
              model: Commitment,
              as: 'commitment',
            },
          ],
        });
      } else if (activity.eventType === 'distribution') {
        allocations = await DistributionAllocation.findAll({
          where: { capitalActivityId: activity.id },
          include: [
            {
              model: InvestorEntity,
              as: 'investorEntity',
            },
            {
              model: InvestorClass,
              as: 'investorClass',
            },
            {
              model: Commitment,
              as: 'commitment',
            },
          ],
        });
      }

      return sendOk(res, { activity, allocations: allocations || [] });
    } catch (error) {
      console.error('Error fetching capital activity:', error);
      return sendError(res, 500, 'Failed to fetch capital activity');
    }
  }

  /**
   * Create a new capital call
   */
  async createCapitalCall(req: Request, res: Response) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return sendError(res, 400, 'Validation failed', errors.array());
      }

      const userId = (req as any).user?.id;
      if (!userId) {
        return sendError(res, 401, 'User not authenticated');
      }

      const capitalCallRequest = {
        ...req.body,
        createdBy: userId,
      };

      const result = await this.capitalCallService.createCapitalCall(capitalCallRequest);

      return sendOk(res, result, { status: 201 });
    } catch (error) {
      console.error('Error creating capital call:', error);
      return sendActivityError(res, error, 'Failed to create capital call');
    }
  }

  /**
   * Create a new distribution
   */
  async createDistribution(req: Request, res: Response) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return sendError(res, 400, 'Validation failed', errors.array());
      }

      const userId = (req as any).user?.id;
      if (!userId) {
        return sendError(res, 401, 'User not authenticated');
      }

      const distributionRequest = {
        ...req.body,
        createdBy: userId,
      };

      const result = await this.distributionService.createDistribution(distributionRequest);

      return sendOk(res, result, { status: 201 });
    } catch (error) {
      console.error('Error creating distribution:', error);
      return sendActivityError(res, error, 'Failed to create distribution');
    }
  }

  /**
   * Approve a capital activity
   */
  async approveCapitalActivity(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const userId = (req as any).user?.id;

      if (!userId) {
        return sendError(res, 401, 'User not authenticated');
      }

      const activity = parseId(id) === null ? null : await CapitalActivity.findByPk(parseId(id)!);
      if (!activity) {
        return sendError(res, 404, 'Capital activity not found');
      }

      // Maker-checker: with the policy on, park the approval for a second user (202) instead.
      if (await holdForApproval(req as any, res, capitalActivityActionType(activity), () => capitalActivityApprovalInput(activity))) return res;

      if (activity.eventType === 'capital_call') {
        await this.capitalCallService.approveCapitalCall(activity.id, userId);
      } else if (activity.eventType === 'distribution') {
        await this.distributionService.approveDistribution(activity.id, userId);
      } else {
        return sendError(res, 400, 'Invalid activity type for approval');
      }

      return sendOk(res, null, { message: 'Capital activity approved successfully' });
    } catch (error) {
      console.error('Error approving capital activity:', error);
      return sendActivityError(res, error, 'Failed to approve capital activity');
    }
  }

  /**
   * Update capital allocation payment
   */
  async updateCapitalAllocationPayment(req: Request, res: Response) {
    try {
      const allocationId = parseId(req.params.allocationId);
      const { paidAmount, paidDate, notes } = req.body;

      if (allocationId === null || !(await CapitalAllocation.findByPk(allocationId))) {
        return sendError(res, 404, 'Capital allocation not found');
      }

      await this.capitalCallService.recordCapitalCallPayment(
        allocationId,
        paidAmount,
        new Date(paidDate),
        notes,
        (req as any).user?.id
      );

      return sendOk(res, null, { message: 'Capital allocation payment updated successfully' });
    } catch (error) {
      console.error('Error updating capital allocation payment:', error);
      return sendActivityError(res, error, 'Failed to update payment');
    }
  }

  /**
   * Update distribution allocation payment
   */
  async updateDistributionAllocationPayment(req: Request, res: Response) {
    try {
      const allocationId = parseId(req.params.allocationId);
      const { paymentDate, notes } = req.body;

      if (allocationId === null || !(await DistributionAllocation.findByPk(allocationId))) {
        return sendError(res, 404, 'Distribution allocation not found');
      }

      await this.allocationService.updateDistributionAllocationPayment(
        allocationId,
        new Date(paymentDate),
        notes
      );

      return sendOk(res, null, { message: 'Distribution allocation payment updated successfully' });
    } catch (error) {
      console.error('Error updating distribution allocation payment:', error);
      return sendActivityError(res, error, 'Failed to update payment');
    }
  }

  /**
   * Get capital call summary
   */
  async getCapitalCallSummary(req: Request, res: Response) {
    try {
      const id = parseId(req.params.id);
      if (id === null || !(await CapitalActivity.findByPk(id))) {
        return sendError(res, 404, 'Capital activity not found');
      }
      const summary = await this.capitalCallService.getCapitalCallSummary(id);
      return sendOk(res, summary);
    } catch (error) {
      console.error('Error fetching capital call summary:', error);
      return sendActivityError(res, error, 'Failed to fetch summary');
    }
  }

  /**
   * Get distribution summary
   */
  async getDistributionSummary(req: Request, res: Response) {
    try {
      const id = parseId(req.params.id);
      if (id === null || !(await CapitalActivity.findByPk(id))) {
        return sendError(res, 404, 'Capital activity not found');
      }
      const summary = await this.distributionService.getDistributionSummary(id);
      return sendOk(res, summary);
    } catch (error) {
      console.error('Error fetching distribution summary:', error);
      return sendActivityError(res, error, 'Failed to fetch summary');
    }
  }

  /**
   * Get allocation history for an investor
   */
  async getInvestorAllocationHistory(req: Request, res: Response) {
    try {
      const { investorId } = req.params;
      const { fundId } = req.query;

      const history = await this.allocationService.getInvestorAllocationHistory(
        parseInt(investorId),
        fundId ? parseInt(fundId as string) : undefined
      );

      return sendOk(res, history);
    } catch (error) {
      console.error('Error fetching investor allocation history:', error);
      return sendActivityError(res, error, 'Failed to fetch allocation history');
    }
  }

  /**
   * Get fund allocation metrics
   */
  async getFundAllocationMetrics(req: Request, res: Response) {
    try {
      const { fundId } = req.params;
      const metrics = await this.allocationService.getFundAllocationMetrics(parseInt(fundId));
      return sendOk(res, metrics);
    } catch (error) {
      console.error('Error fetching fund allocation metrics:', error);
      return sendActivityError(res, error, 'Failed to fetch metrics');
    }
  }

  /**
   * Send capital call reminder
   */
  async sendCapitalCallReminder(req: Request, res: Response) {
    try {
      const allocationId = parseId(req.params.allocationId);
      if (allocationId === null || !(await CapitalAllocation.findByPk(allocationId))) {
        return sendError(res, 404, 'Capital allocation not found');
      }

      await this.notificationService.sendCapitalCallReminder(allocationId);
      
      return sendOk(res, null, { message: 'Reminder sent successfully' });
    } catch (error) {
      console.error('Error sending reminder:', error);
      return sendActivityError(res, error, 'Failed to send reminder');
    }
  }

  /**
   * Get notification history for an allocation
   */
  async getNotificationHistory(req: Request, res: Response) {
    try {
      const { type } = req.params;
      const allocationId = parseId(req.params.allocationId);
      const allocationModel: any = type === 'distribution' ? DistributionAllocation : CapitalAllocation;
      if (allocationId === null || !(await allocationModel.findByPk(allocationId))) {
        return sendError(res, 404, 'Allocation not found');
      }

      const history = await this.notificationService.getNotificationHistory(
        allocationId,
        type as 'capital' | 'distribution'
      );
      
      return sendOk(res, history);
    } catch (error) {
      console.error('Error fetching notification history:', error);
      return sendActivityError(res, error, 'Failed to fetch notification history');
    }
  }

  /**
   * Validate allocation amounts
   */
  async validateAllocations(req: Request, res: Response) {
    try {
      const { allocations } = req.body;
      
      const validationResults = await this.allocationService.validateAllocations(allocations);
      
      return sendOk(res, validationResults);
    } catch (error) {
      console.error('Error validating allocations:', error);
      return sendActivityError(res, error, 'Failed to validate allocations');
    }
  }

  /**
   * Process distribution payments
   */
  async processDistributionPayments(req: Request, res: Response) {
    try {
      const id = parseId(req.params.id);
      const { paymentDate } = req.body;

      if (id === null) {
        return sendError(res, 404, 'Capital activity not found');
      }

      await this.distributionService.processDistributionPayments(
        id,
        paymentDate ? new Date(paymentDate) : new Date()
      );

      return sendOk(res, null, { message: 'Distribution payments processed successfully' });
    } catch (error) {
      console.error('Error processing distribution payments:', error);
      return sendActivityError(res, error, 'Failed to process payments');
    }
  }

  /**
   * Cancel a capital activity
   */
  async cancelCapitalActivity(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const { reason } = req.body;

      const activity = parseId(id) === null ? null : await CapitalActivity.findByPk(parseId(id)!);
      if (!activity) {
        return sendError(res, 404, 'Capital activity not found');
      }

      if (activity.status === 'completed') {
        return sendError(res, 400, 'Cannot cancel completed activity');
      }

      await activity.update({
        status: 'cancelled',
        notes: reason || 'Activity cancelled',
      });

      // Update related allocations
      if (activity.eventType === 'capital_call') {
        await CapitalAllocation.update(
          { status: 'cancelled' as any },
          { where: { capitalActivityId: activity.id } }
        );
      } else if (activity.eventType === 'distribution') {
        await DistributionAllocation.update(
          { status: 'cancelled' },
          { where: { capitalActivityId: activity.id } }
        );
      }

      return sendOk(res, null, { message: 'Capital activity cancelled successfully' });
    } catch (error) {
      console.error('Error cancelling capital activity:', error);
      return sendActivityError(res, error, 'Failed to cancel activity');
    }
  }

  /**
   * Update capital activity
   */
  async updateCapitalActivity(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const updates = req.body;

      const activity = parseId(id) === null ? null : await CapitalActivity.findByPk(parseId(id)!);
      if (!activity) {
        return sendError(res, 404, 'Capital activity not found');
      }

      if (activity.status === 'completed') {
        return sendError(res, 400, 'Cannot update completed activity');
      }

      // Status and approval fields only change through /approve, /cancel and payment processing,
      // so a generic edit cannot skip the maker-checker gate or forge a governance stamp.
      const protectedFields = Object.keys(updates || {}).filter((key) => PROTECTED_ACTIVITY_FIELDS.includes(key));
      if (protectedFields.length) {
        return sendError(res, 400, `These fields cannot be changed by editing the activity: ${protectedFields.join(', ')}. Use the approve or cancel actions instead.`);
      }

      await activity.update(writableFields(CapitalActivity, updates, EDITABLE_ACTIVITY_FIELDS));

      return sendOk(res, activity);
    } catch (error) {
      console.error('Error updating capital activity:', error);
      return sendActivityError(res, error, 'Failed to update activity');
    }
  }

  /**
   * Get capital call template for a fund
   */
  async getCapitalCallTemplate(req: Request, res: Response) {
    try {
      const { fundId } = req.params;
      
      const parsedFundId = parseId(fundId);
      const fund = parsedFundId === null ? null : await Fund.findByPk(parsedFundId, {
        include: [COMMITMENT_INCLUDE],
      });

      if (!fund) {
        return sendError(res, 404, 'Fund not found');
      }

      // Generate template with fund-specific data
      const template = {
        fundId: fund.id,
        fundName: fund.name,
        fundType: fund.type,
        baseCurrency: fund.currency,
        defaultAllocationMethod: 'pro_rata',
        commitments: ((fund as any).commitments || []).map((commitment: any) => ({
          id: commitment.id,
          investorId: commitment.investorEntityId,
          investorName: commitment.investorEntity?.name || 'Unknown',
          investorClass: commitment.investorClass?.name || 'General',
          commitmentAmount: commitment.commitmentAmount,
          calledAmount: commitment.capitalCalled,
          uncalledAmount: commitment.unfundedCommitment ??
            String(Number(commitment.commitmentAmount || 0) - Number(commitment.capitalCalled || 0)),
          status: commitment.status,
        })),
        suggestedEventNumber: `CC-${new Date().getFullYear()}-${String(Date.now()).slice(-3)}`,
        defaultPurpose: 'Investment activities and fund expenses',
        reminderSettings: {
          daysBeforeDue: [30, 15, 7, 1],
          escalationDays: [3, 7],
        }
      };

      return sendOk(res, template);
    } catch (error) {
      console.error('Error generating capital call template:', error);
      return sendError(res, 500, 'Failed to generate capital call template', error instanceof Error ? error.message : 'Unknown error');
    }
  }

  /**
   * Get distribution template for a fund
   */
  async getDistributionTemplate(req: Request, res: Response) {
    try {
      const { fundId } = req.params;
      
      const parsedFundId = parseId(fundId);
      const fund = parsedFundId === null ? null : await Fund.findByPk(parsedFundId, {
        include: [COMMITMENT_INCLUDE],
      });

      if (!fund) {
        return sendError(res, 404, 'Fund not found');
      }

      // Generate distribution template with fund-specific waterfall data
      const template = {
        fundId: fund.id,
        fundName: fund.name,
        fundType: fund.type,
        baseCurrency: fund.currency,
        waterfallStructure: fund.type || 'standard',
        commitments: ((fund as any).commitments || []).map((commitment: any) => ({
          id: commitment.id,
          investorId: commitment.investorEntityId,
          investorName: commitment.investorEntity?.name || 'Unknown',
          investorClass: commitment.investorClass?.name || 'General',
          commitmentAmount: commitment.commitmentAmount,
          contributedAmount: commitment.capitalCalled,
          capitalReturned: commitment.capitalReturned || '0',
          status: commitment.status,
        })),
        distributionBreakdown: {
          returnOfCapital: 0,
          gain: 0,
          carriedInterest: 0,
          managementFees: 0,
          otherFees: 0,
          expenses: 0,
        },
        suggestedEventNumber: `DIST-${new Date().getFullYear()}-${String(Date.now()).slice(-3)}`,
        waterfallTiers: [
          {
            tier: 1,
            description: 'Return of Capital',
            percentage: 100,
            threshold: 0,
          },
          {
            tier: 2,
            description: 'Preferred Return',
            percentage: 100,
            threshold: fund.preferredReturnRate ?? 0.08,
          },
          {
            tier: 3,
            description: 'Catch-up',
            percentage: 100,
            threshold: 0,
          },
          {
            tier: 4,
            description: 'Carried Interest Split',
            percentage: fund.carriedInterestRate ?? 0.2,
            threshold: 0,
          },
        ],
      };

      return sendOk(res, template);
    } catch (error) {
      console.error('Error generating distribution template:', error);
      return sendError(res, 500, 'Failed to generate distribution template', error instanceof Error ? error.message : 'Unknown error');
    }
  }

  /**
   * Send notifications for capital activity
   */
  async sendNotifications(req: Request, res: Response) {
    try {
      const id = parseId(req.params.id);
      const { recipients = [], template, customMessage } = req.body || {};

      const activity = id === null ? null : await CapitalActivity.findByPk(id, {
        include: [
          { model: Fund, as: 'fund' },
          {
            model: CapitalAllocation,
            as: 'capitalAllocations',
            include: [
              {
                model: Commitment,
                as: 'commitment',
                include: [{ model: InvestorEntity, as: 'investorEntity' }]
              }
            ]
          },
          {
            model: DistributionAllocation,
            as: 'distributionAllocations',
            include: [
              {
                model: Commitment,
                as: 'commitment',
                include: [{ model: InvestorEntity, as: 'investorEntity' }]
              }
            ]
          }
        ]
      });

      if (!activity) {
        return sendError(res, 404, 'Capital activity not found');
      }

      // For now, return a mock result since the notification service method doesn't exist yet
      // TODO: Implement actual notification service
      console.log('Notification request:', { recipients, template, customMessage });
      const result = {
        id: 'mock-notification-id',
        sentCount: Array.isArray(recipients) ? recipients.length : 0,
        status: 'sent'
      };

      return sendOk(res, {
        notificationId: result.id,
        sentCount: result.sentCount,
        status: result.status,
      });
    } catch (error) {
      console.error('Error sending notifications:', error);
      return sendError(res, 500, 'Failed to send notifications', error instanceof Error ? error.message : 'Unknown error');
    }
  }

  /**
   * Queue official PDF Capital Call / Distribution Notices for every investor (sent asynchronously
   * by the notification worker). Recipients already queued for this notice are skipped unless force.
   */
  async dispatchNotices(req: Request, res: Response) {
    try {
      const activityId = parseId(req.params.id);
      if (!activityId) {
        return sendError(res, 400, 'Valid capital activity ID is required');
      }
      const userId = Number((req as any).user?.id);
      if (!Number.isInteger(userId) || userId <= 0) {
        return sendError(res, 401, 'Authentication required');
      }

      const force = req.body?.force;
      if (force !== undefined && typeof force !== 'boolean') {
        return sendError(res, 400, 'force must be a boolean');
      }

      // Renders and stores the PDFs, then queues one email per investor; the worker sends them.
      const result = await this.notificationService.dispatchCapitalActivityNotices(activityId, userId, { force: force === true });
      return sendOk(res, result, { status: 202 });
    } catch (error) {
      return sendActivityError(res, error, 'Failed to dispatch capital activity notices');
    }
  }
}

export default CapitalActivityController;