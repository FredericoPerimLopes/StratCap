import crypto from 'crypto';
import { CONSENT_TEXT_SHA256, CONSENT_VERSION } from './consent';
import { appendPages, PdfLine } from './pdfAppend';
import {
  CertificateContext,
  ESignProvider,
  SignatureCeremonyInput,
  SignatureEvidence,
  SignatureRejectedError,
} from './types';

export const sha256Hex = (data: Buffer | string): string => crypto.createHash('sha256').update(data).digest('hex');

/** Case, accents, punctuation spacing and repeated whitespace do not matter; letters do. */
export function normalizeSignerName(name: string): string {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function namesMatch(typed: string, expected: string): boolean {
  const a = normalizeSignerName(typed);
  return a.length > 0 && a === normalizeSignerName(expected);
}

const ROLE_LABEL = { lp: 'Limited Partner (Subscriber)', gp: 'General Partner (Countersignature)' } as const;

export class BuiltInSignatureProvider implements ESignProvider {
  readonly name = 'builtin';

  async captureSignature(input: SignatureCeremonyInput): Promise<SignatureEvidence> {
    if (!input.consentAccepted) {
      throw new SignatureRejectedError('Consent to electronic records and signatures is required', 400, 'consent_required');
    }
    if (input.consentVersion !== CONSENT_VERSION) {
      throw new SignatureRejectedError('The electronic signature disclosure has changed; review the current version', 409, 'consent_outdated');
    }
    if (!input.intentConfirmed) {
      throw new SignatureRejectedError('Confirm your intent to sign', 400, 'intent_required');
    }
    const actual = sha256Hex(input.document);
    if (String(input.presentedDocumentSha256 || '').toLowerCase() !== actual) {
      throw new SignatureRejectedError('The document changed since it was shown to you; review it again before signing', 409, 'document_changed');
    }
    if (!namesMatch(input.typedName, input.expectedName)) {
      throw new SignatureRejectedError('The typed name must match the signatory name on record', 400, 'name_mismatch');
    }
    // 403, not 401: the session is fine, and a 401 would make the client sign the user out.
    if (!(await input.reauthenticate())) {
      throw new SignatureRejectedError('Password is incorrect', 403, 'reauthentication_failed');
    }
    return {
      provider: this.name,
      role: input.role,
      signerUserId: input.signer.userId,
      signerName: input.typedName.replace(/\s+/g, ' ').trim(),
      signerEmail: input.signer.email ?? null,
      signerTitle: input.signer.title ?? null,
      signedAt: new Date(),
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ? String(input.userAgent).slice(0, 1000) : null,
      documentSha256: actual,
      dataHash: input.dataHash,
      consentVersion: input.consentVersion,
      consentTextSha256: CONSENT_TEXT_SHA256,
      intentConfirmed: true,
      reauthenticated: true,
    };
  }

  async finalize(agreement: Buffer, events: SignatureEvidence[], context: CertificateContext): Promise<Buffer> {
    if (sha256Hex(agreement) !== context.agreementSha256) {
      throw new SignatureRejectedError('Agreement bytes do not match the signed hash', 409, 'document_changed');
    }
    for (const e of events) {
      if (e.documentSha256 !== context.agreementSha256) {
        throw new SignatureRejectedError(`The ${e.role.toUpperCase()} signature covers a different document`, 409, 'document_changed');
      }
    }
    return appendPages(agreement, certificateLines(agreement.length, events, context));
  }
}

export function certificateLines(agreementBytes: number, events: SignatureEvidence[], context: CertificateContext): PdfLine[] {
  const lines: PdfLine[] = [
    { text: 'Electronic Signature Certificate', font: 'bold', size: 15 },
    { text: `Subscription application #${context.applicationId}`, size: 10, gapBefore: 4 },
    { text: `Fund: ${context.fundName}`, size: 10 },
    { text: `Subscriber: ${context.investorName}`, size: 10 },
    { text: 'Signed agreement', font: 'bold', size: 11, gapBefore: 12 },
    { text: `SHA-256 of the agreement (the first ${agreementBytes} bytes of this file):` },
    { text: context.agreementSha256, font: 'mono' },
    {
      text: 'This certificate was appended to the signed agreement as a PDF incremental update; the agreement bytes '
        + 'are unchanged and can be re-hashed to check them against the fingerprint above.',
    },
    { text: `Provider: StratCap built-in electronic signature. ESIGN/UETA disclosure version ${events[0]?.consentVersion ?? '-'}, disclosure text SHA-256:` },
    { text: events[0]?.consentTextSha256 ?? '-', font: 'mono' },
  ];
  events.forEach((e, i) => {
    lines.push(
      { text: `Signature ${i + 1}: ${ROLE_LABEL[e.role]}`, font: 'bold', size: 11, gapBefore: 12 },
      { text: `Signer: ${e.signerName}${e.signerTitle ? `, ${e.signerTitle}` : ''} (user #${e.signerUserId}${e.signerEmail ? `, ${e.signerEmail}` : ''})` },
      { text: `Signed at (server clock, UTC): ${e.signedAt.toISOString()}` },
      { text: `IP address: ${e.ipAddress || 'not available'}` },
      { text: `User agent: ${e.userAgent || 'not available'}` },
      { text: 'Document SHA-256 presented to the signer:' },
      { text: e.documentSha256, font: 'mono' },
      { text: 'Application data fingerprint at signing:' },
      { text: e.dataHash, font: 'mono' },
      { text: `Consent to electronic records: accepted (version ${e.consentVersion}). Intent to sign: confirmed. Re-authenticated with password: ${e.reauthenticated ? 'yes' : 'no'}.` },
    );
  });
  return lines;
}

export const builtInSignatureProvider = new BuiltInSignatureProvider();
