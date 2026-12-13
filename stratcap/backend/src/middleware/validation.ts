import { Request, Response, NextFunction } from 'express';
import Joi from 'joi';
import { validationResult } from 'express-validator';
import { AppError } from './errorHandler';

const formatJoiError = (error: Joi.ValidationError): string =>
  error.details.map((detail) => detail.message).join(', ');

// Express 4 lets req.query be reassigned; fall back to mutating it in place
// in case it is ever exposed through a getter.
const replaceQuery = (req: Request, value: Record<string, any>): void => {
  try {
    (req as any).query = value;
  } catch {
    // ignore and mutate below
  }
  if ((req as any).query !== value) {
    const current = (req as any).query as Record<string, any>;
    Object.keys(current).forEach((key) => delete current[key]);
    Object.assign(current, value);
  }
};

export const validate = (schema: Joi.ObjectSchema) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const { error, value } = schema.validate(req.body ?? {}, {
      abortEarly: false,
      stripUnknown: true,
    });

    if (error) {
      return next(new AppError(formatJoiError(error), 400));
    }

    req.body = value;
    next();
  };
};

export const validateParams = (schema: Joi.ObjectSchema) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const { error, value } = schema.validate(req.params, {
      abortEarly: false,
    });

    if (error) {
      return next(new AppError(formatJoiError(error), 400));
    }

    req.params = value;
    next();
  };
};

export const validateQuery = (schema: Joi.ObjectSchema) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const { error, value } = schema.validate(req.query, {
      abortEarly: false,
    });

    if (error) {
      return next(new AppError(formatJoiError(error), 400));
    }

    replaceQuery(req, value);
    next();
  };
};

// Finishes an express-validator chain: turns collected errors into a 400.
export const handleExpressValidator = (req: Request, _res: Response, next: NextFunction): void => {
  const result = validationResult(req);
  if (!result.isEmpty()) {
    const message = result
      .array()
      .map((e: any) => e.msg)
      .join(', ');
    return next(new AppError(message, 400));
  }
  next();
};

// ---- Field helpers -------------------------------------------------------

/**
 * Wraps a custom rule so a thrown Error reads as '"field" <reason>' instead of
 * Joi's default '"field" failed custom validation because <reason>'.
 */
const rule = (fn: (value: any) => any): Joi.CustomValidator => (value, helpers) => {
  try {
    return fn(value);
  } catch (err) {
    return helpers.message({ custom: `{{#label}} ${(err as Error).message}` });
  }
};

const DECIMAL_RE = /^-?\d+(\.\d+)?$/;

const toDecimalString = (value: unknown): string | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && DECIMAL_RE.test(value.trim())) return value.trim();
  return null;
};

/** A decimal given as a number or numeric string, normalized to a string. */
const decimal = (opts: { min?: number; max?: number; positive?: boolean } = {}) =>
  Joi.any().custom(rule((value) => {
    const str = toDecimalString(value);
    if (str === null) throw new Error('must be a number');
    const n = Number(str);
    if (opts.positive && n <= 0) throw new Error('must be greater than 0');
    if (opts.min !== undefined && n < opts.min) throw new Error(`must be at least ${opts.min}`);
    if (opts.max !== undefined && n > opts.max) throw new Error(`must be at most ${opts.max}`);
    return str;
  }));

/** A rate expressed as a decimal fraction, e.g. 0.02 for 2%. */
const rate = () => decimal({ min: 0, max: 1 });

/** Optional field where '' or null mean "no value" and are stored as null. */
const nullable = (schema: Joi.Schema) =>
  Joi.any().custom(rule((value) => {
    if (value === null || (typeof value === 'string' && value.trim() === '')) return null;
    const { error, value: validated } = schema.validate(value);
    if (error) throw new Error(error.details[0].message.replace(/^"value" /, ''));
    return validated;
  }));

const optionalText = () => nullable(Joi.string().trim());

const currency = () => Joi.string().trim().uppercase().pattern(/^[A-Z]{3}$/).messages({
  'string.pattern.base': '{{#label}} must be a 3-letter currency code such as USD',
});

/** Fiscal year end as MM-DD; a full YYYY-MM-DD date is reduced to MM-DD. */
const fiscalYearEnd = () =>
  Joi.string().trim().custom(rule((value: string) => {
    const match = /^(?:\d{4}-)?(\d{2})-(\d{2})$/.exec(value);
    if (!match) throw new Error('must be MM-DD or YYYY-MM-DD');
    const month = Number(match[1]);
    const day = Number(match[2]);
    const daysInMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) {
      throw new Error('is not a valid month and day');
    }
    return `${match[1]}-${match[2]}`;
  }));

const id = () => Joi.number().integer().positive();

const FUND_ASSET_CLASSES = ['private_equity', 'real_estate', 'hedge_fund', 'credit', 'infrastructure', 'multi_strategy'];
const FUND_LIQUIDITY_STRUCTURES = ['closed_end', 'open_end', 'evergreen', 'interval'];
const FUND_TAX_STRUCTURES = ['partnership', 'reit', 'corp', 'blocker', 'offshore', 'other'];

/** Optional multi-strategy fields shared by createFund and updateFund. */
const fundStrategyFields = () => ({
  assetClass: Joi.string().valid(...FUND_ASSET_CLASSES),
  liquidityStructure: Joi.string().valid(...FUND_LIQUIDITY_STRUCTURES),
  parentFundId: nullable(id()),
  taxStructure: nullable(Joi.string().valid(...FUND_TAX_STRUCTURES)),
});

// Common validation schemas
export const schemas = {
  // Auth schemas
  register: Joi.object({
    email: Joi.string().email().required(),
    password: Joi.string().min(8).required(),
    firstName: Joi.string().required(),
    lastName: Joi.string().required(),
    // The service refuses 'admin' unless the caller is an authenticated admin.
    role: Joi.string().valid('admin', 'manager', 'analyst', 'viewer').default('viewer'),
  }),

  login: Joi.object({
    email: Joi.string().email().required(),
    password: Joi.string().required(),
    mfaToken: Joi.string().trim(),
  }),

  changePassword: Joi.object({
    currentPassword: Joi.string().required(),
    newPassword: Joi.string().min(8).required(),
  }),

  resetPassword: Joi.object({
    token: Joi.string().required(),
    password: Joi.string().min(8).required(),
  }),

  // Common schemas
  id: Joi.object({
    id: Joi.number().integer().positive().required(),
  }),

  pagination: Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
    sort: Joi.string(),
    order: Joi.string().lowercase().valid('asc', 'desc'),
    search: Joi.string().allow(''),
    fundFamilyId: id(),
    fundId: id(),
    investorEntityId: id(),
    investorClassId: id(),
    status: Joi.string().allow(''),
    vintage: Joi.number().integer().min(1900).max(2100),
    type: Joi.string().allow(''),
    domicile: Joi.string().allow(''),
    kycStatus: Joi.string().allow(''),
    amlStatus: Joi.string().allow(''),
  }).unknown(true),

  // Fund schemas
  createFundFamily: Joi.object({
    name: Joi.string().trim().required(),
    code: Joi.string().trim().required(),
    description: optionalText(),
    managementCompany: Joi.string().trim().required(),
    primaryCurrency: currency().default('USD'),
    fiscalYearEnd: fiscalYearEnd().default('12-31'),
    status: Joi.string().valid('active', 'inactive', 'archived'),
    settings: Joi.object(),
  }),

  updateFundFamily: Joi.object({
    name: Joi.string().trim(),
    code: Joi.string().trim(),
    description: optionalText(),
    managementCompany: Joi.string().trim(),
    primaryCurrency: currency(),
    fiscalYearEnd: fiscalYearEnd(),
    status: Joi.string().valid('active', 'inactive', 'archived'),
    settings: Joi.object(),
  }),

  createFund: Joi.object({
    fundFamilyId: id().required(),
    name: Joi.string().trim().required(),
    code: Joi.string().trim().required(),
    type: Joi.string().valid('master', 'feeder', 'parallel', 'subsidiary').required(),
    vintage: Joi.number().integer().min(1900).max(2100).required(),
    targetSize: decimal({ positive: true }).required(),
    hardCap: nullable(decimal({ positive: true })),
    managementFeeRate: rate().required(),
    carriedInterestRate: rate().required(),
    preferredReturnRate: rate().required(),
    investmentPeriodEnd: nullable(Joi.date()),
    termEnd: nullable(Joi.date()),
    extensionPeriods: nullable(Joi.number().integer().min(0)),
    extensionLength: nullable(Joi.number().integer().min(0)),
    currency: currency().default('USD'),
    status: Joi.string().valid('fundraising', 'investing', 'harvesting', 'closed'),
    settings: Joi.object(),
    ...fundStrategyFields(),
  }),

  // Investor schemas
  createInvestor: Joi.object({
    name: Joi.string().trim().required(),
    legalName: Joi.string().trim().required(),
    type: Joi.string().valid('individual', 'institution', 'fund', 'trust', 'other').required(),
    domicile: Joi.string().trim().uppercase().length(2).required(),
    accreditedInvestor: Joi.boolean().default(false),
    qualifiedPurchaser: Joi.boolean().default(false),
    entityType: optionalText(),
    taxId: optionalText(),
    registrationNumber: optionalText(),
    taxResidence: nullable(Joi.string().trim().uppercase().length(2)),
    address: optionalText(),
    city: optionalText(),
    state: optionalText(),
    postalCode: optionalText(),
    country: optionalText(),
    primaryContact: optionalText(),
    primaryEmail: nullable(Joi.string().trim().email()),
    primaryPhone: optionalText(),
    notes: optionalText(),
    // KYC/AML status is deliberately absent: new investors start pending and
    // are approved only through the kyc-status and aml-status endpoints.
    metadata: Joi.object(),
  }),

  // Investor class schemas
  createInvestorClass: Joi.object({
    // Optional here because nested routes take the fund from the URL.
    fundId: id(),
    name: Joi.string().trim().required(),
    code: Joi.string().trim().uppercase().pattern(/^[A-Z0-9_-]+$/).required(),
    description: optionalText(),
    managementFeeRate: rate(),
    carriedInterestRate: rate(),
    preferredReturnRate: rate(),
    catchUpRate: nullable(rate()),
    feeSchedule: Joi.object().allow(null),
    waterfallStructure: Joi.object().allow(null),
    minCommitment: nullable(decimal({ min: 0 })),
    maxCommitment: nullable(decimal({ min: 0 })),
    isDefault: Joi.boolean(),
    priority: Joi.number().integer().min(0),
    settings: Joi.object(),
  }),

  updateInvestorClass: Joi.object({
    name: Joi.string().trim(),
    code: Joi.string().trim().uppercase().pattern(/^[A-Z0-9_-]+$/),
    description: optionalText(),
    managementFeeRate: rate(),
    carriedInterestRate: rate(),
    preferredReturnRate: rate(),
    catchUpRate: nullable(rate()),
    feeSchedule: Joi.object().allow(null),
    waterfallStructure: Joi.object().allow(null),
    minCommitment: nullable(decimal({ min: 0 })),
    maxCommitment: nullable(decimal({ min: 0 })),
    isDefault: Joi.boolean(),
    priority: Joi.number().integer().min(0),
    settings: Joi.object(),
  }),

  // Commitment schemas
  createCommitment: Joi.object({
    fundId: Joi.number().integer().positive().required(),
    investorEntityId: Joi.number().integer().positive().required(),
    investorClassId: Joi.number().integer().positive().required(),
    commitmentAmount: Joi.string().required(),
    commitmentDate: Joi.date().required(),
    closingId: Joi.number().integer().positive(),
    sideLetterTerms: Joi.object(),
    feeOverrides: Joi.object(),
    notes: Joi.string(),
    metadata: Joi.object(),
  }),

  // Capital Activity schemas
  createCapitalActivity: Joi.object({
    fundId: Joi.number().integer().positive().required(),
    eventType: Joi.string().valid('capital_call', 'distribution', 'equalization', 'reallocation').required(),
    eventNumber: Joi.string().required(),
    eventDate: Joi.date().required(),
    dueDate: Joi.date(),
    description: Joi.string().required(),
    totalAmount: Joi.string().required(),
    baseAmount: Joi.string(),
    feeAmount: Joi.string(),
    expenseAmount: Joi.string(),
    currency: Joi.string().length(3).default('USD'),
    purpose: Joi.string(),
    notices: Joi.object(),
    calculations: Joi.object(),
    notes: Joi.string(),
    metadata: Joi.object(),
  }),

  // Update schemas
  updateFund: Joi.object({
    fundFamilyId: id(),
    name: Joi.string().trim(),
    code: Joi.string().trim(),
    type: Joi.string().valid('master', 'feeder', 'parallel', 'subsidiary'),
    vintage: Joi.number().integer().min(1900).max(2100),
    targetSize: decimal({ positive: true }),
    hardCap: nullable(decimal({ positive: true })),
    managementFeeRate: rate(),
    carriedInterestRate: rate(),
    preferredReturnRate: rate(),
    investmentPeriodEnd: nullable(Joi.date()),
    termEnd: nullable(Joi.date()),
    extensionPeriods: nullable(Joi.number().integer().min(0)),
    extensionLength: nullable(Joi.number().integer().min(0)),
    currency: currency(),
    status: Joi.string().valid('fundraising', 'investing', 'harvesting', 'closed'),
    settings: Joi.object(),
    ...fundStrategyFields(),
  }),

  updateInvestor: Joi.object({
    name: Joi.string().trim(),
    legalName: Joi.string().trim(),
    type: Joi.string().valid('individual', 'institution', 'fund', 'trust', 'other'),
    domicile: Joi.string().trim().uppercase().length(2),
    accreditedInvestor: Joi.boolean(),
    qualifiedPurchaser: Joi.boolean(),
    entityType: optionalText(),
    taxId: optionalText(),
    registrationNumber: optionalText(),
    taxResidence: nullable(Joi.string().trim().uppercase().length(2)),
    address: optionalText(),
    city: optionalText(),
    state: optionalText(),
    postalCode: optionalText(),
    country: optionalText(),
    primaryContact: optionalText(),
    primaryEmail: nullable(Joi.string().trim().email()),
    primaryPhone: optionalText(),
    notes: optionalText(),
    // KYC/AML status changes go through the kyc-status and aml-status endpoints.
    metadata: Joi.object(),
  }),

  updateCommitment: Joi.object({
    commitmentAmount: Joi.string(),
    commitmentDate: Joi.date(),
    closingId: Joi.number().integer().positive(),
    status: Joi.string().valid('pending', 'active', 'suspended', 'terminated'),
    sideLetterTerms: Joi.object(),
    feeOverrides: Joi.object(),
    notes: Joi.string(),
    metadata: Joi.object(),
  }),

  // Status update schemas
  updateStatus: Joi.object({
    status: Joi.string().required(),
    reason: Joi.string()
  }),

  updateKycStatus: Joi.object({
    kycStatus: Joi.string().valid('pending', 'approved', 'rejected', 'expired').required(),
    kycDate: Joi.date()
  }),

  updateAmlStatus: Joi.object({
    amlStatus: Joi.string().valid('pending', 'approved', 'rejected', 'expired').required(),
    amlDate: Joi.date()
  }),

  // Waterfall calculation schemas
  waterfallCalculation: Joi.object({
    fundId: Joi.number().integer().positive().required(),
    distributionAmount: Joi.string().pattern(/^\d+(\.\d{1,10})?$/).required(),
    distributionDate: Joi.date().iso().required(),
    calculationType: Joi.string().valid('distribution', 'hypothetical', 'irr_analysis').default('distribution'),
    capitalActivityId: Joi.number().integer().positive().optional(),
    waterfallType: Joi.string().valid('european', 'american').optional(),
    compounding: Joi.string().valid('simple', 'compound').optional(),
    preferredReturnCompounding: Joi.string().valid('simple', 'compound').optional(),
    investmentId: Joi.number().integer().positive().optional(),
    dealCostBasis: Joi.string().pattern(/^\d+(\.\d{1,10})?$/).optional(),
    dealDate: Joi.date().iso().optional(),
    customTiers: Joi.array().items(Joi.object({
      level: Joi.number().integer().positive().required(),
      name: Joi.string().required(),
      type: Joi.string().valid('preferred_return', 'catch_up', 'carried_interest', 'promote', 'distribution').required(),
      lpAllocation: Joi.string().pattern(/^\d+(\.\d{1,4})?$/).required(),
      gpAllocation: Joi.string().pattern(/^\d+(\.\d{1,4})?$/).required(),
      threshold: Joi.string().pattern(/^\d+(\.\d{1,10})?$/).optional(),
      target: Joi.string().pattern(/^\d+(\.\d{1,10})?$/).optional(),
    })).optional(),
  }),

  hypotheticalScenarios: Joi.object({
    fundId: Joi.number().integer().positive().required(),
    scenarios: Joi.array().items(Joi.object({
      distributionAmount: Joi.string().pattern(/^\d+(\.\d{1,10})?$/).required(),
      date: Joi.date().iso().required(),
    })).min(1).max(10).required(),
  }),

  preferredReturnCalculation: Joi.object({
    capitalBase: Joi.string().pattern(/^\d+(\.\d{1,10})?$/).required(),
    annualRate: Joi.string().pattern(/^\d+(\.\d{1,4})?$/).required(),
    daysSinceContribution: Joi.number().integer().min(0).required(),
    previousPreferredPaid: Joi.string().pattern(/^\d+(\.\d{1,10})?$/).default('0'),
    availableAmount: Joi.string().pattern(/^\d+(\.\d{1,10})?$/).required(),
  }),

  carriedInterestCalculation: Joi.object({
    distributionAmount: Joi.string().pattern(/^\d+(\.\d{1,10})?$/).required(),
    carriedInterestRate: Joi.string().pattern(/^\d+(\.\d{1,4})?$/).required(),
    totalReturned: Joi.string().pattern(/^\d+(\.\d{1,10})?$/).required(),
    totalContributions: Joi.string().pattern(/^\d+(\.\d{1,10})?$/).required(),
    hurdleRate: Joi.string().pattern(/^\d+(\.\d{1,4})?$/).optional(),
    previousCarriedPaid: Joi.string().pattern(/^\d+(\.\d{1,10})?$/).optional(),
  }),

  distributionEventStatusUpdate: Joi.object({
    status: Joi.string().valid('pending', 'processed', 'paid', 'failed').required(),
    paymentDate: Joi.date().iso().optional(),
    paymentReference: Joi.string().optional(),
    notes: Joi.string().optional(),
  }),

  calculationApproval: Joi.object({
    approvalNotes: Joi.string().optional(),
  }),
};

// Waterfall-specific validation functions
export const validateWaterfallCalculation = validate(schemas.waterfallCalculation);
export const validateHypotheticalScenarios = validate(schemas.hypotheticalScenarios);
export const validatePreferredReturnCalculation = validate(schemas.preferredReturnCalculation);
export const validateCarriedInterestCalculation = validate(schemas.carriedInterestCalculation);
export const validateDistributionEventStatusUpdate = validate(schemas.distributionEventStatusUpdate);
export const validateCalculationApproval = validate(schemas.calculationApproval);