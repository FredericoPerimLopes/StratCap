import { createHash } from 'crypto';

/**
 * Canonical JSON + SHA-256 helpers shared by the approval payload hash and the audit hash chain,
 * and the one list of sensitive keys used for redaction (audit rows) and masking (approval detail).
 */

/** Deterministic JSON: object keys sorted at every depth, undefined dropped, Dates as ISO strings. */
export const canonicalJson = (value: unknown): string => JSON.stringify(normalize(value));

const normalize = (value: unknown): unknown => {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : normalize(item)));
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'object') {
    const source = value as Record<string, unknown>;
    if (typeof (source as { toJSON?: unknown }).toJSON === 'function') {
      return normalize((source as { toJSON: () => unknown }).toJSON());
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (source[key] === undefined) continue;
      out[key] = normalize(source[key]);
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  return value;
};

export const sha256Hex = (input: string): string => createHash('sha256').update(input, 'utf8').digest('hex');

export const hashPayload = (payload: unknown): string => sha256Hex(canonicalJson(payload));

/**
 * Keys are compared after lower-casing and stripping `_`/`-`, so `tax_id`, `taxId` and `TAX-ID`
 * all match. Exact names cover credentials, bank details and tax/national ids; the suffix rules
 * catch variants such as `newPassword`, `apiToken`, `clientSecret`, `beneficiaryAccountNumber`.
 */
const SENSITIVE_EXACT = new Set([
  'password', 'passwd', 'pwd', 'token', 'secret', 'authorization', 'cookie', 'apikey', 'privatekey',
  'mfasecret', 'mfacode', 'otp', 'totp', 'backupcodes', 'recoverycodes', 'pin', 'cvv', 'cvc',
  'taxid', 'tin', 'ein', 'ssn', 'nationalid', 'passportnumber', 'taxidentificationnumber',
  'iban', 'bic', 'swift', 'swiftcode', 'routingnumber', 'abanumber', 'aba', 'sortcode',
  'accountnumber', 'bankaccount', 'bankaccountnumber', 'bankdetails', 'wireinstructions', 'cardnumber',
  'swiftbic', 'intermediarybic', 'debtorbic', 'companyidentification', 'immediateorigin',
  'dateofbirth',
]);
const SENSITIVE_SUFFIXES = ['password', 'token', 'secret', 'apikey', 'privatekey', 'accountnumber', 'routingnumber', 'iban', 'taxid', 'ssn'];

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[_\-\s]/g, '');

export const isSensitiveKey = (key: string): boolean => {
  const k = normalizeKey(key);
  return SENSITIVE_EXACT.has(k) || SENSITIVE_SUFFIXES.some((suffix) => k.endsWith(suffix));
};

export const REDACTED = '[REDACTED]';
const MAX_DEPTH = 6;

/** Deep copy with sensitive values replaced by `[REDACTED]` (the key stays, so the evidence shows it was sent). */
export const redactSensitive = (value: unknown, depth = 0): unknown => {
  if (value === null || value === undefined) return value;
  if (depth > MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) return value.map((item) => redactSensitive(item, depth + 1));
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isSensitiveKey(key) ? REDACTED : redactSensitive(item, depth + 1);
    }
    return out;
  }
  return value;
};

/** Mask for display: keeps the last 4 characters of string values so a reviewer can match an account. */
export const maskSensitive = (value: unknown, depth = 0): unknown => {
  if (value === null || value === undefined) return value;
  if (depth > MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) return value.map((item) => maskSensitive(item, depth + 1));
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (!isSensitiveKey(key)) {
        out[key] = maskSensitive(item, depth + 1);
      } else if (typeof item === 'string' && item.length > 6 && !/pass|secret|token|key|otp|pin|cv/i.test(key)) {
        out[key] = `****${item.slice(-4)}`;
      } else {
        out[key] = REDACTED;
      }
    }
    return out;
  }
  return value;
};
