import {
  assertWithinAccessBoundary,
  isAllowedForInvestor,
  isInvestorScopedUser,
} from '../src/middleware/accessBoundary';
import { isPublicRegistrationAllowed } from '../src/services/authService';
import InvestorEntity, { maskTaxId } from '../src/models/InvestorEntity';
import { FieldEncryption } from '../src/config/secrets';

const reqOf = (method: string, originalUrl: string) => ({ method, originalUrl }) as any;
const LP = { role: 'viewer', investorEntityId: 7 };

describe('investor login access boundary', () => {
  it('treats only a viewer tied to an investor entity as an investor login', () => {
    expect(isInvestorScopedUser(LP)).toBe(true);
    expect(isInvestorScopedUser({ role: 'viewer', investorEntityId: null })).toBe(false);
    expect(isInvestorScopedUser({ role: 'viewer' })).toBe(false);
    expect(isInvestorScopedUser({ role: 'manager', investorEntityId: 7 })).toBe(false);
    expect(isInvestorScopedUser(null)).toBe(false);
  });

  it.each([
    ['GET', '/api/lp-portal/overview'],
    ['PUT', '/api/lp-portal/notice-preferences'],
    ['POST', '/api/subscriptions/12/sign'],
    ['POST', '/api/banking/lp/wire-changes'],
    ['GET', '/api/documents/5/download'],
    ['GET', '/api/storage/download/abc'],
    ['POST', '/api/auth/logout'],
    ['GET', '/api/configuration/preferences'],
  ])('allows %s %s', (method, path) => {
    expect(isAllowedForInvestor(method, path)).toBe(true);
  });

  it.each([
    ['GET', '/api/investors'],
    ['PATCH', '/api/investors/3'],
    ['GET', '/api/funds'],
    ['GET', '/api/banking/accounts'],
    ['GET', '/api/banking/payment-batches/1/file'],
    ['GET', '/api/banking/lpx'],
    ['POST', '/api/documents'],
    ['DELETE', '/api/documents/5'],
    ['GET', '/api/general-ledger/journal-entries'],
    ['GET', '/api/audit/logs'],
    ['GET', '/api/configuration/system'],
    ['GET', '/api/lp-portalx'],
  ])('refuses %s %s', (method, path) => {
    expect(isAllowedForInvestor(method, path)).toBe(false);
  });

  it('throws 403 for an investor login outside its areas, ignoring query strings', () => {
    expect(() => assertWithinAccessBoundary(LP, reqOf('GET', '/api/investors?page=1'))).toThrow(
      expect.objectContaining({ statusCode: 403 }),
    );
    expect(() => assertWithinAccessBoundary(LP, reqOf('GET', '/api/lp-portal/overview?x=1'))).not.toThrow();
  });

  it('never restricts staff roles', () => {
    for (const role of ['admin', 'manager', 'analyst']) {
      expect(() => assertWithinAccessBoundary({ role }, reqOf('DELETE', '/api/investors/3'))).not.toThrow();
    }
    expect(() =>
      assertWithinAccessBoundary({ role: 'viewer', investorEntityId: null }, reqOf('GET', '/api/funds')),
    ).not.toThrow();
  });
});

describe('registration policy', () => {
  const saved = { env: process.env.NODE_ENV, flag: process.env.ALLOW_PUBLIC_REGISTRATION };

  afterEach(() => {
    process.env.NODE_ENV = saved.env;
    if (saved.flag === undefined) delete process.env.ALLOW_PUBLIC_REGISTRATION;
    else process.env.ALLOW_PUBLIC_REGISTRATION = saved.flag;
  });

  it('is closed in production unless explicitly opened', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_PUBLIC_REGISTRATION;
    expect(isPublicRegistrationAllowed()).toBe(false);
    process.env.ALLOW_PUBLIC_REGISTRATION = 'true';
    expect(isPublicRegistrationAllowed()).toBe(true);
  });

  it('stays open in development and tests, and can be closed there', () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ALLOW_PUBLIC_REGISTRATION;
    expect(isPublicRegistrationAllowed()).toBe(true);
    process.env.ALLOW_PUBLIC_REGISTRATION = 'false';
    expect(isPublicRegistrationAllowed()).toBe(false);
  });
});

describe('investor tax ID masking', () => {

  it('keeps only the last four characters', () => {
    expect(maskTaxId('12-3456789')).toBe('******6789');
    expect(maskTaxId('123')).toBe('***');
    expect(maskTaxId('')).toBeUndefined();
    expect(maskTaxId(null)).toBeUndefined();
  });

  it('masks on read, reveals on request and ignores a masked value written back', () => {
    jest.spyOn(FieldEncryption, 'encrypt').mockImplementation((v: unknown) => `enc:${Buffer.from(String(v)).toString('hex')}`);
    jest.spyOn(FieldEncryption, 'decrypt').mockImplementation((v: unknown) => Buffer.from(String(v).slice(4), 'hex').toString());
    const investor = InvestorEntity.build({ name: 'A', legalName: 'A', type: 'institution', domicile: 'US', taxId: '12-3456789' });
    expect(investor.taxId).toBe('******6789');
    expect(investor.toJSON().taxId).toBe('******6789');
    expect(investor.revealTaxId()).toBe('12-3456789');
    expect(String(investor.getDataValue('taxId'))).not.toContain('3456789');

    const echoed = investor.taxId;
    investor.taxId = echoed;
    expect(investor.revealTaxId()).toBe('12-3456789');

    investor.taxId = '98-7654321';
    expect(investor.revealTaxId()).toBe('98-7654321');
  });
});
