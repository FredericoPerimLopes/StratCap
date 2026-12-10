// What an administrator may do to user accounts: approve, disable, enable, change role, reset
// the password and switch off two-step sign-in. One active administrator must always remain.
import { Transaction } from 'sequelize';
import sequelize from '../db/database';
import { User } from '../models';
import { AppError } from '../middleware/errorHandler';
import { ROLES, Role } from '../middleware/access';
import authService from './authService';

const LISTED = [
  'id', 'email', 'firstName', 'lastName', 'role', 'isActive', 'mfaEnabled', 'lastLogin',
  'approvedAt', 'approvedBy', 'disabledAt', 'createdAt',
] as const;

type Change = (user: User, actor: User) => void;

export class UserAdminService {
  async list(): Promise<User[]> {
    return User.findAll({ attributes: [...LISTED], order: [['createdAt', 'DESC'], ['id', 'DESC']] });
  }

  /**
   * Applies one change to an account. Every active administrator row is locked first, so two
   * requests cannot each remove what the other counted as the remaining administrator.
   */
  private async change(id: number, actor: User, apply: Change): Promise<User> {
    return sequelize.transaction(async (transaction: Transaction) => {
      const admins = await User.findAll({
        where: { role: 'admin', isActive: true }, lock: transaction.LOCK.UPDATE, transaction,
      });
      const user = await User.findByPk(id, { lock: transaction.LOCK.UPDATE, transaction });
      if (!user) {
        throw new AppError('User not found', 404);
      }
      const wasAdmin = admins.some((admin) => admin.id === user.id);
      apply(user, actor);
      if (wasAdmin && !(user.role === 'admin' && user.isActive) && admins.length === 1) {
        throw new AppError(
          user.id === actor.id
            ? 'You are the only active administrator. Make another user an administrator first.'
            : 'This is the only active administrator, so the account must stay active and keep its role.',
          409
        );
      }
      await user.save({ transaction });
      return (await User.findByPk(id, { attributes: [...LISTED], transaction }))!;
    });
  }

  private static assign(user: User, role: unknown): void {
    if (!ROLES.includes(role as Role)) {
      throw new AppError(`Role must be one of ${ROLES.join(', ')}`, 400);
    }
    user.role = role as Role;
  }

  /** Lets a pending account sign in, with the role the administrator chose (viewer if none). */
  approve(id: number, actor: User, role?: unknown): Promise<User> {
    return this.change(id, actor, (user) => {
      if (user.accountStatus !== 'pending') {
        throw new AppError(`This account is ${user.accountStatus}, not waiting for approval`, 409);
      }
      if (role !== undefined) UserAdminService.assign(user, role);
      user.set({ isActive: true, approvedAt: new Date(), approvedBy: actor.id, disabledAt: null });
    });
  }

  /** Stops an account signing in. On a pending account this declines the registration. */
  disable(id: number, actor: User): Promise<User> {
    return this.change(id, actor, (user) => {
      if (user.id === actor.id) {
        throw new AppError('You cannot disable your own account', 409);
      }
      if (user.accountStatus === 'disabled') {
        throw new AppError('This account is already disabled', 409);
      }
      user.set({ isActive: false, disabledAt: new Date() });
    });
  }

  enable(id: number, actor: User): Promise<User> {
    return this.change(id, actor, (user) => {
      if (user.accountStatus !== 'disabled') {
        throw new AppError(`This account is ${user.accountStatus}, not disabled`, 409);
      }
      user.set({ isActive: true, disabledAt: null, approvedAt: user.approvedAt ?? new Date(), approvedBy: user.approvedBy ?? actor.id });
    });
  }

  setRole(id: number, actor: User, role: unknown): Promise<User> {
    return this.change(id, actor, (user) => UserAdminService.assign(user, role));
  }

  /** For a user who lost their authenticator: they sign in with the password alone and can enrol again. */
  resetTwoStep(id: number, actor: User): Promise<User> {
    return this.change(id, actor, (user) => user.set({ mfaEnabled: false, mfaSecret: null } as any));
  }

  /** Starts the same reset a user can ask for from the sign-in page; the link goes to their email. */
  async sendPasswordReset(id: number): Promise<string> {
    const user = await User.findByPk(id, { attributes: ['id', 'email'] });
    if (!user) {
      throw new AppError('User not found', 404);
    }
    await authService.requestPasswordReset(user.email);
    return `A password reset was requested for ${user.email}`;
  }
}

export default new UserAdminService();
