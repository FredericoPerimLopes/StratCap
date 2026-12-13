import crypto from 'crypto';
import { SignedXml } from 'xml-crypto';
import { errors as oidcErrors, Issuer } from 'openid-client';
import { UniqueConstraintError } from 'sequelize';
import sequelize from '../src/db/database';
import { AuditLog, User } from '../src/models';
import {
  emailDomainAllowed,
  mapGroupsToRole,
  resolveSsoUser,
  SsoIdentity,
  SsoLoginError,
} from '../src/services/sso/accountLinking';
import { getCommonSettings, getPublicSsoConfig, parseRoleMap, SsoCommonSettings } from '../src/services/sso/ssoConfig';
import { sanitizeReturnTo, sealState, unsealState } from '../src/services/sso/ssoState';
import { consumeLoginCode, issueLoginCode, LOGIN_CODE_TTL_MS } from '../src/services/sso/oneTimeStore';
import { completeOidcLogin, identityFromOidcClaims, resetOidcClientCache } from '../src/services/sso/oidcProvider';
import { buildSamlLoginRequest, completeSamlLogin } from '../src/services/sso/samlProvider';
import ssoController from '../src/controllers/SsoController';

/* ------------------------------------------------------------------ helpers */

/** In-memory stand-in for the four SQL statements oneTimeStore issues against "SsoOneTimeTokens". */
const installFakeTokenTable = () => {
  const rows = new Map<string, { kind: string; value: string | null; user_id: number | null; expires_at: Date }>();
  jest.spyOn(sequelize, 'query').mockImplementation((async (sql: string, opts: any) => {
    const r = opts?.replacements || {};
    const now = Date.now();
    if (sql.startsWith('INSERT INTO "SsoOneTimeTokens"')) {
      const current = rows.get(r.keyHash);
      if (current && current.expires_at.getTime() >= now) return [];
      rows.set(r.keyHash, { kind: r.kind, value: r.value, user_id: r.userId, expires_at: new Date(r.expiresAt) });
      return [{ key_hash: r.keyHash }];
    }
    if (sql.startsWith('DELETE FROM "SsoOneTimeTokens" WHERE key_hash')) {
      const current = rows.get(r.keyHash);
      if (!current || current.kind !== r.kind) return [];
      rows.delete(r.keyHash);
      return [current];
    }
    if (sql.startsWith('SELECT value, user_id, expires_at FROM "SsoOneTimeTokens"')) {
      const current = rows.get(r.keyHash);
      return current && current.kind === r.kind && current.expires_at.getTime() > now ? [current] : [];
    }
    if (sql.startsWith('DELETE FROM "SsoOneTimeTokens" WHERE expires_at')) return [];
    throw new Error(`unexpected SQL in test: ${sql}`);
  }) as any);
  return rows;
};

const settings = (overrides: Partial<SsoCommonSettings> = {}): SsoCommonSettings => ({
  jitProvisioning: false,
  defaultRole: 'viewer',
  allowedEmailDomains: [],
  allowAdminEmailLink: false,
  frontendUrl: 'http://localhost:3000',
  ...overrides,
});

const identity = (overrides: Partial<SsoIdentity> = {}): SsoIdentity => ({
  provider: 'oidc',
  providerKey: 'oidc:https://idp.example.com',
  subject: 'sub-123',
  email: 'Jane.Doe@Example.com',
  emailVerified: true,
  firstName: 'Jane',
  lastName: 'Doe',
  groups: [],
  roleMap: {},
  ...overrides,
});

const fakeUser = (overrides: Record<string, unknown> = {}) => {
  const user: any = {
    id: 7,
    email: 'jane.doe@example.com',
    role: 'manager',
    isActive: true,
    investorEntityId: null,
    ssoProvider: null,
    ssoSubject: null,
    ...overrides,
  };
  user.save = jest.fn().mockResolvedValue(user);
  return user;
};

const expectRefusal = async (promise: Promise<unknown>, reason: string) => {
  await expect(promise).rejects.toBeInstanceOf(SsoLoginError);
  await expect(promise).rejects.toMatchObject({ reason });
};

const ENV_KEYS = [
  'OIDC_ENABLED', 'OIDC_ISSUER_URL', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_REDIRECT_URI', 'OIDC_DISPLAY_NAME',
  'SAML_ENABLED', 'SAML_ENTRY_POINT', 'SAML_ISSUER', 'SAML_IDP_CERT', 'SAML_CALLBACK_URL', 'SAML_TRUST_EMAIL',
  'SSO_DEFAULT_ROLE', 'SSO_JIT_PROVISIONING', 'SSO_ALLOWED_EMAIL_DOMAINS',
];
const savedEnv: Record<string, string | undefined> = {};
beforeAll(() => ENV_KEYS.forEach((k) => { savedEnv[k] = process.env[k]; }));
afterEach(() => {
  ENV_KEYS.forEach((k) => { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; });
  jest.restoreAllMocks();
});

/* ------------------------------------------------------------------ config */

describe('SSO configuration', () => {
  it('reports nothing enabled when no SSO env is set', () => {
    ENV_KEYS.forEach((k) => delete process.env[k]);
    expect(getPublicSsoConfig()).toEqual({ enabled: false, providers: [] });
  });

  it('keeps a half-configured provider disabled and exposes only display names', () => {
    process.env.OIDC_ENABLED = 'true';
    process.env.OIDC_ISSUER_URL = 'https://idp.example.com';
    expect(getPublicSsoConfig().enabled).toBe(false);
    process.env.OIDC_CLIENT_ID = 'cid';
    process.env.OIDC_CLIENT_SECRET = 'super-secret';
    process.env.OIDC_REDIRECT_URI = 'https://api.example.com/api/auth/sso/oidc/callback';
    process.env.OIDC_DISPLAY_NAME = 'Okta';
    const cfg = getPublicSsoConfig();
    expect(cfg.providers).toEqual([{ id: 'oidc', displayName: 'Okta', loginPath: '/auth/sso/oidc/login' }]);
    expect(JSON.stringify(cfg)).not.toContain('super-secret');
  });

  it('never accepts admin as the default JIT role', () => {
    process.env.SSO_DEFAULT_ROLE = 'admin';
    expect(getCommonSettings().defaultRole).toBe('viewer');
    process.env.SSO_DEFAULT_ROLE = 'analyst';
    expect(getCommonSettings().defaultRole).toBe('analyst');
  });
});

/* ------------------------------------------------------------------ role mapping */

describe('role mapping', () => {
  it('parses the map and drops unknown roles or bad JSON', () => {
    expect(parseRoleMap('{"gp-admins":"admin","ops":"manager","x":"superuser"}', 'T')).toEqual({ 'gp-admins': 'admin', ops: 'manager' });
    expect(parseRoleMap('not json', 'T')).toEqual({});
    expect(parseRoleMap('["admin"]', 'T')).toEqual({});
  });

  it('picks the most privileged mapped role, and admin only when the map names it', () => {
    const map = parseRoleMap('{"analysts":"analyst","ops":"manager"}', 'T');
    expect(mapGroupsToRole(['analysts', 'ops'], map)).toBe('manager');
    expect(mapGroupsToRole(['admins', 'Domain Admins'], map)).toBeNull();
    expect(mapGroupsToRole(['__proto__', 'constructor', 'toString'], map)).toBeNull();
    expect(mapGroupsToRole(['gp-admins'], { 'gp-admins': 'admin' })).toBe('admin');
  });

  it('matches allowed email domains exactly', () => {
    expect(emailDomainAllowed('a@stratcap.com', ['stratcap.com'])).toBe(true);
    expect(emailDomainAllowed('a@evil-stratcap.com', ['stratcap.com'])).toBe(false);
    expect(emailDomainAllowed('a@stratcap.com.evil.io', ['stratcap.com'])).toBe(false);
    expect(emailDomainAllowed('a@stratcap.com', [])).toBe(false);
  });
});

/* ------------------------------------------------------------------ returnTo + state cookie */

describe('returnTo validation and sealed state', () => {
  it.each([
    ['/funds/12?tab=nav', '/funds/12?tab=nav'],
    ['https://evil.com/x', '/'],
    ['//evil.com', '/'],
    ['/\\evil.com', '/'],
    ['\\\\evil.com', '/'],
    ['/%0d%0aSet-Cookie:x', '/%0d%0aSet-Cookie:x'],
    ['/a\nb', '/'],
    ['javascript:alert(1)', '/'],
    ['/auth/login', '/'],
    [undefined, '/'],
    [['/a', '/b'], '/'],
  ])('sanitizes %p', (input, expected) => {
    expect(sanitizeReturnTo(input)).toBe(expected);
  });

  it('round-trips, and rejects tampered, cross-purpose and expired state', () => {
    const sealed = sealState('oidc', { state: 's', nonce: 'n' });
    expect(unsealState<{ state: string }>('oidc', sealed)?.state).toBe('s');
    expect(unsealState('saml', sealed)).toBeNull();
    const raw = Buffer.from(sealed, 'base64url');
    raw[raw.length - 1] ^= 0x01;
    expect(unsealState('oidc', raw.toString('base64url'))).toBeNull();
    expect(unsealState('oidc', sealState('oidc', { state: 's' }, -5))).toBeNull();
    expect(unsealState('oidc', undefined)).toBeNull();
  });
});

/* ------------------------------------------------------------------ linking & provisioning */

describe('account linking and provisioning', () => {
  it('signs in a returning user by (provider, subject) without looking at email', async () => {
    const linked = fakeUser({ ssoProvider: 'oidc:https://idp.example.com', ssoSubject: 'sub-123' });
    jest.spyOn(User, 'findOne').mockResolvedValue(linked);
    const findAll = jest.spyOn(User, 'findAll');
    const result = await resolveSsoUser(identity({ email: 'changed@other.com', emailVerified: false }), settings());
    expect(result).toEqual({ user: linked, outcome: 'returning' });
    expect(findAll).not.toHaveBeenCalled();
    expect(linked.save).not.toHaveBeenCalled(); // roles and investor link are never re-synced
  });

  it('refuses a deactivated linked user', async () => {
    jest.spyOn(User, 'findOne').mockResolvedValue(fakeUser({ isActive: false, ssoSubject: 'sub-123' }));
    await expectRefusal(resolveSsoUser(identity(), settings()), 'account_deactivated');
  });

  it('links an existing account by verified email, keeping role and LP investor link', async () => {
    const lp = fakeUser({ role: 'viewer', investorEntityId: 42 });
    jest.spyOn(User, 'findOne').mockResolvedValue(null);
    jest.spyOn(User, 'findAll').mockResolvedValue([lp]);
    const result = await resolveSsoUser(identity(), settings());
    expect(result.outcome).toBe('linked');
    expect(lp.ssoProvider).toBe('oidc:https://idp.example.com');
    expect(lp.ssoSubject).toBe('sub-123');
    expect(lp.role).toBe('viewer');
    expect(lp.investorEntityId).toBe(42);
    expect(lp.save).toHaveBeenCalledWith({ fields: ['ssoProvider', 'ssoSubject', 'ssoLinkedAt'] });
  });

  it('refuses to link when the IdP does not assert the email as verified', async () => {
    const user = fakeUser();
    jest.spyOn(User, 'findOne').mockResolvedValue(null);
    jest.spyOn(User, 'findAll').mockResolvedValue([user]);
    await expectRefusal(resolveSsoUser(identity({ emailVerified: false }), settings()), 'email_not_verified');
    expect(user.save).not.toHaveBeenCalled();
  });

  it('refuses to take over an admin by email unless explicitly allowed', async () => {
    jest.spyOn(User, 'findOne').mockResolvedValue(null);
    jest.spyOn(User, 'findAll').mockResolvedValue([fakeUser({ role: 'admin' })]);
    await expectRefusal(resolveSsoUser(identity(), settings()), 'admin_email_link_forbidden');
    const admin = fakeUser({ role: 'admin' });
    (User.findAll as jest.Mock).mockResolvedValue([admin]);
    await expect(resolveSsoUser(identity(), settings({ allowAdminEmailLink: true }))).resolves.toMatchObject({ outcome: 'linked' });
  });

  it('refuses an account already linked to a different identity', async () => {
    jest.spyOn(User, 'findOne').mockResolvedValue(null);
    jest.spyOn(User, 'findAll').mockResolvedValue([fakeUser({ ssoProvider: 'saml:x', ssoSubject: 'other' })]);
    await expectRefusal(resolveSsoUser(identity(), settings()), 'account_linked_to_other_identity');
  });

  it('refuses to link a deactivated account', async () => {
    jest.spyOn(User, 'findOne').mockResolvedValue(null);
    jest.spyOn(User, 'findAll').mockResolvedValue([fakeUser({ isActive: false })]);
    await expectRefusal(resolveSsoUser(identity(), settings()), 'account_deactivated');
  });

  it('refuses ambiguous or missing emails', async () => {
    jest.spyOn(User, 'findOne').mockResolvedValue(null);
    jest.spyOn(User, 'findAll').mockResolvedValue([fakeUser(), fakeUser({ id: 8 })]);
    await expectRefusal(resolveSsoUser(identity(), settings()), 'email_ambiguous');
    await expectRefusal(resolveSsoUser(identity({ email: undefined }), settings()), 'email_missing');
  });

  describe('JIT provisioning', () => {
    beforeEach(() => {
      jest.spyOn(User, 'findOne').mockResolvedValue(null);
      jest.spyOn(User, 'findAll').mockResolvedValue([]);
    });

    it('is refused when disabled', async () => {
      const create = jest.spyOn(User, 'create');
      await expectRefusal(resolveSsoUser(identity(), settings()), 'not_provisioned');
      expect(create).not.toHaveBeenCalled();
    });

    it('is refused outside the allowed domains, or with no domain list at all', async () => {
      await expectRefusal(resolveSsoUser(identity(), settings({ jitProvisioning: true })), 'email_domain_not_allowed');
      await expectRefusal(
        resolveSsoUser(identity(), settings({ jitProvisioning: true, allowedEmailDomains: ['stratcap.com'] })),
        'email_domain_not_allowed'
      );
    });

    it('is refused for an unverified email', async () => {
      await expectRefusal(
        resolveSsoUser(identity({ emailVerified: false }), settings({ jitProvisioning: true, allowedEmailDomains: ['example.com'] })),
        'email_not_verified'
      );
    });

    it('creates an internal user with the mapped role, no investor link and an unusable password', async () => {
      const create = jest.spyOn(User, 'create').mockImplementation(async (attrs: any) => fakeUser(attrs));
      const result = await resolveSsoUser(
        identity({ groups: ['ops', 'unmapped'], roleMap: { ops: 'manager' } }),
        settings({ jitProvisioning: true, allowedEmailDomains: ['example.com'] })
      );
      expect(result.outcome).toBe('provisioned');
      const attrs = create.mock.calls[0][0] as any;
      expect(attrs).toMatchObject({
        email: 'jane.doe@example.com',
        role: 'manager',
        investorEntityId: null,
        ssoProvider: 'oidc:https://idp.example.com',
        ssoSubject: 'sub-123',
      });
      expect(typeof attrs.password).toBe('string');
      expect(attrs.password.length).toBeGreaterThanOrEqual(48);
    });

    it('uses the default role when no group maps, never admin', async () => {
      const create = jest.spyOn(User, 'create').mockImplementation(async (attrs: any) => fakeUser(attrs));
      await resolveSsoUser(
        identity({ groups: ['Domain Admins', 'admin'] }),
        settings({ jitProvisioning: true, allowedEmailDomains: ['example.com'], defaultRole: 'analyst' })
      );
      expect((create.mock.calls[0][0] as any).role).toBe('analyst');
    });

    it('resolves a concurrent first-login race to the winning row', async () => {
      const winner = fakeUser({ ssoSubject: 'sub-123' });
      (User.findOne as jest.Mock).mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
      jest.spyOn(User, 'create').mockRejectedValue(new UniqueConstraintError({}));
      await expect(
        resolveSsoUser(identity(), settings({ jitProvisioning: true, allowedEmailDomains: ['example.com'] }))
      ).resolves.toEqual({ user: winner, outcome: 'returning' });
    });
  });

  it('cannot be bypassed with an empty password on an SSO-created account', async () => {
    const bcrypt = await import('bcrypt');
    const hash = await bcrypt.hash(crypto.randomBytes(48).toString('base64url'), 4);
    const user = User.build({ email: 'x@example.com', password: hash, firstName: 'x', lastName: 'y', role: 'viewer' });
    await expect(user.validatePassword('')).resolves.toBe(false);
  });
});

/* ------------------------------------------------------------------ exchange codes */

describe('single-use exchange codes', () => {
  it('can be redeemed exactly once', async () => {
    installFakeTokenTable();
    const code = await issueLoginCode(7, 'oidc');
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await expect(consumeLoginCode(code)).resolves.toEqual({ userId: 7, provider: 'oidc' });
    await expect(consumeLoginCode(code)).resolves.toBeNull();
  });

  it('expires after the TTL', async () => {
    installFakeTokenTable();
    const start = Date.now();
    const now = jest.spyOn(Date, 'now').mockReturnValue(start);
    const code = await issueLoginCode(7, 'oidc');
    now.mockReturnValue(start + LOGIN_CODE_TTL_MS + 1);
    await expect(consumeLoginCode(code)).resolves.toBeNull();
  });

  const mockRes = () => {
    const res: any = { headers: {}, cookies: {} };
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    res.set = jest.fn().mockReturnValue(res);
    res.cookie = jest.fn((name: string, value: string) => { res.cookies[name] = value; return res; });
    return res;
  };
  const mockReq = (body: unknown): any => ({ body, ip: '127.0.0.1', get: () => 'jest' });

  it('returns the password-login session shape, then refuses the same code', async () => {
    installFakeTokenTable();
    const user = fakeUser({ firstName: 'Jane', lastName: 'Doe' });
    user.get = () => ({ id: 7, email: user.email, role: 'manager', password: 'hash', mfaSecret: 's' });
    jest.spyOn(User, 'findByPk').mockResolvedValue(user);
    jest.spyOn(AuditLog, 'createAuditEntry').mockResolvedValue({} as any);
    const code = await issueLoginCode(7, 'oidc');

    const res = mockRes();
    await ssoController.exchange(mockReq({ code }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(Object.keys(body.data).sort()).toEqual(['refreshToken', 'token', 'user']);
    expect(body.data.user.password).toBeUndefined();
    expect(body.data.user.mfaSecret).toBeUndefined();
    expect(res.cookies.jwt).toBe(body.data.token);

    const again = mockRes();
    await ssoController.exchange(mockReq({ code }), again);
    expect(again.status).toHaveBeenCalledWith(400);
  });

  it('rejects malformed codes and deactivated users', async () => {
    const bad = mockRes();
    await ssoController.exchange(mockReq({ code: '../../etc' }), bad);
    expect(bad.status).toHaveBeenCalledWith(400);

    installFakeTokenTable();
    jest.spyOn(User, 'findByPk').mockResolvedValue(fakeUser({ isActive: false }));
    const audit = jest.spyOn(AuditLog, 'createAuditEntry').mockResolvedValue({} as any);
    const code = await issueLoginCode(7, 'oidc');
    const res = mockRes();
    await ssoController.exchange(mockReq({ code }), res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(audit).toHaveBeenCalledWith('user', 7, 'access_denied', 7, expect.any(Object));
  });
});

/* ------------------------------------------------------------------ OIDC */

describe('OIDC callback validation', () => {
  const setOidcEnv = () => {
    process.env.OIDC_ENABLED = 'true';
    process.env.OIDC_ISSUER_URL = 'https://idp.example.com';
    process.env.OIDC_CLIENT_ID = 'cid';
    process.env.OIDC_REDIRECT_URI = 'https://api.example.com/api/auth/sso/oidc/callback';
  };
  const loginState = { state: 'state-1', nonce: 'nonce-1', codeVerifier: 'verifier', returnTo: '/' };

  const mockIssuer = (callback: jest.Mock, params: Record<string, string>) => {
    resetOidcClientCache();
    class FakeClient {
      issuer = { metadata: { issuer: 'https://idp.example.com' } };
      callbackParams = () => params;
      callback = callback;
      userinfo = jest.fn();
    }
    jest.spyOn(Issuer, 'discover').mockResolvedValue({ Client: FakeClient } as any);
  };

  it('refuses a tampered state before talking to the token endpoint', async () => {
    setOidcEnv();
    const callback = jest.fn();
    mockIssuer(callback, { code: 'c', state: 'attacker-state' });
    await expectRefusal(completeOidcLogin({} as any, loginState), 'state_mismatch');
    expect(callback).not.toHaveBeenCalled();
  });

  it('passes state, nonce and the PKCE verifier to the library and maps a nonce mismatch', async () => {
    setOidcEnv();
    const callback = jest.fn().mockRejectedValue(new oidcErrors.RPError('nonce mismatch, expected %s, got: %s', 'nonce-1', 'evil'));
    mockIssuer(callback, { code: 'c', state: 'state-1' });
    await expectRefusal(completeOidcLogin({} as any, loginState), 'nonce_mismatch');
    expect(callback).toHaveBeenCalledWith(
      process.env.OIDC_REDIRECT_URI,
      { code: 'c', state: 'state-1' },
      { state: 'state-1', nonce: 'nonce-1', code_verifier: 'verifier', response_type: 'code' }
    );
  });

  it('maps IdP errors to a generic failure', async () => {
    setOidcEnv();
    mockIssuer(jest.fn(), { error: 'access_denied', state: 'state-1' });
    await expect(completeOidcLogin({} as any, loginState)).rejects.toMatchObject({ category: 'failed' });
  });

  it('only treats email_verified=true (or an explicitly trusted claim) as verified', () => {
    const base = { roleClaim: 'groups', roleMap: {}, trustEmailClaim: false } as any;
    expect(identityFromOidcClaims('i', { sub: 's', email: 'a@b.c', email_verified: true }, base).emailVerified).toBe(true);
    expect(identityFromOidcClaims('i', { sub: 's', email: 'a@b.c', email_verified: 'true' }, base).emailVerified).toBe(true);
    expect(identityFromOidcClaims('i', { sub: 's', email: 'a@b.c', email_verified: false }, base).emailVerified).toBe(false);
    expect(identityFromOidcClaims('i', { sub: 's', email: 'a@b.c' }, base).emailVerified).toBe(false);
    expect(identityFromOidcClaims('i', { sub: 's', email: 'a@b.c' }, { ...base, trustEmailClaim: true }).emailVerified).toBe(true);
    const id = identityFromOidcClaims('https://idp', { sub: 's', groups: ['a', 'b'] }, base);
    expect(id.providerKey).toBe('oidc:https://idp');
    expect(id.groups).toEqual(['a', 'b']);
  });
});

/* ------------------------------------------------------------------ SAML */

const SP_ENTITY = 'https://stratcap.example.com/sp';
const ACS = 'https://api.example.com/api/auth/sso/saml/acs';
const IDP_ENTITY = 'https://idp.example.com/saml';

const keyPair = () =>
  crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

interface AssertionOptions {
  inResponseTo: string;
  audience?: string;
  notOnOrAfter?: Date;
  email?: string;
  nameId?: string;
  assertionId?: string;
}

const buildSamlResponse = (opts: AssertionOptions): string => {
  const now = new Date();
  const iso = (d: Date) => d.toISOString();
  const notBefore = new Date(now.getTime() - 60_000);
  const notOnOrAfter = opts.notOnOrAfter ?? new Date(now.getTime() + 5 * 60_000);
  const assertionId = opts.assertionId ?? `_a${crypto.randomBytes(12).toString('hex')}`;
  return `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r${crypto.randomBytes(12).toString('hex')}" Version="2.0" IssueInstant="${iso(now)}" Destination="${ACS}" InResponseTo="${opts.inResponseTo}"><saml:Issuer>${IDP_ENTITY}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status><saml:Assertion ID="${assertionId}" Version="2.0" IssueInstant="${iso(now)}"><saml:Issuer>${IDP_ENTITY}</saml:Issuer><saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:2.0:nameid-format:persistent">${opts.nameId ?? 'saml-subject-1'}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${iso(notOnOrAfter)}" Recipient="${ACS}" InResponseTo="${opts.inResponseTo}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${iso(notBefore)}" NotOnOrAfter="${iso(notOnOrAfter)}"><saml:AudienceRestriction><saml:Audience>${opts.audience ?? SP_ENTITY}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement AuthnInstant="${iso(now)}" SessionIndex="_s1"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement><saml:AttributeStatement><saml:Attribute Name="email"><saml:AttributeValue>${opts.email ?? 'sam@example.com'}</saml:AttributeValue></saml:Attribute><saml:Attribute Name="groups"><saml:AttributeValue>ops</saml:AttributeValue><saml:AttributeValue>analysts</saml:AttributeValue></saml:Attribute></saml:AttributeStatement></saml:Assertion></samlp:Response>`;
};

const signAssertion = (xml: string, privateKey: string): string => {
  const sig = new SignedXml({
    privateKey,
    canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
    signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
  });
  sig.addReference({
    xpath: "//*[local-name(.)='Assertion']",
    digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
    transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'],
  });
  sig.computeSignature(xml, {
    location: { reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']", action: 'after' },
  });
  return sig.getSignedXml();
};

const b64 = (xml: string) => Buffer.from(xml).toString('base64');

describe('SAML response validation (signed with a generated IdP key)', () => {
  const idp = keyPair();
  const other = keyPair();

  beforeEach(() => {
    process.env.SAML_ENABLED = 'true';
    process.env.SAML_ENTRY_POINT = 'https://idp.example.com/sso';
    process.env.SAML_ISSUER = SP_ENTITY;
    process.env.SAML_CALLBACK_URL = ACS;
    process.env.SAML_IDP_CERT = idp.publicKey;
    installFakeTokenTable();
  });

  const start = async () => buildSamlLoginRequest('/funds');

  it('accepts a correctly signed assertion that answers this browser\'s request', async () => {
    const { url, loginState } = await start();
    expect(url).toContain('https://idp.example.com/sso?SAMLRequest=');
    const identity = await completeSamlLogin(b64(signAssertion(buildSamlResponse({ inResponseTo: loginState.requestId }), idp.privateKey)), loginState);
    expect(identity).toMatchObject({
      provider: 'saml',
      providerKey: `saml:${IDP_ENTITY}`,
      subject: 'saml-subject-1',
      email: 'sam@example.com',
      emailVerified: false, // SAML_TRUST_EMAIL not set
      groups: ['ops', 'analysts'],
    });
  });

  it('refuses an unsigned assertion', async () => {
    const { loginState } = await start();
    await expect(completeSamlLogin(b64(buildSamlResponse({ inResponseTo: loginState.requestId })), loginState)).rejects.toMatchObject({
      category: 'failed',
      reason: expect.stringMatching(/signature/i),
    });
  });

  it('refuses an assertion signed by another key', async () => {
    const { loginState } = await start();
    const forged = signAssertion(buildSamlResponse({ inResponseTo: loginState.requestId }), other.privateKey);
    await expect(completeSamlLogin(b64(forged), loginState)).rejects.toMatchObject({ reason: expect.stringMatching(/signature/i) });
  });

  it('refuses an assertion modified after signing', async () => {
    const { loginState } = await start();
    const signed = signAssertion(buildSamlResponse({ inResponseTo: loginState.requestId }), idp.privateKey);
    await expect(completeSamlLogin(b64(signed.replace('sam@example.com', 'ceo@example.com')), loginState)).rejects.toMatchObject({
      reason: expect.stringMatching(/signature/i),
    });
  });

  it('refuses a wrong audience', async () => {
    const { loginState } = await start();
    const xml = signAssertion(buildSamlResponse({ inResponseTo: loginState.requestId, audience: 'https://other-sp' }), idp.privateKey);
    await expect(completeSamlLogin(b64(xml), loginState)).rejects.toMatchObject({ reason: expect.stringMatching(/audience/i) });
  });

  it('refuses an expired assertion', async () => {
    const { loginState } = await start();
    const xml = signAssertion(
      buildSamlResponse({ inResponseTo: loginState.requestId, notOnOrAfter: new Date(Date.now() - 10 * 60_000) }),
      idp.privateKey
    );
    await expect(completeSamlLogin(b64(xml), loginState)).rejects.toMatchObject({ reason: expect.stringMatching(/subject confirmation|expired/i) });
  });

  it('refuses a replayed response and a response bound to another browser\'s request', async () => {
    const { loginState } = await start();
    const xml = b64(signAssertion(buildSamlResponse({ inResponseTo: loginState.requestId }), idp.privateKey));
    await completeSamlLogin(xml, loginState);
    await expect(completeSamlLogin(xml, loginState)).rejects.toMatchObject({ reason: expect.stringMatching(/InResponseTo/) });

    const victim = await start();
    const attacker = await start();
    const planted = b64(signAssertion(buildSamlResponse({ inResponseTo: attacker.loginState.requestId }), idp.privateKey));
    await expect(completeSamlLogin(planted, victim.loginState)).rejects.toMatchObject({ reason: expect.stringMatching(/InResponseTo/) });
  });
});
