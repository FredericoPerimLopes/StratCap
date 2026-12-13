import Joi from 'joi';
import { Decimal } from 'decimal.js';
import { INVESTOR_TYPE_KEYS, isEntityType } from './eligibility';

/** Application steps, in the order the form shows them. Documents are uploaded separately. */
export const SECTIONS = [
  'profile',
  'investment',
  'eligibility',
  'tax',
  'beneficial_owners',
  'source_of_funds',
  'representations',
] as const;
export type Section = (typeof SECTIONS)[number];
export const REVIEW_SECTIONS = [...SECTIONS, 'documents', 'general'] as const;

export const DOCUMENT_TYPES = ['government_id', 'formation_documents', 'proof_of_address', 'other'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export function requiredDocumentTypes(investorType: string | undefined): DocumentType[] {
  return isEntityType(investorType)
    ? ['formation_documents', 'government_id', 'proof_of_address']
    : ['government_id', 'proof_of_address'];
}

export const REPRESENTATIONS = {
  readOfferingDocuments: 'The Subscriber has received and read the private placement memorandum and the limited partnership agreement.',
  investmentIntent: 'The Subscriber is acquiring the interest for its own account for investment, not with a view to distribution.',
  riskAcknowledged: 'The Subscriber understands the interest is illiquid, may lose all value, and cannot be transferred without consent.',
  amlCompliance: 'The subscription funds are not derived from unlawful activity and the Subscriber will provide AML information on request.',
  notSanctioned: 'Neither the Subscriber nor its beneficial owners are named on a sanctions list or are senior foreign political figures, except as disclosed.',
  informationAccurate: 'The information in this application is complete and accurate, and the Subscriber will notify the Fund of any change.',
} as const;

export const TAX_CLASSIFICATIONS = [
  'individual', 'c_corporation', 's_corporation', 'partnership', 'trust_estate', 'llc_c', 'llc_s', 'llc_p', 'exempt_organization', 'other',
] as const;

export const SOURCES_OF_FUNDS = [
  'employment_income', 'business_proceeds', 'investment_returns', 'inheritance', 'sale_of_property',
  'pension_contributions', 'endowment_assets', 'fund_capital', 'other',
] as const;

const country = Joi.string().trim().uppercase().pattern(/^[A-Z]{2}$/).messages({ 'string.pattern.base': '{{#label}} must be a 2-letter country code' });
const amount = Joi.alternatives(
  Joi.string().trim().pattern(/^\d{1,18}(\.\d{1,2})?$/),
  Joi.number().min(0),
).messages({ 'alternatives.match': '{{#label}} must be a non-negative amount' });
const money = amount.allow(null, '');
const isoDate = Joi.string().isoDate().allow(null, '');

const schemas: Record<Section, Joi.ObjectSchema> = {
  profile: Joi.object({
    investorType: Joi.string().valid(...INVESTOR_TYPE_KEYS).required(),
    legalName: Joi.string().trim().min(2).max(255).required(),
    jointHolderName: Joi.when('investorType', {
      is: 'joint',
      then: Joi.string().trim().min(2).max(255).required(),
      otherwise: Joi.string().trim().max(255).allow(null, ''),
    }),
    jurisdiction: country.required(),
    dateOfBirth: isoDate,
    formationDate: isoDate,
    email: Joi.string().trim().email({ tlds: { allow: false } }).max(255).required(),
    phone: Joi.string().trim().max(40).allow(null, ''),
    address: Joi.object({
      line1: Joi.string().trim().max(255).required(),
      line2: Joi.string().trim().max(255).allow(null, ''),
      city: Joi.string().trim().max(120).required(),
      state: Joi.string().trim().max(120).allow(null, ''),
      postalCode: Joi.string().trim().max(20).required(),
      country: country.required(),
    }).required(),
    signatoryName: Joi.string().trim().min(2).max(255).required(),
    signatoryTitle: Joi.when('investorType', {
      is: Joi.valid('individual', 'joint'),
      then: Joi.string().trim().max(120).allow(null, ''),
      otherwise: Joi.string().trim().min(2).max(120).required(),
    }),
  }),
  investment: Joi.object({
    amount: amount.required(),
    investorClassId: Joi.number().integer().positive().allow(null),
  }),
  eligibility: Joi.object({
    accreditedBases: Joi.array().items(Joi.string().max(64)).max(20).default([]),
    qualifiedPurchaserBases: Joi.array().items(Joi.string().max(64)).max(20).default([]),
    netWorth: money,
    incomeYear1: money,
    incomeYear2: money,
    jointIncomeYear1: money,
    jointIncomeYear2: money,
    totalAssets: money,
    investmentsOwned: money,
    formedForPurpose: Joi.boolean().allow(null),
    licenses: Joi.array().items(Joi.string().valid('series7', 'series65', 'series82')).max(3).default([]),
    allOwnersAccredited: Joi.boolean().allow(null),
    allOwnersQualifiedPurchasers: Joi.boolean().allow(null),
    sophisticatedTrustee: Joi.boolean().allow(null),
    fiduciaryDirected: Joi.boolean().allow(null),
    regulatedInstitution: Joi.boolean().allow(null),
  }),
  tax: Joi.object({
    usPerson: Joi.boolean().required(),
    taxClassification: Joi.when('usPerson', {
      is: true,
      then: Joi.string().valid(...TAX_CLASSIFICATIONS).required(),
      otherwise: Joi.string().valid(...TAX_CLASSIFICATIONS).allow(null, ''),
    }),
    // Write-only: stored encrypted, never echoed back. Omit to keep the stored value.
    taxId: Joi.string().trim().max(40).allow(null, ''),
    countryOfTaxResidence: Joi.when('usPerson', { is: false, then: country.required(), otherwise: country.allow(null, '') }),
    foreignTinNotIssued: Joi.boolean().allow(null),
    treatyCountry: country.allow(null, ''),
    treatyArticle: Joi.string().trim().max(40).allow(null, ''),
    treatyRate: Joi.string().trim().max(10).allow(null, ''),
    backupWithholding: Joi.boolean().allow(null),
    certified: Joi.boolean().valid(true).required().messages({ 'any.only': 'The tax certification must be accepted' }),
  }),
  beneficial_owners: Joi.object({
    owners: Joi.array().items(Joi.object({
      name: Joi.string().trim().min(2).max(255).required(),
      ownershipPercent: Joi.alternatives(Joi.string().trim().pattern(/^\d{1,3}(\.\d{1,2})?$/), Joi.number().min(0).max(100)).required(),
      country: country.required(),
      dateOfBirth: isoDate,
      controlPerson: Joi.boolean().default(false),
    })).max(25).default([]),
  }),
  source_of_funds: Joi.object({
    source: Joi.string().valid(...SOURCES_OF_FUNDS).required(),
    description: Joi.string().trim().min(10).max(2000).required(),
    originCountry: country.required(),
  }),
  representations: Joi.object(
    Object.fromEntries(Object.keys(REPRESENTATIONS).map((k) => [k, Joi.boolean().default(false)])),
  ),
};

export class SectionValidationError extends Error {
  readonly statusCode = 400;
  constructor(readonly section: string, readonly errors: string[]) {
    super(`${section}: ${errors.join('; ')}`);
    this.name = 'SectionValidationError';
  }
}

export function isSection(value: string): value is Section {
  return (SECTIONS as readonly string[]).includes(value);
}

const US_TIN = /^(\d{3}-?\d{2}-?\d{4}|\d{2}-?\d{7})$/;

/** Shape and field rules of one step plus the rules that need other steps (investor type). */
export function validateSection(section: Section, payload: unknown, context: { investorType?: string } = {}): Record<string, any> {
  const { error, value } = schemas[section].validate(payload ?? {}, { abortEarly: false, stripUnknown: true });
  if (error) throw new SectionValidationError(section, error.details.map((d) => d.message.replace(/"/g, '')));
  const errors: string[] = [];
  if (section === 'tax') {
    if (value.taxId && value.usPerson && !US_TIN.test(value.taxId)) {
      errors.push('U.S. taxpayer identification number must be an SSN (123-45-6789) or EIN (12-3456789)');
    }
    if (value.taxId && !value.usPerson && !/^[A-Za-z0-9 ./-]{4,40}$/.test(value.taxId)) {
      errors.push('Foreign tax identifier must be 4-40 letters, digits, spaces, dots, slashes or dashes');
    }
  }
  if (section === 'beneficial_owners') {
    const total = (value.owners as any[]).reduce((s, o) => s.plus(new Decimal(o.ownershipPercent)), new Decimal(0));
    if (total.gt(100)) errors.push('Beneficial ownership cannot exceed 100% in total');
    if (isEntityType(context.investorType) && value.owners.length === 0) {
      errors.push('Entity investors must list their beneficial owners and at least one control person');
    }
    if (isEntityType(context.investorType) && value.owners.length > 0 && !value.owners.some((o: any) => o.controlPerson)) {
      errors.push('Identify at least one control person');
    }
  }
  if (errors.length) throw new SectionValidationError(section, errors);
  return value;
}

/** Submission-time rules for one stored step that only apply once the whole form is in. */
export function completenessErrors(section: Section, stored: any, context: { investorType?: string; hasTaxId: boolean }): string[] {
  if (!stored) return [`${section.replace('_', ' ')} is not completed`];
  const errors: string[] = [];
  if (section === 'representations') {
    for (const [key, text] of Object.entries(REPRESENTATIONS)) {
      if (stored[key] !== true) errors.push(`Representation not accepted: ${text}`);
    }
  }
  if (section === 'tax') {
    if (stored.usPerson && !context.hasTaxId) errors.push('U.S. persons must provide a taxpayer identification number');
    if (!stored.usPerson && !context.hasTaxId && stored.foreignTinNotIssued !== true) {
      errors.push('Provide a foreign tax identifier or confirm one has not been issued');
    }
  }
  if (section === 'beneficial_owners' && isEntityType(context.investorType) && !(stored.owners || []).length) {
    errors.push('Entity investors must list their beneficial owners');
  }
  return errors;
}

export function taxFormFor(usPerson: boolean | undefined, investorType: string | undefined): string {
  if (usPerson) return 'W-9';
  return isEntityType(investorType) ? 'W-8BEN-E' : 'W-8BEN';
}
