import { Router } from 'express';
import CapitalActivityController from '../controllers/CapitalActivityController';
import { protect, authorize } from '../middleware/auth';
import { checkRequest, field } from '../middleware/requestRules';
// Mounted at /api: a router-level protect would also catch /api/auth/*, so each
// route lists protect itself.
const router = Router();
const capitalActivityController = new CapitalActivityController();
// `viewer` is the read-only role (LP logins and unlinked viewers): no writes on money movements.
const gpWrite = authorize('admin', 'manager', 'analyst');

// Validation schemas
const amount = () => field().decimal(2);

const createCapitalCallValidation = checkRequest(
  {
    body: {
      fundId: field().int({ min: 1 }).message('Valid fund ID is required'),
      eventNumber: field().string().notEmpty().message('Event number is required'),
      eventDate: field().iso8601().message('Valid event date is required'),
      dueDate: field().skip().iso8601().message('Valid due date is required'),
      description: field().string().notEmpty().message('Description is required'),
      totalAmount: amount().message('Valid total amount is required'),
      baseAmount: field().skip().decimal(2).message('Valid base amount is required'),
      feeAmount: field().skip().decimal(2).message('Valid fee amount is required'),
      expenseAmount: field().skip().decimal(2).message('Valid expense amount is required'),
      purpose: field().skip().string(),
      allocationMethod: field().oneOf(['pro_rata', 'custom', 'class_based']).message('Valid allocation method is required'),
      customAllocations: field().skip().array(),
      'customAllocations.*.commitmentId': field().skip().int({ min: 1 }),
      'customAllocations.*.amount': field().skip().decimal(2),
      includeClasses: field().skip().array(),
      excludeInvestors: field().skip().array(),
    },
  },
  'details'
);

const createDistributionValidation = checkRequest(
  {
    body: {
      fundId: field().int({ min: 1 }).message('Valid fund ID is required'),
      eventNumber: field().string().notEmpty().message('Event number is required'),
      eventDate: field().iso8601().message('Valid event date is required'),
      description: field().string().notEmpty().message('Description is required'),
      totalDistributionAmount: amount().message('Valid total distribution amount is required'),
      distributionBreakdown: field().object().message('Distribution breakdown is required'),
      'distributionBreakdown.returnOfCapital': amount().message('Valid return of capital is required'),
      'distributionBreakdown.gain': amount().message('Valid gain is required'),
      'distributionBreakdown.carriedInterest': amount().message('Valid carried interest is required'),
      'distributionBreakdown.managementFees': amount().message('Valid management fees is required'),
      'distributionBreakdown.otherFees': amount().message('Valid other fees is required'),
      'distributionBreakdown.expenses': amount().message('Valid expenses is required'),
      waterfallTier: field().skip().int({ min: 1 }),
      includeClasses: field().skip().array(),
      excludeInvestors: field().skip().array(),
    },
  },
  'details'
);

// Routes

/**
 * @route GET /api/funds/:fundId/capital-activities
 * @desc Get all capital activities for a fund
 * @access Private
 */
router.get(
  '/funds/:fundId/capital-activities',
  protect,
  capitalActivityController.getCapitalActivities.bind(capitalActivityController)
);

/**
 * @route GET /api/capital-activities
 * @desc Get all capital activities (paginated)
 * @access Private
 */
router.get(
  '/capital-activities',
  protect,
  capitalActivityController.getCapitalActivities.bind(capitalActivityController)
);

/**
 * @route GET /api/capital-activities/:id
 * @desc Get specific capital activity with allocations
 * @access Private
 */
router.get(
  '/capital-activities/:id',
  protect,
  capitalActivityController.getCapitalActivity.bind(capitalActivityController)
);

/**
 * @route POST /api/capital-activities/capital-calls
 * @desc Create a new capital call
 * @access Private
 */
router.post(
  '/capital-activities/capital-calls',
  protect,
  gpWrite,
  createCapitalCallValidation,
  capitalActivityController.createCapitalCall.bind(capitalActivityController)
);

/**
 * @route POST /api/capital-activities/distributions
 * @desc Create a new distribution
 * @access Private
 */
router.post(
  '/capital-activities/distributions',
  protect,
  gpWrite,
  createDistributionValidation,
  capitalActivityController.createDistribution.bind(capitalActivityController)
);

/**
 * @route PUT /api/capital-activities/:id/approve
 * @desc Approve a capital activity
 * @access Private
 */
router.put(
  '/capital-activities/:id/approve',
  protect,
  gpWrite,
  capitalActivityController.approveCapitalActivity.bind(capitalActivityController)
);

/**
 * @route PUT /api/capital-activities/:id/cancel
 * @desc Cancel a capital activity
 * @access Private
 */
router.put(
  '/capital-activities/:id/cancel',
  protect,
  gpWrite,
  capitalActivityController.cancelCapitalActivity.bind(capitalActivityController)
);

/**
 * @route PUT /api/capital-activities/:id
 * @desc Update a capital activity
 * @access Private
 */
router.put(
  '/capital-activities/:id',
  protect,
  gpWrite,
  capitalActivityController.updateCapitalActivity.bind(capitalActivityController)
);

/**
 * @route PUT /api/capital-allocations/:allocationId/payment
 * @desc Update capital allocation payment
 * @access Private
 */
router.put(
  '/capital-allocations/:allocationId/payment',
  protect,
  gpWrite,
  capitalActivityController.updateCapitalAllocationPayment.bind(capitalActivityController)
);

/**
 * @route PUT /api/distribution-allocations/:allocationId/payment
 * @desc Update distribution allocation payment
 * @access Private
 */
router.put(
  '/distribution-allocations/:allocationId/payment',
  protect,
  gpWrite,
  capitalActivityController.updateDistributionAllocationPayment.bind(capitalActivityController)
);

/**
 * @route GET /api/capital-activities/:id/capital-call-summary
 * @desc Get capital call summary
 * @access Private
 */
router.get(
  '/capital-activities/:id/capital-call-summary',
  protect,
  capitalActivityController.getCapitalCallSummary.bind(capitalActivityController)
);

/**
 * @route GET /api/capital-activities/:id/distribution-summary
 * @desc Get distribution summary
 * @access Private
 */
router.get(
  '/capital-activities/:id/distribution-summary',
  protect,
  capitalActivityController.getDistributionSummary.bind(capitalActivityController)
);

/**
 * @route POST /api/capital-activities/:id/process-distribution-payments
 * @desc Process distribution payments
 * @access Private
 */
router.post(
  '/capital-activities/:id/process-distribution-payments',
  protect,
  gpWrite,
  capitalActivityController.processDistributionPayments.bind(capitalActivityController)
);

/**
 * @route GET /api/investors/:investorId/allocation-history
 * @desc Get allocation history for an investor
 * @access Private
 */
router.get(
  '/investors/:investorId/allocation-history',
  protect,
  capitalActivityController.getInvestorAllocationHistory.bind(capitalActivityController)
);

/**
 * @route GET /api/funds/:fundId/allocation-metrics
 * @desc Get fund allocation metrics
 * @access Private
 */
router.get(
  '/funds/:fundId/allocation-metrics',
  protect,
  capitalActivityController.getFundAllocationMetrics.bind(capitalActivityController)
);

/**
 * @route POST /api/capital-allocations/:allocationId/send-reminder
 * @desc Send capital call reminder
 * @access Private
 */
router.post(
  '/capital-allocations/:allocationId/send-reminder',
  protect,
  gpWrite,
  capitalActivityController.sendCapitalCallReminder.bind(capitalActivityController)
);

/**
 * @route GET /api/allocations/:allocationId/notifications/:type
 * @desc Get notification history for an allocation
 * @access Private
 */
router.get(
  '/allocations/:allocationId/notifications/:type',
  protect,
  capitalActivityController.getNotificationHistory.bind(capitalActivityController)
);

/**
 * @route POST /api/allocations/validate
 * @desc Validate allocation amounts
 * @access Private
 */
router.post(
  '/allocations/validate',
  protect,
  gpWrite,
  capitalActivityController.validateAllocations.bind(capitalActivityController)
);

/**
 * @route GET /api/capital-activities/capital-calls/template/:fundId
 * @desc Get capital call template for a fund
 * @access Private
 */
router.get(
  '/capital-activities/capital-calls/template/:fundId',
  protect,
  capitalActivityController.getCapitalCallTemplate.bind(capitalActivityController)
);

/**
 * @route GET /api/capital-activities/distributions/template/:fundId
 * @desc Get distribution template for a fund
 * @access Private
 */
router.get(
  '/capital-activities/distributions/template/:fundId',
  protect,
  capitalActivityController.getDistributionTemplate.bind(capitalActivityController)
);

/**
 * @route POST /api/capital-activities/:id/notifications
 * @desc Send notifications for capital activity
 * @access Private
 */
router.post(
  '/capital-activities/:id/notifications',
  protect,
  gpWrite,
  capitalActivityController.sendNotifications.bind(capitalActivityController)
);

/**
 * @route POST /api/capital-activities/:id/complete
 * @desc Complete a capital activity (alias for approve)
 * @access Private
 */
router.post(
  '/capital-activities/:id/complete',
  protect,
  gpWrite,
  capitalActivityController.approveCapitalActivity.bind(capitalActivityController)
);

/**
 * @route POST /api/capital-activities/:id/approve
 * @desc Approve a capital activity (POST wrapper for PUT)
 * @access Private
 */
router.post(
  '/capital-activities/:id/approve',
  protect,
  gpWrite,
  capitalActivityController.approveCapitalActivity.bind(capitalActivityController)
);

/**
 * @route POST /api/capital-activities/:id/dispatch-notices
 * @desc Render PDF notices and email each investor allocation, logged in NotificationQueue
 * @access Private (admin, manager)
 */
router.post(
  '/capital-activities/:id/dispatch-notices',
  protect,
  gpWrite,
  authorize('admin', 'manager'),
  capitalActivityController.dispatchNotices.bind(capitalActivityController)
);

export default router;