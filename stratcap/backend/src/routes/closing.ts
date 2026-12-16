import express from 'express';
import ClosingController from '../controllers/ClosingController';
import { authorize, protect } from '../middleware/auth';
import { checkRequest, field } from '../middleware/requestRules';

const router = express.Router();
const closingController = new ClosingController();

// Every closing route requires a signed-in user.
router.use(protect);
const staff = authorize('admin', 'manager', 'analyst');
const managers = authorize('admin', 'manager');

// Validation rules
const initializeClosingValidation = checkRequest({
  params: { fundId: field().int({ min: 1 }).message('Valid fund ID is required') },
  body: {
    closingType: field().oneOf(['initial', 'subsequent', 'final']).message('Closing type must be initial, subsequent, or final'),
    closingDate: field().iso8601().message('Valid closing date is required'),
  },
});

const updateStepValidation = checkRequest({
  params: {
    closingId: field().int({ min: 1 }).message('Valid closing ID is required'),
    stepNumber: field().int({ min: 1, max: 6 }).message('Step number must be between 1 and 6'),
  },
});

const equalizationValidation = checkRequest({
  params: { fundId: field().int({ min: 1 }).message('Valid fund ID is required') },
  body: {
    startDate: field().iso8601().message('Valid start date is required'),
    endDate: field().iso8601().message('Valid end date is required'),
    interestRate: field().float({ min: 0, max: 1 }).message('Interest rate must be between 0 and 1 (as decimal)'),
  },
});

const closingIdValidation = checkRequest({ params: { closingId: field().int({ min: 1 }) } });

// Routes

/**
 * @route   POST /api/closings/fund/:fundId/initialize
 * @desc    Initialize a new closing workflow
 * @access  Private
 */
router.post(
  '/fund/:fundId/initialize',
  staff,
  initializeClosingValidation,
  closingController.initializeClosing
);

/**
 * @route   GET /api/closings/:closingId/steps
 * @desc    Get closing workflow steps
 * @access  Private
 */
router.get(
  '/:closingId/steps',
  closingIdValidation,
  closingController.getClosingSteps
);

/**
 * @route   PUT /api/closings/:closingId/steps/:stepNumber
 * @desc    Update a closing workflow step
 * @access  Private
 */
router.put(
  '/:closingId/steps/:stepNumber',
  staff,
  updateStepValidation,
  closingController.updateClosingStep
);

/**
 * @route   GET /api/closings/:closingId/summary
 * @desc    Get closing summary
 * @access  Private
 */
router.get(
  '/:closingId/summary',
  closingIdValidation,
  closingController.getClosingSummary
);

/**
 * @route   GET /api/closings/:closingId/validate
 * @desc    Validate closing for completion
 * @access  Private
 */
router.get(
  '/:closingId/validate',
  closingIdValidation,
  closingController.validateClosing
);

/**
 * @route   POST /api/closings/:closingId/clone
 * @desc    Clone closing for amendment
 * @access  Private
 */
router.post(
  '/:closingId/clone',
  staff,
  closingIdValidation,
  closingController.cloneClosing
);

/**
 * @route   GET /api/closings/fund/:fundId
 * @desc    Get closings for fund
 * @access  Private
 */
router.get(
  '/fund/:fundId',
  checkRequest({
    params: { fundId: field().int({ min: 1 }) },
    query: {
      status: field().skip().oneOf(['draft', 'pending', 'completed', 'cancelled']),
      closingType: field().skip().oneOf(['initial', 'subsequent', 'final']),
      dateFrom: field().skip().iso8601(),
      dateTo: field().skip().iso8601(),
    },
  }),
  closingController.getClosingsForFund
);

/**
 * @route   POST /api/closings/fund/:fundId/equalization/calculate
 * @desc    Calculate equalization
 * @access  Private
 */
router.post(
  '/fund/:fundId/equalization/calculate',
  staff,
  equalizationValidation,
  closingController.calculateEqualization
);

/**
 * @route   POST /api/closings/fund/:fundId/equalization/apply
 * @desc    Apply equalization adjustments
 * @access  Private
 */
router.post(
  '/fund/:fundId/equalization/apply',
  managers,
  checkRequest({
    params: { fundId: field().int({ min: 1 }) },
    body: { equalizationSummary: field().object().message('Equalization summary is required') },
  }),
  closingController.applyEqualizationAdjustments
);

/**
 * @route   GET /api/closings/equalization/interest-rate/recommended
 * @desc    Get recommended equalization interest rate
 * @access  Private
 */
router.get(
  '/equalization/interest-rate/recommended',
  checkRequest({ query: { effectiveDate: field().skip().iso8601() } }),
  closingController.getRecommendedInterestRate
);

/**
 * @route   POST /api/closings/equalization/interest/calculate
 * @desc    Calculate equalization interest for specific amount
 * @access  Private
 */
router.post(
  '/equalization/interest/calculate',
  staff,
  checkRequest({
    body: {
      principal: field().float({ min: 0 }).message('Principal amount is required'),
      interestRate: field().float({ min: 0, max: 1 }).message('Valid interest rate is required'),
      startDate: field().iso8601().message('Valid start date is required'),
      endDate: field().iso8601().message('Valid end date is required'),
    },
  }),
  closingController.calculateEqualizationInterest
);

export default router;