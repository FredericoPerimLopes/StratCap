import { Request, Response } from 'express';
import { isPublicRegistrationAllowed, toPublicUser } from '../services/authService';
import logger from '../utils/logger';
import { resolveSsoUser, SsoErrorCategory, SsoLoginError } from '../services/sso/accountLinking';
import { issueLoginCode } from '../services/sso/oneTimeStore';
import { buildOidcLoginRequest, completeOidcLogin, OidcLoginState } from '../services/sso/oidcProvider';
import { buildSamlLoginRequest, completeSamlLogin, samlMetadataXml, SamlLoginState } from '../services/sso/samlProvider';
import { getCommonSettings, getOidcSettings, getPublicSsoConfig, getSamlSettings } from '../services/sso/ssoConfig';
import { exchangeLoginCode, recordSsoEvent } from '../services/sso/ssoSession';
import {
  clearStateCookieOptions,
  OIDC_STATE_COOKIE,
  SAML_STATE_COOKIE,
  sanitizeReturnTo,
  sealState,
  stateCookieOptions,
  unsealState,
} from '../services/sso/ssoState';

const MAX_SAML_RESPONSE_LENGTH = 512 * 1024;
export const LOGIN_CODE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

// Mirrors the password login's session cookies (authController) so both logins leave the same state.
const ACCESS_COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const REFRESH_COOKIE_MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const setSessionCookies = (res: Response, token: string, refreshToken: string): void => {
  const production = process.env.NODE_ENV === 'production';
  const base = {
    httpOnly: true,
    secure: production,
    sameSite: (production ? 'strict' : 'lax') as 'strict' | 'lax',
    path: '/',
  };
  res.cookie('jwt', token, { ...base, maxAge: ACCESS_COOKIE_MAX_AGE });
  res.cookie('refreshToken', refreshToken, { ...base, maxAge: REFRESH_COOKIE_MAX_AGE });
};

const redirectWithError = (res: Response, category: SsoErrorCategory): void => {
  const { frontendUrl } = getCommonSettings();
  res.set('Cache-Control', 'no-store');
  res.redirect(302, `${frontendUrl}/auth/login?sso_error=${encodeURIComponent(category)}`);
};

/** Tokens never travel in a URL; the fragment carries only a 60-second single-use code. */
const redirectWithCode = (res: Response, code: string, returnTo: string): void => {
  const { frontendUrl } = getCommonSettings();
  const fragment = new URLSearchParams({ code, returnTo }).toString();
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  res.redirect(302, `${frontendUrl}/auth/sso/callback#${fragment}`);
};

const failLogin = (req: Request, res: Response, provider: string, error: unknown): void => {
  if (error instanceof SsoLoginError) {
    recordSsoEvent(req, { provider, success: false, userId: error.userId, reason: error.reason });
    redirectWithError(res, error.category);
    return;
  }
  logger.error('SSO login error', { provider, error: error instanceof Error ? error.stack : String(error) });
  recordSsoEvent(req, { provider, success: false, reason: 'internal_error' });
  redirectWithError(res, 'failed');
};

const finishLogin = async (
  req: Request,
  res: Response,
  provider: 'oidc' | 'saml',
  identity: Parameters<typeof resolveSsoUser>[0],
  returnTo: string
): Promise<void> => {
  const { user, outcome } = await resolveSsoUser(identity);
  const code = await issueLoginCode(user.id, provider);
  recordSsoEvent(req, { provider, success: true, userId: user.id, outcome });
  redirectWithCode(res, code, sanitizeReturnTo(returnTo));
};

export class SsoController {
  config(_req: Request, res: Response): void {
    res.set('Cache-Control', 'no-store');
    // registrationOpen lets the login page hide its sign-up link when self-registration is closed.
    res.status(200).json({ success: true, data: { ...getPublicSsoConfig(), registrationOpen: isPublicRegistrationAllowed() } });
  }

  async oidcLogin(req: Request, res: Response): Promise<void> {
    if (!getOidcSettings().enabled) {
      res.status(404).json({ success: false, message: 'OIDC sign-in is not enabled' });
      return;
    }
    try {
      const { url, loginState } = await buildOidcLoginRequest(sanitizeReturnTo(req.query.returnTo));
      res.cookie(OIDC_STATE_COOKIE, sealState('oidc', loginState), stateCookieOptions());
      res.set('Cache-Control', 'no-store');
      res.redirect(302, url);
    } catch (error) {
      failLogin(req, res, 'oidc', error);
    }
  }

  async oidcCallback(req: Request, res: Response): Promise<void> {
    const loginState = unsealState<OidcLoginState>('oidc', req.cookies?.[OIDC_STATE_COOKIE]);
    res.clearCookie(OIDC_STATE_COOKIE, clearStateCookieOptions());
    if (!getOidcSettings().enabled) {
      redirectWithError(res, 'failed');
      return;
    }
    try {
      if (!loginState) throw new SsoLoginError('state_cookie_missing_or_invalid', 'expired');
      const identity = await completeOidcLogin(req, loginState);
      await finishLogin(req, res, 'oidc', identity, loginState.returnTo);
    } catch (error) {
      failLogin(req, res, 'oidc', error);
    }
  }

  async samlLogin(req: Request, res: Response): Promise<void> {
    if (!getSamlSettings().enabled) {
      res.status(404).json({ success: false, message: 'SAML sign-in is not enabled' });
      return;
    }
    try {
      const { url, loginState } = await buildSamlLoginRequest(sanitizeReturnTo(req.query.returnTo));
      res.cookie(SAML_STATE_COOKIE, sealState('saml', loginState), stateCookieOptions(true));
      res.set('Cache-Control', 'no-store');
      res.redirect(302, url);
    } catch (error) {
      failLogin(req, res, 'saml', error);
    }
  }

  async samlAcs(req: Request, res: Response): Promise<void> {
    const loginState = unsealState<SamlLoginState>('saml', req.cookies?.[SAML_STATE_COOKIE]);
    res.clearCookie(SAML_STATE_COOKIE, clearStateCookieOptions(true));
    if (!getSamlSettings().enabled) {
      redirectWithError(res, 'failed');
      return;
    }
    try {
      if (!loginState) throw new SsoLoginError('state_cookie_missing_or_invalid', 'expired');
      const samlResponse = req.body?.SAMLResponse;
      if (typeof samlResponse !== 'string' || !samlResponse || samlResponse.length > MAX_SAML_RESPONSE_LENGTH) {
        throw new SsoLoginError('saml_response_missing', 'failed');
      }
      const identity = await completeSamlLogin(samlResponse, loginState);
      await finishLogin(req, res, 'saml', identity, loginState.returnTo);
    } catch (error) {
      failLogin(req, res, 'saml', error);
    }
  }

  samlMetadata(_req: Request, res: Response): void {
    if (!getSamlSettings().enabled) {
      res.status(404).json({ success: false, message: 'SAML sign-in is not enabled' });
      return;
    }
    res.type('application/samlmetadata+xml').status(200).send(samlMetadataXml());
  }

  async exchange(req: Request, res: Response): Promise<void> {
    const code = req.body?.code;
    if (typeof code !== 'string' || !LOGIN_CODE_PATTERN.test(code)) {
      res.status(400).json({ success: false, message: 'A valid sign-in code is required' });
      return;
    }
    try {
      const result = await exchangeLoginCode(code);
      res.set('Cache-Control', 'no-store');
      if ('failure' in result) {
        recordSsoEvent(req, { provider: 'sso', success: false, userId: result.userId, reason: `exchange_${result.failure}` });
        // 400/403 rather than 401 so the SPA's refresh-on-401 interceptor stays out of it.
        res.status(result.failure === 'account_deactivated' ? 403 : 400).json({
          success: false,
          message: 'This sign-in link is invalid or has expired. Please sign in again.',
        });
        return;
      }
      setSessionCookies(res, result.token, result.refreshToken);
      res.status(200).json({
        success: true,
        data: { user: toPublicUser(result.user), token: result.token, refreshToken: result.refreshToken },
      });
    } catch (error) {
      logger.error('SSO code exchange error', { error: error instanceof Error ? error.stack : String(error) });
      res.status(500).json({ success: false, message: 'Single sign-on could not be completed' });
    }
  }
}

export default new SsoController();
