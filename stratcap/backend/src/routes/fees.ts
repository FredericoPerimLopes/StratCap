import { Router } from 'express';
import FeeController from '../controllers/FeeController';
import { checkRequest, field } from '../middleware/requestRules';
import { authorize, protect } from '../middleware/auth';
import { publicRoute } from '../middleware/routePolicy';
import { sendOk } from '../utils/respond';

const router = Router();
const feeController = new FeeController();

// Validation schemas
const fundIdRule = () => field().int({ min: 1 }).message('Valid fund ID is required');
const calculationIdRule = () => field().int({ min: 1 }).message('Valid calculation ID is required');

const managementFeeValidation = checkRequest({
  params: { fundId: fundIdRule() },
  body: {
    periodStartDate: field().iso8601().message('Valid period start date is required'),
    periodEndDate: field().iso8601().message('Valid period end date is required'),
    basisType: field().skip().oneOf(['nav', 'commitments', 'invested_capital']).message('Invalid basis type'),
    customBasisAmount: field().skip().decimal().message('Custom basis amount must be a valid decimal'),
    isAccrual: field().skip().boolean().message('Is accrual must be a boolean'),
    useTimeWeighted: field().skip().boolean().message('Use time weighted must be a boolean'),
  },
});

const carriedInterestValidation = checkRequest({
  params: { fundId: fundIdRule() },
  body: {
    asOfDate: field().iso8601().message('Valid as of date is required'),
    distributionAmount: field().skip().decimal().message('Distribution amount must be a valid decimal'),
    useAccrualMethod: field().skip().boolean().message('Use accrual method must be a boolean'),
    onDistribution: field().skip().boolean().message('On distribution must be a boolean'),
  },
});

const trueUpValidation = checkRequest({
  params: { calculationId: calculationIdRule() },
  body: {
    actualBasisAmount: field().decimal().message('Actual basis amount is required and must be a valid decimal'),
    reason: field().string().length({ min: 10 }).message('Reason is required and must be at least 10 characters'),
  },
});

const offsetValidation = checkRequest({
  params: { calculationId: calculationIdRule() },
  body: {
    offsetType: field()
      .oneOf(['transaction_fee', 'monitoring_fee', 'consulting_fee', 'expense_reimbursement', 'other'])
      .message('Valid offset type is required'),
    offsetAmount: field().decimal().message('Offset amount is required and must be a valid decimal'),
    description: field().string().length({ min: 5 }).message('Description is required and must be at least 5 characters'),
    sourceReference: field().skip().string().message('Source reference must be a string'),
    offsetDate: field().skip().iso8601().message('Offset date must be a valid date'),
  },
});

const feeBasisValidation = checkRequest({
  params: { fundId: fundIdRule() },
  body: {
    asOfDate: field().iso8601().message('Valid as of date is required'),
    basisData: field().object().message('Basis data is required and must be an object'),
    currency: field().skip().length({ min: 3, max: 3 }).message('Currency must be a 3-character code'),
  },
});

// Health check endpoint
router.get('/health', publicRoute('liveness probe; returns no fund data'), (_req, res) => {
  sendOk(res, { timestamp: new Date().toISOString() }, { message: 'Fee service is healthy' });
});

// Everything below requires a signed-in user.
router.use(protect);
const staff = authorize('admin', 'manager', 'analyst');
const managers = authorize('admin', 'manager');

// Management Fee Routes
router.post(
  '/funds/:fundId/management-fees/calculate',
  staff,
  managementFeeValidation,
  feeController.calculateManagementFee
);

router.post(
  '/calculations/:calculationId/true-up',
  staff,
  trueUpValidation,
  feeController.createManagementFeetrueUp
);

// Carried Interest Routes
router.post(
  '/funds/:fundId/carried-interest/calculate',
  staff,
  carriedInterestValidation,
  feeController.calculateCarriedInterest
);

// Fee Calculation Management
router.get(
  '/funds/:fundId/calculations',
  checkRequest({
    params: { fundId: fundIdRule() },
    query: {
      startDate: field().skip().iso8601().message('Start date must be a valid date'),
      endDate: field().skip().iso8601().message('End date must be a valid date'),
      feeType: field().skip().oneOf(['management', 'carried_interest', 'other']).message('Invalid fee type'),
    },
  }),
  feeController.getFeeCalculations
);

router.post(
  '/calculations/:calculationId/post',
  managers,
  checkRequest({ params: { calculationId: calculationIdRule() } }),
  feeController.postFeeCalculation
);

router.post(
  '/calculations/:calculationId/reverse',
  managers,
  checkRequest({
    params: { calculationId: calculationIdRule() },
    body: { reason: field().string().length({ min: 10 }).message('Reversal reason is required and must be at least 10 characters') },
  }),
  feeController.reverseFeeCalculation
);

// Fee Offset Routes
router.post(
  '/calculations/:calculationId/offsets',
  staff,
  offsetValidation,
  feeController.createFeeOffset
);

router.post(
  '/offsets/:offsetId/approve',
  managers,
  checkRequest({
    params: { offsetId: field().int({ min: 1 }).message('Valid offset ID is required') },
    body: { userId: field().skip().int({ min: 1 }).message('Valid user ID is required') },
  }),
  feeController.approveFeeOffset
);

router.get(
  '/offsets/pending',
  checkRequest({ query: { fundId: field().skip().int({ min: 1 }).message('Fund ID must be a valid integer') } }),
  feeController.getPendingOffsets
);

router.get(
  '/funds/:fundId/offsets/summary',
  checkRequest({
    params: { fundId: fundIdRule() },
    query: { year: field().skip().int({ min: 2000, max: 2100 }).message('Year must be a valid year') },
  }),
  feeController.getOffsetSummary
);

// Fee Basis Routes
router.post(
  '/funds/:fundId/basis/snapshot',
  staff,
  feeBasisValidation,
  feeController.createFeeBasisSnapshot
);

router.get(
  '/funds/:fundId/basis/history',
  checkRequest({
    params: { fundId: fundIdRule() },
    query: {
      basisType: field().skip().oneOf(['nav', 'commitments', 'invested_capital', 'distributions']).message('Invalid basis type'),
      startDate: field().skip().iso8601().message('Start date must be a valid date'),
      endDate: field().skip().iso8601().message('End date must be a valid date'),
    },
  }),
  feeController.getFeeBasisHistory
);

// Dashboard and Summary Routes
router.get(
  '/funds/:fundId/summary',
  checkRequest({
    params: { fundId: fundIdRule() },
    query: { year: field().skip().int({ min: 2000, max: 2100 }).message('Year must be a valid year') },
  }),
  feeController.getFeeSummary
);

export default router;