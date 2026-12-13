import api from './api';
import type { User } from '../store/slices/authSlice';

export interface SsoProvider {
  id: 'oidc' | 'saml';
  displayName: string;
  /** Path under the API base URL that starts the browser redirect to the IdP. */
  loginPath: string;
}

export interface SsoPublicConfig {
  enabled: boolean;
  providers: SsoProvider[];
  /** False when the server refuses anonymous self-registration (the production default). */
  registrationOpen?: boolean;
}

export interface SsoSession {
  user: User;
  token: string;
  refreshToken: string;
}

/** Same-origin relative paths only; anything else lands on the dashboard. */
export const safeReturnTo = (value: string | null | undefined): string => {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  if (value.startsWith('/auth/')) return '/';
  return value;
};

const SSO_ERROR_MESSAGES: Record<string, string> = {
  not_authorized:
    'Your organization account is not permitted to sign in to StratCap. Contact your StratCap administrator.',
  expired: 'Your single sign-on attempt expired. Please try again.',
  failed: 'Single sign-on could not be completed. Please try again or contact your administrator.',
};

export const ssoErrorMessage = (code: string | null): string | null =>
  code ? SSO_ERROR_MESSAGES[code] || SSO_ERROR_MESSAGES.failed : null;

export const ssoApi = {
  async getConfig(): Promise<SsoPublicConfig> {
    const response = await api.get('/auth/sso/config');
    const data = response.data?.data as SsoPublicConfig | undefined;
    return {
      enabled: !!data?.enabled,
      providers: Array.isArray(data?.providers) ? data!.providers : [],
      registrationOpen: data?.registrationOpen === true,
    };
  },

  async exchange(code: string): Promise<SsoSession> {
    const response = await api.post('/auth/sso/exchange', { code });
    return response.data.data as SsoSession;
  },

  /** Full-page navigation target: the IdP redirect must happen in the browser, not via XHR. */
  loginUrl(provider: SsoProvider, returnTo?: string): string {
    const base = String(api.defaults.baseURL || '/api').replace(/\/+$/, '');
    const query = returnTo ? `?returnTo=${encodeURIComponent(safeReturnTo(returnTo))}` : '';
    return `${base}${provider.loginPath}${query}`;
  },
};

export default ssoApi;
