import { FundFamily, User } from '../models';
import { AppError } from './errorHandler';

/**
 * Fund-family tenant scoping.
 *
 * How tenant assignments work:
 *   - Users are linked to fund families through the `UserFundFamilies` join table
 *     (User.belongsToMany(FundFamily, { as: 'fundFamilies' })). A user who creates a fund family
 *     is linked to it automatically; admins link others via POST /api/fund-families/:id/users.
 *   - Admins (`role === 'admin'`) are never restricted.
 *   - A non-admin user with one or more linked fund families only sees those fund families and
 *     their funds. Reading another family's fund or fund family returns 403.
 *   - A non-admin user with no linked fund families keeps unrestricted access by default, so
 *     existing deployments without assignments keep working. Set `STRICT_TENANT_SCOPING=true`
 *     to deny such users access to every fund family instead.
 */

/** Minimal user shape this module needs (req.user is a User instance). */
export interface TenantUser {
  id: number;
  role: string;
}

const strictScopingEnabled = (): boolean => process.env.STRICT_TENANT_SCOPING === 'true';

/**
 * Fund family ids the user may access, or `null` when access is unrestricted.
 * An empty array means the user may access no fund family.
 */
export const getAccessibleFundFamilyIds = async (user: TenantUser | undefined | null): Promise<number[] | null> => {
  if (!user) {
    // Routes using this are behind `protect`; an anonymous caller gets nothing.
    return [];
  }
  if (user.role === 'admin') {
    return null;
  }

  const families = await FundFamily.findAll({
    attributes: ['id'],
    include: [
      {
        model: User,
        as: 'users',
        attributes: [],
        where: { id: user.id },
        through: { attributes: [] },
        required: true,
      },
    ],
  });
  const ids = families.map((family) => family.id);

  if (ids.length > 0) {
    return ids;
  }
  return strictScopingEnabled() ? [] : null;
};

/** True when `fundFamilyId` is inside the scope returned by getAccessibleFundFamilyIds. */
export const isFundFamilyAccessible = (scope: number[] | null, fundFamilyId: number | string | null | undefined): boolean => {
  if (scope === null) return true;
  if (fundFamilyId === null || fundFamilyId === undefined) return false;
  return scope.includes(Number(fundFamilyId));
};

/** Throw 403 unless the user may access `fundFamilyId`. */
export const assertFundFamilyAccess = async (
  user: TenantUser | undefined | null,
  fundFamilyId: number | string | null | undefined
): Promise<void> => {
  const scope = await getAccessibleFundFamilyIds(user);
  if (!isFundFamilyAccessible(scope, fundFamilyId)) {
    throw new AppError('You do not have access to this fund family', 403);
  }
};
