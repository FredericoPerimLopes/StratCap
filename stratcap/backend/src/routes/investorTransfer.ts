import express from 'express';
import InvestorTransferController from '../controllers/InvestorTransferController';
import { authorize, protect } from '../middleware/auth';
import { handleExpressValidator } from '../middleware/validation';
import { body, param, query } from 'express-validator';

const router = express.Router();
const investorTransferController = new InvestorTransferController();

// Every transfer route requires a signed-in user.
router.use(protect);
const staff = authorize('admin', 'manager', 'analyst');
const managers = authorize('admin', 'manager');

// Validation rules
const initializeTransferValidation = [
  param('commitmentId').isInt({ min: 1 }).withMessage('Valid commitment ID is required'),
  param('transferorId').isInt({ min: 1 }).withMessage('Valid transferor ID is required'),
  body('transferType')
    .isIn(['full', 'partial'])
    .withMessage('Transfer type must be full or partial'),
  body('transferDate')
    .isISO8601()
    .withMessage('Valid transfer date is required'),
  body('effectiveDate')
    .isISO8601()
    .withMessage('Valid effective date is required'),
  body('transferReason')
    .isLength({ min: 1, max: 500 })
    .withMessage('Transfer reason is required and must be less than 500 characters'),
];

const updateStepValidation = [
  param('transferId').isInt({ min: 1 }).withMessage('Valid transfer ID is required'),
  param('stepNumber').isInt({ min: 1, max: 5 }).withMessage('Step number must be between 1 and 5'),
];

const bulkApprovalValidation = [
  body('transferIds')
    .isArray({ min: 1 })
    .withMessage('Transfer IDs array is required'),
  body('transferIds.*')
    .isInt({ min: 1 })
    .withMessage('All transfer IDs must be valid integers'),
  body('comments')
    .optional()
    .isLength({ max: 1000 })
    .withMessage('Comments must be less than 1000 characters'),
];

const TRANSFER_STATUSES = ['draft', 'submitted', 'under_review', 'approved', 'completed', 'rejected', 'cancelled'];

const createTransferValidation = [
  body('fundId').isInt({ min: 1 }).withMessage('Valid fund ID is required'),
  body('commitmentId').isInt({ min: 1 }).withMessage('Valid commitment ID is required'),
  body('transferorId').isInt({ min: 1 }).withMessage('Valid transferor ID is required'),
  body('transfereeId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Transferee ID must be a valid ID'),
  body('transferType').isIn(['full', 'partial']).withMessage('Transfer type must be full or partial'),
  body('transferAmount').optional({ values: 'falsy' }).isFloat({ min: 0 }).withMessage('Transfer amount must be a non-negative number'),
  body('transferPercentage').optional({ values: 'falsy' }).isFloat({ min: 0, max: 100 }).withMessage('Transfer percentage must be between 0 and 100'),
  body('transferDate').isISO8601().withMessage('Valid transfer date is required'),
  body('effectiveDate').isISO8601().withMessage('Valid effective date is required'),
  body('transferReason')
    .isLength({ min: 1, max: 500 })
    .withMessage('Transfer reason is required and must be less than 500 characters'),
  body('pricePerUnit').optional({ values: 'falsy' }).isFloat({ min: 0 }).withMessage('Price per unit must be a non-negative number'),
  body('totalConsideration').optional({ values: 'falsy' }).isFloat({ min: 0 }).withMessage('Total consideration must be a non-negative number'),
  body('notes').optional({ values: 'falsy' }).isString().isLength({ max: 5000 }),
];

// Routes
// Static paths come before '/:transferId' so they are not captured as an ID.

/**
 * @route   GET /api/investor-transfers
 * @desc    List transfers, optionally filtered by fundId and status
 * @access  Private
 */
router.get(
  '/',
  [
    query('fundId').optional().isInt({ min: 1 }),
    query('status').optional().isIn(TRANSFER_STATUSES),
    query('transferType').optional().isIn(['full', 'partial']),
    query('dateFrom').optional().isISO8601(),
    query('dateTo').optional().isISO8601(),
  ],
  handleExpressValidator,
  investorTransferController.listTransfers
);

/**
 * @route   POST /api/investor-transfers
 * @desc    Create a transfer from the transfer wizard's payload
 * @access  Private
 */
router.post(
  '/',
  staff,
  createTransferValidation,
  handleExpressValidator,
  investorTransferController.createTransfer
);

/**
 * @route   POST /api/investor-transfers/commitment/:commitmentId/transferor/:transferorId/initialize
 * @desc    Initialize a new investor transfer workflow
 * @access  Private
 */
router.post(
  '/commitment/:commitmentId/transferor/:transferorId/initialize',
  staff,
  initializeTransferValidation,
  handleExpressValidator,
  investorTransferController.initializeTransfer
);

/**
 * @route   GET /api/investor-transfers/fund/:fundId
 * @desc    Get transfers for fund
 * @access  Private
 */
router.get(
  '/fund/:fundId',
  [
    param('fundId').isInt({ min: 1 }),
    query('status').optional().isIn([
      'draft', 'submitted', 'under_review', 'approved', 'completed', 'rejected', 'cancelled'
    ]),
    query('transferType').optional().isIn(['full', 'partial']),
    query('transferorId').optional().isInt({ min: 1 }),
    query('transfereeId').optional().isInt({ min: 1 }),
    query('dateFrom').optional().isISO8601(),
    query('dateTo').optional().isISO8601(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  handleExpressValidator,
  investorTransferController.getTransfersForFund
);

/**
 * @route   GET /api/investor-transfers/investor/:investorId
 * @desc    Get transfers by investor
 * @access  Private
 */
router.get(
  '/investor/:investorId',
  [
    param('investorId').isInt({ min: 1 }),
    query('status').optional().isIn([
      'draft', 'submitted', 'under_review', 'approved', 'completed', 'rejected', 'cancelled'
    ]),
    query('transferType').optional().isIn(['full', 'partial']),
    query('dateFrom').optional().isISO8601(),
    query('dateTo').optional().isISO8601(),
  ],
  handleExpressValidator,
  investorTransferController.getTransfersByInvestor
);

/**
 * @route   GET /api/investor-transfers/fund/:fundId/statistics
 * @desc    Get transfer statistics
 * @access  Private
 */
router.get(
  '/fund/:fundId/statistics',
  [
    param('fundId').isInt({ min: 1 }),
    query('dateFrom').optional().isISO8601(),
    query('dateTo').optional().isISO8601(),
  ],
  handleExpressValidator,
  investorTransferController.getTransferStatistics
);

/**
 * @route   GET /api/investor-transfers/approvals/pending
 * @desc    Get pending approvals for user
 * @access  Private
 */
router.get(
  '/approvals/pending',
  [query('fundId').optional().isInt({ min: 1 })],
  handleExpressValidator,
  investorTransferController.getPendingApprovals
);

/**
 * @route   POST /api/investor-transfers/approvals/bulk
 * @desc    Bulk approve transfers
 * @access  Private
 */
router.post(
  '/approvals/bulk',
  managers,
  bulkApprovalValidation,
  handleExpressValidator,
  investorTransferController.bulkApproveTransfers
);

/**
 * @route   PUT /api/investor-transfers/:transferId/steps/:stepNumber
 * @desc    Update transfer step
 * @access  Private
 */
router.put(
  '/:transferId/steps/:stepNumber',
  staff,
  updateStepValidation,
  handleExpressValidator,
  investorTransferController.updateTransferStep
);

/**
 * @route   GET /api/investor-transfers/:transferId/summary
 * @desc    Get transfer summary
 * @access  Private
 */
router.get(
  '/:transferId/summary',
  [param('transferId').isInt({ min: 1 })],
  handleExpressValidator,
  investorTransferController.getTransferSummary
);

/**
 * @route   GET /api/investor-transfers/:transferId
 * @desc    Get transfer by ID
 * @access  Private
 */
router.get(
  '/:transferId',
  [param('transferId').isInt({ min: 1 })],
  handleExpressValidator,
  investorTransferController.getTransfer
);

/**
 * @route   POST /api/investor-transfers/:transferId/submit
 * @desc    Submit transfer for review
 * @access  Private
 */
router.post(
  '/:transferId/submit',
  staff,
  [param('transferId').isInt({ min: 1 })],
  handleExpressValidator,
  investorTransferController.submitTransfer
);

/**
 * @route   POST /api/investor-transfers/:transferId/cancel
 * @desc    Cancel transfer
 * @access  Private
 */
router.post(
  '/:transferId/cancel',
  staff,
  [
    param('transferId').isInt({ min: 1 }),
    body('reason').isLength({ min: 1, max: 500 }).withMessage('Cancellation reason is required'),
  ],
  handleExpressValidator,
  investorTransferController.cancelTransfer
);

/**
 * @route   GET /api/investor-transfers/:transferId/validate
 * @desc    Validate transfer for completion
 * @access  Private
 */
router.get(
  '/:transferId/validate',
  [param('transferId').isInt({ min: 1 })],
  handleExpressValidator,
  investorTransferController.validateTransfer
);

export default router;