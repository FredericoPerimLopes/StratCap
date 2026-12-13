/**
 * Electronic signature provider contract. The built-in provider captures the signature inside
 * StratCap; a vendor provider (DocuSign, Dropbox Sign) would implement the same two calls, with
 * captureSignature mapping the vendor's completed-envelope evidence onto SignatureEvidence.
 */

export type SignerRole = 'lp' | 'gp';

export interface SignerIdentity {
  userId: number;
  email?: string | null;
  title?: string | null;
}

export interface SignatureCeremonyInput {
  role: SignerRole;
  signer: SignerIdentity;
  /** The exact bytes shown to the signer. */
  document: Buffer;
  /** SHA-256 the client says it was shown; must equal the hash of `document`. */
  presentedDocumentSha256: string;
  /** Hash of the application data the document was rendered from. */
  dataHash: string;
  /** Name the signer must type (the signatory on record). */
  expectedName: string;
  typedName: string;
  consentAccepted: boolean;
  consentVersion: string;
  intentConfirmed: boolean;
  /** Re-authentication at the moment of signing; resolves true only for the right password. */
  reauthenticate: () => Promise<boolean>;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface SignatureEvidence {
  provider: string;
  role: SignerRole;
  signerUserId: number;
  signerName: string;
  signerEmail: string | null;
  signerTitle: string | null;
  signedAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  documentSha256: string;
  dataHash: string;
  consentVersion: string;
  consentTextSha256: string;
  intentConfirmed: boolean;
  reauthenticated: boolean;
}

export interface CertificateContext {
  applicationId: number;
  fundName: string;
  investorName: string;
  /** SHA-256 of the agreement both parties signed. */
  agreementSha256: string;
}

export interface ESignProvider {
  readonly name: string;
  captureSignature(input: SignatureCeremonyInput): Promise<SignatureEvidence>;
  /** Executed document: the signed agreement with a signature certificate appended. */
  finalize(agreement: Buffer, events: SignatureEvidence[], context: CertificateContext): Promise<Buffer>;
}

export class SignatureRejectedError extends Error {
  constructor(message: string, readonly statusCode = 400, readonly code = 'signature_rejected') {
    super(message);
    this.name = 'SignatureRejectedError';
  }
}
