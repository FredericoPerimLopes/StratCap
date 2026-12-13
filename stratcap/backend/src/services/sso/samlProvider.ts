import { Profile, SAML, ValidateInResponseTo } from '@node-saml/node-saml';
import { SsoIdentity, SsoLoginError } from './accountLinking';
import { SamlDbCacheProvider } from './oneTimeStore';
import { getSamlSettings, SamlSettings } from './ssoConfig';
import { STATE_TTL_SECONDS } from './ssoState';

/** Sealed into the browser cookie between /saml/login and /saml/acs. */
export interface SamlLoginState {
  requestId: string;
  returnTo: string;
}

const REQUEST_TTL_MS = STATE_TTL_SECONDS * 1000;

const buildSaml = (settings: SamlSettings, cacheProvider: SamlDbCacheProvider): SAML =>
  new SAML({
    entryPoint: settings.entryPoint,
    issuer: settings.issuer,
    callbackUrl: settings.callbackUrl,
    idpCert: settings.idpCert,
    ...(settings.idpIssuer ? { idpIssuer: settings.idpIssuer } : {}),
    audience: settings.audience,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: settings.wantResponseSigned,
    acceptedClockSkewMs: settings.clockSkewMs,
    // SP-initiated only: every response must answer a request this SP issued to this browser.
    validateInResponseTo: ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: REQUEST_TTL_MS,
    rejectReplayedAssertions: true,
    cacheProvider,
    signatureAlgorithm: 'sha256',
    disableRequestedAuthnContext: true,
    ...(settings.nameIdFormat ? { identifierFormat: settings.nameIdFormat } : {}),
  });

export const buildSamlLoginRequest = async (
  returnTo: string
): Promise<{ url: string; loginState: SamlLoginState }> => {
  const settings = getSamlSettings();
  const cache = new SamlDbCacheProvider(REQUEST_TTL_MS);
  const url = await buildSaml(settings, cache).getAuthorizeUrlAsync('', {});
  if (!cache.lastSavedKey) throw new SsoLoginError('saml_request_not_recorded', 'failed');
  return { url, loginState: { requestId: cache.lastSavedKey, returnTo } };
};

const firstString = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.find((v): v is string => typeof v === 'string');
  return undefined;
};

const stringList = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  return [];
};

export const identityFromSamlProfile = (profile: Profile, settings: SamlSettings): SsoIdentity => {
  const email =
    firstString(profile[settings.emailAttribute]) ||
    firstString(profile.email) ||
    firstString(profile.mail) ||
    firstString(profile['urn:oid:0.9.2342.19200300.100.1.3']) ||
    (/emailAddress$/.test(profile.nameIDFormat || '') ? profile.nameID : undefined);
  return {
    provider: 'saml',
    providerKey: `saml:${profile.issuer || settings.idpIssuer || settings.entryPoint}`,
    subject: profile.nameID || '',
    email,
    // SAML has no standard "verified" flag: only an IdP the operator declared authoritative counts.
    emailVerified: !!email && settings.trustEmail,
    firstName: firstString(profile[settings.firstNameAttribute]) || firstString(profile.givenName),
    lastName: firstString(profile[settings.lastNameAttribute]) || firstString(profile.sn),
    groups: stringList(profile[settings.groupsAttribute]),
    roleMap: settings.roleMap,
  };
};

/**
 * Verifies the posted SAMLResponse: XML signature against SAML_IDP_CERT (assertion must be
 * signed), audience, NotBefore/NotOnOrAfter, InResponseTo bound to this browser's request,
 * and assertion replay through the shared table.
 */
export const completeSamlLogin = async (samlResponse: string, loginState: SamlLoginState): Promise<SsoIdentity> => {
  const settings = getSamlSettings();
  const cache = new SamlDbCacheProvider(REQUEST_TTL_MS, loginState.requestId);
  let profile: Profile | null;
  try {
    const result = await buildSaml(settings, cache).validatePostResponseAsync({ SAMLResponse: samlResponse });
    profile = result.profile;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SsoLoginError(`saml_invalid:${message.slice(0, 160)}`, 'failed');
  }
  if (!profile) throw new SsoLoginError('saml_no_profile', 'failed');
  return identityFromSamlProfile(profile, settings);
};

export const samlMetadataXml = (): string => {
  const settings = getSamlSettings();
  return buildSaml(settings, new SamlDbCacheProvider(REQUEST_TTL_MS)).generateServiceProviderMetadata(null, null);
};
