import {
  assertWithinAccessBoundary,
  isAllowedForInvestor,
  isInvestorScopedUser,
} from '../src/middleware/accessBoundary';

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
