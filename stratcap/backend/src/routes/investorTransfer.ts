import express from 'express';
import InvestorTransferController from '../controllers/InvestorTransferController';
import { authorize, protect } from '../middleware/auth';
import { checkRequest, field } from '../middleware/requestRules';

const router = express.Router();
const investorTransferController = new InvestorTransferController();

// Every transfer route requires a signed-in user.
router.use(protect);
const staff = authorize('admin', 'manager', 'analyst');
const managers = authorize('admin', 'manager');

// Validation rules
const TRANSFER_STATUSES = ['draft', 'submitted', 'under_review', 'approved', 'completed', 'rejected', 'cancelled'];

const initializeTransferValidation = checkRequest({
  params: {
    commitmentId: field().int({ min: 1 }).message('Valid commitment ID is required'),
    transferorId: field().int({ min: 1 }).message('Valid transferor ID is required'),
  },
  body: {
    transferType: field().oneOf(['full', 'partial']).message('Transfer type must be full or partial'),
    transferDate: field().iso8601().message('Valid transfer date is required'),
    effectiveDate: field().iso8601().message('Valid effective date is required'),
    transferReason: field().length({ min: 1, max: 500 }).message('Transfer reason is required and must be less than 500 characters'),
  },
});

const updateStepValidation = checkRequest({
  params: {
    transferId: field().int({ min: 1 }).message('Valid transfer ID is required'),
    stepNumber: field().int({ min: 1, max: 5 }).message('Step number must be between 1 and 5'),
  },
});

const bulkApprovalValidation = checkRequest({
  body: {
    transferIds: field().array({ min: 1 }).message('Transfer IDs array is required'),
    'transferIds.*': field().int({ min: 1 }).message('All transfer IDs must be valid integers'),
    comments: field().skip().length({ max: 1000 }).message('Comments must be less than 1000 characters'),
  },
});

const createTransferValidation = checkRequest({
  body: {
    fundId: field().int({ min: 1 }).message('Valid fund ID is required'),
    commitmentId: field().int({ min: 1 }).message('Valid commitment ID is required'),
    transferorId: field().int({ min: 1 }).message('Valid transferor ID is required'),
    transfereeId: field().skip('falsy').int({ min: 1 }).message('Transferee ID must be a valid ID'),
    transferType: field().oneOf(['full', 'partial']).message('Transfer type must be full or partial'),
    transferAmount: field().skip('falsy').float({ min: 0 }).message('Transfer amount must be a non-negative number'),
    transferPercentage: field().skip('falsy').float({ min: 0, max: 100 }).message('Transfer percentage must be between 0 and 100'),
    transferDate: field().iso8601().message('Valid transfer date is required'),
    effectiveDate: field().iso8601().message('Valid effective date is required'),
    transferReason: field().length({ min: 1, max: 500 }).message('Transfer reason is required and must be less than 500 characters'),
    pricePerUnit: field().skip('falsy').float({ min: 0 }).message('Price per unit must be a non-negative number'),
    totalConsideration: field().skip('falsy').float({ min: 0 }).message('Total consideration must be a non-negative number'),
    notes: field().skip('falsy').string().length({ max: 5000 }),
  },
});

const transferIdValidation = checkRequest({ params: { transferId: field().int({ min: 1 }) } });

// Routes
// Static paths come before '/:transferId' so they are not captured as an ID.

/**
 * @route   GET /api/investor-transfers
 * @desc    List transfers, optionally filtered by fundId and status
 * @access  Private
 */
router.get(
  '/',
  checkRequest({
    query: {
      fundId: field().skip().int({ min: 1 }),
      status: field().skip().oneOf(TRANSFER_STATUSES),
      transferType: field().skip().oneOf(['full', 'partial']),
      dateFrom: field().skip().iso8601(),
      dateTo: field().skip().iso8601(),
    },
  }),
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
  investorTransferController.initializeTransfer
);

/**
 * @route   GET /api/investor-transfers/fund/:fundId
 * @desc    Get transfers for fund
 * @access  Private
 */
router.get(
  '/fund/:fundId',
  checkRequest({
    params: { fundId: field().int({ min: 1 }) },
    query: {
      status: field().skip().oneOf(TRANSFER_STATUSES),
      transferType: field().skip().oneOf(['full', 'partial']),
      transferorId: field().skip().int({ min: 1 }),
      transfereeId: field().skip().int({ min: 1 }),
      dateFrom: field().skip().iso8601(),
      dateTo: field().skip().iso8601(),
      page: field().skip().int({ min: 1 }),
      limit: field().skip().int({ min: 1, max: 100 }),
    },
  }),
  investorTransferController.getTransfersForFund
);

/**
 * @route   GET /api/investor-transfers/investor/:investorId
 * @desc    Get transfers by investor
 * @access  Private
 */
router.get(
  '/investor/:investorId',
  checkRequest({
    params: { investorId: field().int({ min: 1 }) },
    query: {
      status: field().skip().oneOf(TRANSFER_STATUSES),
      transferType: field().skip().oneOf(['full', 'partial']),
      dateFrom: field().skip().iso8601(),
      dateTo: field().skip().iso8601(),
    },
  }),
  investorTransferController.getTransfersByInvestor
);

/**
 * @route   GET /api/investor-transfers/fund/:fundId/statistics
 * @desc    Get transfer statistics
 * @access  Private
 */
router.get(
  '/fund/:fundId/statistics',
  checkRequest({
    params: { fundId: field().int({ min: 1 }) },
    query: { dateFrom: field().skip().iso8601(), dateTo: field().skip().iso8601() },
  }),
  investorTransferController.getTransferStatistics
);

/**
 * @route   GET /api/investor-transfers/approvals/pending
 * @desc    Get pending approvals for user
 * @access  Private
 */
router.get(
  '/approvals/pending',
  checkRequest({ query: { fundId: field().skip().int({ min: 1 }) } }),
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
  investorTransferController.updateTransferStep
);

/**
 * @route   GET /api/investor-transfers/:transferId/summary
 * @desc    Get transfer summary
 * @access  Private
 */
router.get(
  '/:transferId/summary',
  transferIdValidation,
  investorTransferController.getTransferSummary
);

/**
 * @route   GET /api/investor-transfers/:transferId
 * @desc    Get transfer by ID
 * @access  Private
 */
router.get(
  '/:transferId',
  transferIdValidation,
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
  transferIdValidation,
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
  checkRequest({
    params: { transferId: field().int({ min: 1 }) },
    body: { reason: field().length({ min: 1, max: 500 }).message('Cancellation reason is required') },
  }),
  investorTransferController.cancelTransfer
);

/**
 * @route   GET /api/investor-transfers/:transferId/validate
 * @desc    Validate transfer for completion
 * @access  Private
 */
router.get(
  '/:transferId/validate',
  transferIdValidation,
  investorTransferController.validateTransfer
);

export default router;