import crypto from 'crypto';
import { FieldEncryption } from '../../config/secrets';
import { canonicalJson } from '../governance/canonical';
import SubscriptionApplication from '../../models/SubscriptionApplication';

/** Tax IDs are stored AES-256-GCM encrypted (FieldEncryption) and only ever returned masked. */
export function encryptTaxId(value: string): { encrypted: string; last4: string } {
  const clean = value.trim();
  const digits = clean.replace(/[^A-Za-z0-9]/g, '');
  return { encrypted: FieldEncryption.encrypt(clean), last4: digits.slice(-4) };
}

export function decryptTaxId(encrypted: string | null | undefined): string | null {
  if (!encrypted) return null;
  return FieldEncryption.decrypt(encrypted);
}

export function maskTaxId(last4: string | null | undefined, usPerson?: boolean): string {
  if (!last4) return 'not provided';
  return usPerson ? `***-**-${last4}` : `****${last4}`;
}

/** Date of birth on a document is shown as the year only. */
export const maskDate = (value: unknown): string | null => (value ? `${String(value).slice(0, 4)}-**-**` : null);

/**
 * Fingerprint of everything the agreement is rendered from. A signature records it; any later
 * change produces a different value and invalidates that signature.
 */
export function computeDataHash(app: Pick<SubscriptionApplication,
  'id' | 'fundId' | 'investorEntityId' | 'investorClassId' | 'data' | 'taxIdEncrypted' | 'requestedAmount' | 'documents'>): string {
  const material = {
    id: app.id,
    fundId: app.fundId,
    investorEntityId: app.investorEntityId,
    investorClassId: app.investorClassId ?? null,
    requestedAmount: app.requestedAmount ?? null,
    data: app.data || {},
    // The ciphertext changes whenever the tax ID is re-entered, which is a change to sign again.
    taxId: app.taxIdEncrypted ? crypto.createHash('sha256').update(app.taxIdEncrypted).digest('hex') : null,
    documents: (app.documents || []).map((d) => ({ id: d.documentId, type: d.docType, checksum: d.checksum })),
  };
  return crypto.createHash('sha256').update(canonicalJson(material)).digest('hex');
}

/** Investor-facing copy of the stored data: identifiers masked, write-only fields dropped. */
export function maskedData(app: SubscriptionApplication): Record<string, any> {
  const data = JSON.parse(JSON.stringify(app.data || {}));
  if (data.tax) {
    delete data.tax.taxId;
    data.tax.taxIdMasked = maskTaxId(app.taxIdLast4, data.tax.usPerson);
    data.tax.taxIdProvided = Boolean(app.taxIdEncrypted);
  }
  return data;
}
