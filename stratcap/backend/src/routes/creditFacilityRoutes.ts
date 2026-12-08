import { Router, Request, Response, NextFunction } from 'express';
import Joi from 'joi';
import { CreditFacilityController } from '../controllers/creditFacilityController';
import { protect, authorize } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';

// Rates are fractions (0.065 is 6.5%). Money is a positive amount with at most 2 decimals.
const rate = Joi.alternatives().try(Joi.number().min(0).max(1), Joi.string().pattern(/^(0(\.\d{1,6})?|1(\.0{1,6})?)$/))
  .messages({ 'alternatives.match': '{{#label}} must be a fraction between 0 and 1 (6.5% is 0.065)' });
const money = Joi.alternatives().try(Joi.number().positive(), Joi.string().pattern(/^\d+(\.\d{1,2})?$/))
  .messages({ 'alternatives.match': '{{#label}} must be a positive amount with at most 2 decimals' });
const SECURITY_TYPES = ['subscription_commitments', 'portfolio_assets', 'hybrid', 'unsecured'];

const facilityFields = {
  facilityName: Joi.string().trim().max(255),
  lender: Joi.string().trim().max(255),
  facilityType: Joi.string().valid('revolving', 'term_loan', 'bridge', 'subscription_line'),
  totalCommitment: money,
  rateType: Joi.string().valid('fixed', 'floating'),
  // For a floating rate this is the current all-in rate: benchmark fixing plus margin.
  interestRate: rate,
  benchmarkRate: Joi.string().max(50),
  margin: rate,
  commitmentFeeRate: rate,
  utilizationFeeRate: rate,
  upfrontFeeRate: rate,
  effectiveDate: Joi.date().iso(),
  maturityDate: Joi.date().iso(),
  borrowingBaseRequired: Joi.boolean(),
  covenants: Joi.object(),
  securityInterest: Joi.object({ type: Joi.string().valid(...SECURITY_TYPES) }).unknown(true),
  guarantors: Joi.array().items(Joi.string()),
  keyTerms: Joi.object(),
};

const createFacilitySchema = Joi.object({
  ...facilityFields,
  fundId: Joi.number().integer().positive().required(),
  facilityName: facilityFields.facilityName.required(),
  lender: facilityFields.lender.required(),
  facilityType: facilityFields.facilityType.required(),
  totalCommitment: facilityFields.totalCommitment.required(),
  rateType: facilityFields.rateType.required(),
  interestRate: facilityFields.interestRate.required(),
  margin: facilityFields.margin.when('rateType', { is: 'floating', then: Joi.required() }),
  benchmarkRate: facilityFields.benchmarkRate.when('rateType', { is: 'floating', then: Joi.required() }),
  effectiveDate: facilityFields.effectiveDate.required(),
  maturityDate: facilityFields.maturityDate.greater(Joi.ref('effectiveDate')).required()
    .messages({ 'date.greater': 'Maturity date must be after the effective date' }),
});

// Balances are derived on the server, so outstandingBalance and availableAmount are not accepted.
const updateFacilitySchema = Joi.object({
  ...facilityFields,
  facilityStatus: Joi.string().valid('active', 'suspended'),
}).min(1);

const text = Joi.string().trim().max(255);
const facilityId = Joi.number().integer().positive().required();

const drawdownSchema = Joi.object({
  facilityId,
  drawdownAmount: money.required(),
  purpose: text.required(),
  notes: Joi.string().trim().max(2000),
});
const approveSchema = Joi.object({ approvalNotes: text });
const rejectSchema = Joi.object({ reason: text.required() });
const fundSchema = Joi.object({ fundingDate: Joi.date().iso(), fundingReference: text });
const paydownSchema = Joi.object({
  facilityId,
  paydownAmount: money.required(),
  paymentDate: Joi.date().iso().required(),
  paydownType: Joi.string().valid('scheduled', 'voluntary', 'mandatory').default('voluntary'),
  paymentMethod: Joi.string().valid('wire', 'ach', 'check', 'internal_transfer').default('wire'),
  purpose: text,
});
const processSchema = Joi.object({ paymentReference: text });
const positionSchema = Joi.object({ asOf: Joi.date().iso(), amount: money });

// Replaces the input with the validated value, so unknown keys never reach the handler.
const validate = (part: 'body' | 'query') => (schema: Joi.ObjectSchema) =>
  (req: Request, _res: Response, next: NextFunction): void => {
    const { error, value } = schema.validate(req[part] ?? {}, { abortEarly: false, stripUnknown: true });
    if (error) return next(new AppError(error.details.map((d) => d.message).join(', '), 400));
    req[part] = value;
    next();
  };
const validateBody = validate('body');
const validateQuery = validate('query');

const router = Router();
const creditFacilityController = new CreditFacilityController();

// Apply authentication to all routes
router.use(protect);

// Credit Facility CRUD Operations
router.get('/',
  authorize('fund_manager', 'credit_admin', 'investor', 'viewer'),
  creditFacilityController.listFacilities
);

router.post('/', 
  authorize('fund_manager', 'credit_admin'), 
  validateBody(createFacilitySchema),
  creditFacilityController.createFacility
);

router.get('/fund/:fundId(\\d+)', 
  authorize('fund_manager', 'credit_admin', 'investor', 'viewer'), 
  creditFacilityController.getFacilitiesByFund
);

router.get('/:id(\\d+)', 
  authorize('fund_manager', 'credit_admin', 'investor', 'viewer'), 
  creditFacilityController.getFacility
);

router.put('/:id(\\d+)', 
  authorize('fund_manager', 'credit_admin'), 
  validateBody(updateFacilitySchema),
  creditFacilityController.updateFacility
);

router.post('/:id(\\d+)/terminate', 
  authorize('fund_manager', 'credit_admin'), 
  creditFacilityController.terminateFacility
);

// Facility Analytics
router.get('/:id(\\d+)/utilization', 
  authorize('fund_manager', 'credit_admin', 'investor', 'viewer'), 
  creditFacilityController.getFacilityUtilization
);

router.get('/:id(\\d+)/position', 
  authorize('fund_manager', 'credit_admin', 'investor', 'viewer'), 
  validateQuery(positionSchema),
  creditFacilityController.getFacilityPosition
);

router.get('/fund/:fundId(\\d+)/metrics', 
  authorize('fund_manager', 'credit_admin', 'investor', 'viewer'), 
  creditFacilityController.getCreditMetrics
);

router.get('/attention', 
  authorize('fund_manager', 'credit_admin'), 
  creditFacilityController.getFacilitiesRequiringAttention
);

// Drawdown Operations
router.post('/drawdowns', 
  authorize('fund_manager', 'credit_admin'), 
  validateBody(drawdownSchema),
  creditFacilityController.requestDrawdown
);

router.get('/:facilityId(\\d+)/drawdowns', 
  authorize('fund_manager', 'credit_admin', 'investor', 'viewer'), 
  creditFacilityController.getDrawdowns
);

router.post('/drawdowns/:id(\\d+)/approve', 
  authorize('fund_manager', 'credit_admin'), 
  validateBody(approveSchema),
  creditFacilityController.approveDrawdown
);

router.post('/drawdowns/:id(\\d+)/reject', 
  authorize('fund_manager', 'credit_admin'), 
  validateBody(rejectSchema),
  creditFacilityController.rejectDrawdown
);

router.post('/drawdowns/:id(\\d+)/cancel', 
  authorize('fund_manager', 'credit_admin'), 
  creditFacilityController.cancelDrawdown
);

router.post('/drawdowns/:id(\\d+)/fund', 
  authorize('fund_manager', 'credit_admin'), 
  validateBody(fundSchema),
  creditFacilityController.fundDrawdown
);

// Paydown Operations
router.post('/paydowns', 
  authorize('fund_manager', 'credit_admin'), 
  validateBody(paydownSchema),
  creditFacilityController.initiatePaydown
);

router.get('/:facilityId(\\d+)/paydowns', 
  authorize('fund_manager', 'credit_admin', 'investor', 'viewer'), 
  creditFacilityController.getPaydowns
);

router.post('/paydowns/:id(\\d+)/process', 
  authorize('fund_manager', 'credit_admin'), 
  validateBody(processSchema),
  creditFacilityController.processPaydown
);

router.post('/paydowns/:id(\\d+)/cancel', 
  authorize('fund_manager', 'credit_admin'), 
  creditFacilityController.cancelPaydown
);

// Borrowing Base Operations
router.post('/borrowing-base', 
  authorize('fund_manager', 'credit_admin'), 
  creditFacilityController.createBorrowingBase
);

router.post('/borrowing-base/:id(\\d+)/submit', 
  authorize('fund_manager', 'credit_admin'), 
  creditFacilityController.submitBorrowingBase
);

router.get('/borrowing-base/:id(\\d+)/summary', 
  authorize('fund_manager', 'credit_admin', 'investor', 'viewer'), 
  creditFacilityController.getBorrowingBaseSummary
);

// Fee Operations
router.get('/:id(\\d+)/fees/calculate', 
  authorize('fund_manager', 'credit_admin', 'investor', 'viewer'), 
  creditFacilityController.calculateFees
);

router.get('/:id(\\d+)/fees/accruals', 
  authorize('fund_manager', 'credit_admin', 'viewer'), 
  creditFacilityController.getDailyAccruals
);

router.get('/:id(\\d+)/fees/schedule', 
  authorize('fund_manager', 'credit_admin', 'investor', 'viewer'), 
  creditFacilityController.generateFeeSchedule
);

router.get('/:id(\\d+)/fees/effective-rate', 
  authorize('fund_manager', 'credit_admin', 'investor', 'viewer'), 
  creditFacilityController.calculateEffectiveRate
);

export default router;