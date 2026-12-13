import { builtInSignatureProvider } from './builtinProvider';
import { ESignProvider } from './types';
import logger from '../../utils/logger';

export * from './types';
export { CONSENT_VERSION, CONSENT_TEXT, CONSENT_TEXT_SHA256, currentConsent } from './consent';
export { renderSubscriptionAgreementPdf } from './agreementPdf';
export type { AgreementInput } from './agreementPdf';
export { sha256Hex, namesMatch, normalizeSignerName, BuiltInSignatureProvider } from './builtinProvider';
export { appendPages, checkLastXref } from './pdfAppend';
export { amountInWords, integerToWords } from './amountWords';

/**
 * ESIGN_PROVIDER selects the provider; only `builtin` exists. An unknown value logs and falls back
 * rather than failing at import time.
 */
let warned = false;
export function getSignatureProvider(): ESignProvider {
  const wanted = (process.env.ESIGN_PROVIDER || 'builtin').trim().toLowerCase();
  if (wanted !== 'builtin' && !warned) {
    warned = true;
    logger.warn(`ESIGN_PROVIDER "${wanted}" is not available; using the built-in provider`);
  }
  return builtInSignatureProvider;
}
