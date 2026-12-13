import crypto from 'crypto';

/**
 * ESIGN Act / UETA consumer disclosure shown before an electronic signature. Changing the text
 * requires a new version: each signature records the version and the SHA-256 of the exact text.
 */
export const CONSENT_VERSION = '2026-12-esign-v1';

export const CONSENT_TEXT = [
  'Consent to Electronic Records and Signatures',
  '',
  'By checking the consent box you agree that the subscription agreement, the related investor',
  'questionnaire and certifications, and any notices about them may be provided to you',
  'electronically, and that your electronic signature has the same legal effect as a handwritten',
  'signature under the U.S. Electronic Signatures in Global and National Commerce Act (ESIGN) and',
  'the Uniform Electronic Transactions Act (UETA) as adopted in the applicable state.',
  '',
  'You may request a paper copy of any document at no charge, and you may withdraw this consent at',
  'any time before you sign by contacting the fund administrator; withdrawing consent does not',
  'affect documents already signed. To access and keep these records you need a device with a',
  'current web browser and software that opens PDF files, and an email address. You can download',
  'and keep the executed agreement from the investor portal.',
  '',
  'Your signature is recorded together with the time on our server, your IP address and browser,',
  'and a SHA-256 fingerprint of the exact document you were shown. You will be asked to confirm',
  'your password at the moment of signing.',
].join('\n');

export const CONSENT_TEXT_SHA256 = crypto.createHash('sha256').update(CONSENT_TEXT, 'utf8').digest('hex');

export function currentConsent() {
  return { version: CONSENT_VERSION, text: CONSENT_TEXT, sha256: CONSENT_TEXT_SHA256 };
}
