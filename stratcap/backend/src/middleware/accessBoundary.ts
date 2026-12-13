import { Request } from 'express';
import { AppError } from './errorHandler';

interface BoundaryUser {
  role: string;
  investorEntityId?: number | null;
}

/** An investor (LP) login: the read-only role tied to exactly one investor entity. */
export const isInvestorScopedUser = (user: BoundaryUser | null | undefined): boolean =>
  !!user && user.role === 'viewer' && user.investorEntityId !== null && user.investorEntityId !== undefined;

interface AllowedArea {
  prefix: string;
  /** Omitted = every method. */
  methods?: string[];
}

/**
 * Everything an investor login may reach. Each of these areas scopes its data to the caller's own
 * investor entity; every other API area is GP-facing and has no such scoping, so it is closed.
 */
const INVESTOR_AREAS: AllowedArea[] = [
  { prefix: '/api/auth' },
  { prefix: '/api/lp-portal' },
  { prefix: '/api/subscriptions' },
  { prefix: '/api/banking/lp' },
  { prefix: '/api/documents', methods: ['GET', 'HEAD'] },
  { prefix: '/api/storage', methods: ['GET', 'HEAD'] },
  { prefix: '/api/configuration/preferences' },
];

const withinPrefix = (path: string, prefix: string): boolean =>
  path === prefix || path.startsWith(`${prefix}/`);

export const isAllowedForInvestor = (method: string, path: string): boolean => {
  const verb = method.toUpperCase();
  return INVESTOR_AREAS.some(
    (area) => withinPrefix(path, area.prefix) && (!area.methods || area.methods.includes(verb)),
  );
};

/** Called by `protect` once the caller is known. Throws 403 when an investor login leaves its areas. */
export const assertWithinAccessBoundary = (user: BoundaryUser, req: Request): void => {
  if (!isInvestorScopedUser(user)) return;
  const path = (req.originalUrl || req.url || '').split('?')[0].replace(/\/+$/, '') || '/';
  if (!isAllowedForInvestor(req.method, path)) {
    throw new AppError('This area is not available to investor accounts', 403);
  }
};
