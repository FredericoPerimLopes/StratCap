import { Router, Request, Response, NextFunction } from 'express';
import FeeController from '../controllers/FeeController';
import { body, param, query, validationResult } from 'express-validator';
import { requireRole } from '../middleware/access';
import feeBilling from '../services/FeeBillingService';
import { AppError } from '../middleware/errorHandler';

// Ends the request with the failed checks from the chains before it, or passes on.
const rejectInvalid = (req: Request, res: Response, next: NextFunction): void => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({ errors: errors.array() });
    return;
  }
  next();
};

const router = Router();
const feeController = new FeeController();

// Validation schemas
const managementFeeValidation = [
  param('fundId').isInt({ min: 1 }).withMessage('Valid fund ID is required'),
  body('periodStartDate').isISO8601().withMessage('Valid period start date is required'),
  body('periodEndDate').isISO8601().withMessage('Valid period end date is required'),
  body('basisType').optional().isIn(['nav', 'commitments', 'invested_capital']).withMessage('Invalid basis type'),
  body('customBasisAmount').optional().isDecimal().withMessage('Custom basis amount must be a valid decimal'),
  body('isAccrual').optional().isBoolean().withMessage('Is accrual must be a boolean'),
  body('useTimeWeighted').optional().isBoolean().withMessage('Use time weighted must be a boolean'),
];

const carriedInterestValidation = [
  param('fundId').isInt({ min: 1 }).withMessage('Valid fund ID is required'),
  body('asOfDate').isISO8601().withMessage('Valid as of date is required'),
  body('distributionAmount').optional().isDecimal().withMessage('Distribution amount must be a valid decimal'),
  body('useAccrualMethod').optional().isBoolean().withMessage('Use accrual method must be a boolean'),
  body('onDistribution').optional().isBoolean().withMessage('On distribution must be a boolean'),
];

const trueUpValidation = [
  param('calculationId').isInt({ min: 1 }).withMessage('Valid calculation ID is required'),
  body('actualBasisAmount').isDecimal().withMessage('Actual basis amount is required and must be a valid decimal'),
  body('reason').isString().isLength({ min: 10 }).withMessage('Reason is required and must be at least 10 characters'),
];

const offsetValidation = [
  param('calculationId').isInt({ min: 1 }).withMessage('Valid calculation ID is required'),
  body('offsetType').isIn(['transaction_fee', 'monitoring_fee', 'consulting_fee', 'expense_reimbursement', 'other']).withMessage('Valid offset type is required'),
  body('offsetAmount').isDecimal().withMessage('Offset amount is required and must be a valid decimal'),
  body('description').isString().isLength({ min: 5 }).withMessage('Description is required and must be at least 5 characters'),
  body('sourceReference').optional().isString().withMessage('Source reference must be a string'),
  body('offsetDate').optional().isISO8601().withMessage('Offset date must be a valid date'),
];

const feeBasisValidation = [
  param('fundId').isInt({ min: 1 }).withMessage('Valid fund ID is required'),
  body('asOfDate').isISO8601().withMessage('Valid as of date is required'),
  body('basisData').isObject().withMessage('Basis data is required and must be an object'),
  body('currency').optional().isLength({ min: 3, max: 3 }).withMessage('Currency must be a 3-character code'),
];

// Management Fee Routes
router.post(
  '/funds/:fundId/management-fees/calculate',
  managementFeeValidation,
  rejectInvalid,
  feeController.calculateManagementFee
);

router.post(
  '/calculations/:calculationId/true-up',
  trueUpValidation,
  rejectInvalid,
  feeController.createManagementFeetrueUp
);

// Carried Interest Routes
router.post(
  '/funds/:fundId/carried-interest/calculate',
  carriedInterestValidation,
  rejectInvalid,
  feeController.calculateCarriedInterest
);

// Fee Calculation Management
router.get(
  '/funds/:fundId/calculations',
  [
    param('fundId').isInt({ min: 1 }).withMessage('Valid fund ID is required'),
    query('startDate').optional().isISO8601().withMessage('Start date must be a valid date'),
    query('endDate').optional().isISO8601().withMessage('End date must be a valid date'),
    query('feeType').optional().isIn(['management', 'carried_interest', 'other']).withMessage('Invalid fee type'),
  ],
  rejectInvalid,
  feeController.getFeeCalculations
);

router.post(
  '/calculations/:calculationId/post',
  requireRole('manager'),
  [param('calculationId').isInt({ min: 1 }).withMessage('Valid calculation ID is required')],
  rejectInvalid,
  feeController.postFeeCalculation
);

router.post(
  '/calculations/:calculationId/reverse',
  requireRole('manager'),
  [
    param('calculationId').isInt({ min: 1 }).withMessage('Valid calculation ID is required'),
    body('reason').isString().isLength({ min: 10 }).withMessage('Reversal reason is required and must be at least 10 characters'),
  ],
  rejectInvalid,
  feeController.reverseFeeCalculation
);

// From a posted fee to investors: each investor's share, billing in a capital call, and payment.
const calculationId = param('calculationId').isInt({ min: 1 }).withMessage('Valid calculation ID is required');
const handle = (work: (req: Request) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await work(req) });
  } catch (error) {
    if (!(error instanceof AppError)) return next(error);
    res.status(error.statusCode).json({ success: false, message: error.message, error: error.message });
  }
};

router.get('/calculations/:calculationId', [calculationId], rejectInvalid, handle((req) => feeBilling.detail(Number(req.params.calculationId))));

router.get(
  '/funds/:fundId/billable',
  [param('fundId').isInt({ min: 1 }).withMessage('Valid fund ID is required')],
  rejectInvalid,
  handle((req) => feeBilling.billableForFund(Number(req.params.fundId)))
);

router.post(
  '/calculations/:calculationId/bill',
  [
    calculationId,
    body('capitalActivityId').optional({ nullable: true }).isInt({ min: 1 }).withMessage('Capital call must be a valid ID'),
    body('eventNumber').optional({ nullable: true }).isString().isLength({ max: 50 }),
    body('eventDate').optional({ nullable: true }).isISO8601().withMessage('Call date must be a valid date'),
    body('dueDate').optional({ nullable: true }).isISO8601().withMessage('Due date must be a valid date'),
    body('description').optional({ nullable: true }).isString().isLength({ max: 255 }),
  ],
  rejectInvalid,
  handle((req) => {
    const { capitalActivityId, eventNumber, eventDate, dueDate, description } = req.body;
    return feeBilling.billFeeInCapitalCall(
      Number(req.params.calculationId),
      {
        capitalActivityId: capitalActivityId ? Number(capitalActivityId) : undefined,
        eventNumber: eventNumber || undefined,
        eventDate: eventDate || undefined,
        dueDate: dueDate || undefined,
        description: description || undefined,
      },
      (req as any).user?.id
    );
  })
);

router.post('/calculations/:calculationId/unbill', [calculationId], rejectInvalid, handle((req) => feeBilling.removeFeeFromCapitalCall(Number(req.params.calculationId))));

router.post(
  '/calculations/:calculationId/mark-paid',
  requireRole('manager'),
  [
    calculationId,
    body('paidDate').optional({ nullable: true }).isISO8601().withMessage('Paid date must be a valid date'),
    body('reference').optional({ nullable: true }).isString().isLength({ max: 255 }),
  ],
  rejectInvalid,
  handle((req) => feeBilling.markFeePaidFromFundCash(Number(req.params.calculationId), { paidDate: req.body.paidDate || undefined, reference: req.body.reference || undefined }))
);

// Fee Offset Routes
router.post(
  '/calculations/:calculationId/offsets',
  offsetValidation,
  rejectInvalid,
  feeController.createFeeOffset
);

router.post(
  '/offsets/:offsetId/approve',
  requireRole('manager'),
  [
    param('offsetId').isInt({ min: 1 }).withMessage('Valid offset ID is required'),
    body('userId').optional().isInt({ min: 1 }).withMessage('Valid user ID is required'),
  ],
  rejectInvalid,
  feeController.approveFeeOffset
);

router.get(
  '/offsets/pending',
  [query('fundId').optional().isInt({ min: 1 }).withMessage('Fund ID must be a valid integer')],
  rejectInvalid,
  feeController.getPendingOffsets
);

router.get(
  '/funds/:fundId/offsets/summary',
  [
    param('fundId').isInt({ min: 1 }).withMessage('Valid fund ID is required'),
    query('year').optional().isInt({ min: 2000, max: 2100 }).withMessage('Year must be a valid year'),
  ],
  rejectInvalid,
  feeController.getOffsetSummary
);

// Fee Basis Routes
router.post(
  '/funds/:fundId/basis/snapshot',
  feeBasisValidation,
  rejectInvalid,
  feeController.createFeeBasisSnapshot
);

router.get(
  '/funds/:fundId/basis/history',
  [
    param('fundId').isInt({ min: 1 }).withMessage('Valid fund ID is required'),
    query('basisType').optional().isIn(['nav', 'commitments', 'invested_capital', 'distributions']).withMessage('Invalid basis type'),
    query('startDate').optional().isISO8601().withMessage('Start date must be a valid date'),
    query('endDate').optional().isISO8601().withMessage('End date must be a valid date'),
  ],
  rejectInvalid,
  feeController.getFeeBasisHistory
);

// Dashboard and Summary Routes
router.get(
  '/funds/:fundId/summary',
  [
    param('fundId').isInt({ min: 1 }).withMessage('Valid fund ID is required'),
    query('year').optional().isInt({ min: 2000, max: 2100 }).withMessage('Year must be a valid year'),
  ],
  rejectInvalid,
  feeController.getFeeSummary
);

// Health check endpoint
router.get('/health', (_req, res) => {
  res.json({
    success: true,
    message: 'Fee service is healthy',
    timestamp: new Date().toISOString(),
  });
});

export default router;