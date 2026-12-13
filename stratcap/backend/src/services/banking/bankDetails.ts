import { FieldEncryption } from '../../config/secrets';
import { AppError } from '../../middleware/errorHandler';
import type InvestorBankAccount from '../../models/InvestorBankAccount';
import { ACH_ACCOUNT_TYPES, AchAccountType, PAYMENT_RAILS, PaymentRail } from '../../models/InvestorBankAccount';
import {
  checkIban,
  isCountryCode,
  isCurrencyCode,
  isValidAbaRouting,
  isValidAccountNumber,
  isValidBic,
  last4,
  maskValue,
  SEPA_COUNTRIES,
} from './validators';

/** Hours a newly activated account stays out of payment batches (WIRE_CHANGE_COOLING_OFF_HOURS, default 48). */
export function coolingOffHours(): number {
  const raw = process.env.WIRE_CHANGE_COOLING_OFF_HOURS;
  if (raw === undefined || raw.trim() === '') return 48;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 48;
}

export function coolingOffUntil(activatedAt: Date | null | undefined, hours = coolingOffHours()): Date | null {
  if (!activatedAt) return null;
  return new Date(new Date(activatedAt).getTime() + hours * 3_600_000);
}

export function isInCoolingOff(activatedAt: Date | null | undefined, now = new Date(), hours = coolingOffHours()): boolean {
  const until = coolingOffUntil(activatedAt, hours);
  return Boolean(until && until.getTime() > now.getTime());
}

export interface SensitiveBankDetails {
  accountNumber: string | null;
  routingNumber: string | null;
  iban: string | null;
}

export interface NormalizedBankDetails {
  currency: string;
  accountHolderName: string;
  bankName: string;
  bankCountry: string;
  paymentRail: PaymentRail;
  accountType: AchAccountType | null;
  swiftBic: string | null;
  intermediaryBankName: string | null;
  intermediaryBic: string | null;
  sensitive: SensitiveBankDetails;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const optional = (value: unknown): string | null => {
  const t = text(value);
  return t === '' ? null : t;
};
// eslint-disable-next-line no-control-regex -- rejecting control characters is the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Validate and normalise wire instructions for one rail; throws AppError(400) listing every problem. */
export function validateBankDetails(input: Record<string, unknown>): NormalizedBankDetails {
  const errors: string[] = [];
  const currency = text(input.currency).toUpperCase();
  const paymentRail = text(input.paymentRail).toLowerCase() as PaymentRail;
  const accountHolderName = text(input.accountHolderName);
  const bankName = text(input.bankName);
  const bankCountry = text(input.bankCountry).toUpperCase();
  const accountNumber = optional(input.accountNumber)?.replace(/\s+/g, '') ?? null;
  const routingNumber = optional(input.routingNumber)?.replace(/\s+/g, '') ?? null;
  const ibanRaw = optional(input.iban);
  const swiftBic = optional(input.swiftBic)?.toUpperCase() ?? null;
  const intermediaryBankName = optional(input.intermediaryBankName);
  const intermediaryBic = optional(input.intermediaryBic)?.toUpperCase() ?? null;
  const accountTypeRaw = optional(input.accountType)?.toLowerCase() ?? null;

  if (!isCurrencyCode(currency)) errors.push('currency must be a 3-letter ISO code');
  if (!(PAYMENT_RAILS as readonly string[]).includes(paymentRail)) errors.push(`paymentRail must be one of ${PAYMENT_RAILS.join(', ')}`);
  if (accountHolderName.length < 2 || accountHolderName.length > 140 || CONTROL_CHARS.test(accountHolderName)) {
    errors.push('accountHolderName must be 2-140 printable characters');
  }
  if (bankName.length < 2 || bankName.length > 140 || CONTROL_CHARS.test(bankName)) errors.push('bankName must be 2-140 printable characters');
  if (!isCountryCode(bankCountry)) errors.push('bankCountry must be an ISO 3166 alpha-2 country code');
  if (swiftBic && !isValidBic(swiftBic)) errors.push('swiftBic is not a valid BIC');
  if (intermediaryBic && !isValidBic(intermediaryBic)) errors.push('intermediaryBic is not a valid BIC');
  if (intermediaryBankName && (intermediaryBankName.length > 140 || CONTROL_CHARS.test(intermediaryBankName))) {
    errors.push('intermediaryBankName must be at most 140 printable characters');
  }
  if (accountTypeRaw && !(ACH_ACCOUNT_TYPES as readonly string[]).includes(accountTypeRaw)) {
    errors.push('accountType must be checking or savings');
  }

  let iban: string | null = null;
  if (ibanRaw) {
    const check = checkIban(ibanRaw);
    if (check.valid) iban = check.iban;
    else errors.push(check.reason);
  }

  switch (paymentRail) {
    case 'ach':
      if (currency !== 'USD') errors.push('ACH accounts must be USD');
      if (bankCountry !== 'US') errors.push('ACH accounts must be held at a US bank');
      if (!isValidAbaRouting(routingNumber)) errors.push('routingNumber is not a valid ABA routing number');
      if (!isValidAccountNumber(accountNumber, 17)) errors.push('accountNumber must be 4-17 letters/digits for ACH');
      if (!accountTypeRaw) errors.push('accountType (checking or savings) is required for ACH');
      if (ibanRaw) errors.push('iban is not used for ACH');
      break;
    case 'wire':
      if (currency !== 'USD') errors.push('Domestic wire (Fedwire) accounts must be USD');
      if (bankCountry !== 'US') errors.push('Domestic wire accounts must be held at a US bank');
      if (!isValidAbaRouting(routingNumber)) errors.push('routingNumber is not a valid ABA routing number');
      if (!isValidAccountNumber(accountNumber, 34)) errors.push('accountNumber must be 4-34 letters/digits');
      break;
    case 'sepa':
      if (currency !== 'EUR') errors.push('SEPA accounts must be EUR');
      if (!ibanRaw) errors.push('iban is required for SEPA');
      if (iban && !SEPA_COUNTRIES.has(iban.slice(0, 2))) errors.push(`IBAN country ${iban.slice(0, 2)} is not in the SEPA zone`);
      if (iban && bankCountry && iban.slice(0, 2) !== bankCountry) errors.push('bankCountry must match the IBAN country');
      if (accountNumber || routingNumber) errors.push('SEPA accounts use the IBAN only');
      break;
    case 'swift':
      if (!swiftBic) errors.push('swiftBic is required for SWIFT payments');
      if (swiftBic && isValidBic(swiftBic) && swiftBic.slice(4, 6) !== bankCountry) errors.push('bankCountry must match the BIC country');
      if (!ibanRaw && !accountNumber) errors.push('iban or accountNumber is required for SWIFT payments');
      if (accountNumber && !isValidAccountNumber(accountNumber, 34)) errors.push('accountNumber must be 4-34 letters/digits');
      if (routingNumber && !isValidAbaRouting(routingNumber)) errors.push('routingNumber is not a valid ABA routing number');
      break;
    default:
      break;
  }

  if (errors.length) throw new AppError(`Invalid bank details: ${errors.join('; ')}`, 400);
  return {
    currency,
    accountHolderName,
    bankName,
    bankCountry,
    paymentRail,
    accountType: (accountTypeRaw as AchAccountType | null) ?? null,
    swiftBic,
    intermediaryBankName,
    intermediaryBic,
    sensitive: { accountNumber, routingNumber, iban },
  };
}

export const encryptJson = (value: unknown): string => FieldEncryption.encrypt(JSON.stringify(value));

export function decryptJson<T>(stored: string | null | undefined): T | null {
  if (!stored) return null;
  return JSON.parse(FieldEncryption.decrypt(stored)) as T;
}

export const sensitiveMasks = (s: SensitiveBankDetails) => ({
  accountLast4: last4(s.accountNumber),
  routingLast4: last4(s.routingNumber),
  ibanLast4: last4(s.iban),
});

/** Server-side only: the clear account details (used to build bank files and snapshots). */
export function decryptBankDetails(account: Pick<InvestorBankAccount, 'detailsEncrypted'>): SensitiveBankDetails {
  const details = decryptJson<SensitiveBankDetails>(account.detailsEncrypted);
  if (!details) throw new Error('Bank account details are missing');
  return { accountNumber: details.accountNumber ?? null, routingNumber: details.routingNumber ?? null, iban: details.iban ?? null };
}

const masked = (tail: string | null | undefined): string | null => (tail ? `****${tail}` : null);

/** The only shape in which bank accounts leave the server. */
export function maskedAccountView(account: InvestorBankAccount, now = new Date()) {
  const until = account.status === 'active' ? coolingOffUntil(account.activatedAt) : null;
  return {
    id: account.id,
    investorEntityId: account.investorEntityId,
    currency: account.currency,
    accountHolderName: account.accountHolderName,
    bankName: account.bankName,
    bankCountry: account.bankCountry,
    paymentRail: account.paymentRail,
    accountType: account.accountType ?? null,
    accountNumberMasked: masked(account.accountLast4),
    routingNumberMasked: masked(account.routingLast4),
    ibanMasked: masked(account.ibanLast4),
    swiftBic: account.swiftBic ?? null,
    intermediaryBankName: account.intermediaryBankName ?? null,
    intermediaryBic: account.intermediaryBic ?? null,
    status: account.status,
    effectiveFrom: account.effectiveFrom ?? null,
    activatedAt: account.activatedAt ?? null,
    supersededAt: account.supersededAt ?? null,
    coolingOffUntil: until ? until.toISOString() : null,
    inCoolingOff: Boolean(until && until.getTime() > now.getTime()),
    verification: account.verification ?? null,
    createdAt: account.createdAt,
  };
}

export { maskValue };
