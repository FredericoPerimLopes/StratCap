import bcrypt from 'bcrypt';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import speakeasy from 'speakeasy';
import qrcode from 'qrcode';
import { config } from '../config/config';
import { User } from '../models';
import { AppError } from '../middleware/errorHandler';
import { generateToken, generateRefreshToken } from '../middleware/auth';
import logger from '../utils/logger';

interface LoginResult {
  user: User;
  token: string;
  refreshToken: string;
}

interface MFASetupResult {
  secret: string;
  qrCode: string;
  backupCodes: string[];
}

export type PublicUser = Omit<
  ReturnType<User['get']>,
  'password' | 'mfaSecret' | 'mfaBackupCodes' | 'passwordResetToken' | 'passwordResetExpires'
>;

const SENSITIVE_USER_FIELDS = [
  'password',
  'mfaSecret',
  'mfaBackupCodes',
  'passwordResetToken',
  'passwordResetExpires',
] as const;

/** The user's attributes without password hashes, MFA secrets or reset tokens. */
export const toPublicUser = (user: User): PublicUser => {
  const plain = { ...user.get({ plain: true }) } as Record<string, unknown>;
  SENSITIVE_USER_FIELDS.forEach((field) => delete plain[field]);
  return plain as PublicUser;
};

const PASSWORD_RESET_MESSAGE =
  'If an account exists with that email, a password reset link has been sent.';

const hashBackupCode = (code: string): string =>
  crypto.createHash('sha256').update(code).digest('hex');

/** Open by default outside production (local development and tests); closed in production. */
export const isPublicRegistrationAllowed = (): boolean => {
  const flag = process.env.ALLOW_PUBLIC_REGISTRATION;
  if (flag !== undefined && flag !== '') return flag === 'true';
  return process.env.NODE_ENV !== 'production';
};

export class AuthService {
  /**
   * Creates a user account.
   * - An authenticated admin may create any role (staff provisioning).
   * - Anonymous self-registration is off in production unless ALLOW_PUBLIC_REGISTRATION=true,
   *   because a self-registered account can read GP data and act as a second approver.
   */
  async register(
    data: {
      email: string;
      password: string;
      firstName: string;
      lastName: string;
      role?: string;
    },
    actor?: { id: number; role: string } | null,
  ): Promise<PublicUser> {
    try {
      const role = data.role || 'viewer';
      const byAdmin = actor?.role === 'admin';
      if (!byAdmin) {
        if (!isPublicRegistrationAllowed()) {
          throw new AppError('Self-registration is disabled. Ask an administrator to create your account.', 403);
        }
        if (!['manager', 'analyst', 'viewer'].includes(role)) {
          throw new AppError('Self-registration is not allowed for this role', 403);
        }
      } else if (!['admin', 'manager', 'analyst', 'viewer'].includes(role)) {
        throw new AppError('Unknown role', 400);
      }

      // Check if user already exists
      const existingUser = await User.findOne({ where: { email: data.email } });
      if (existingUser) {
        throw new AppError('User with this email already exists', 400);
      }

      // Create new user
      const user = await User.create({
        email: data.email,
        password: data.password,
        firstName: data.firstName,
        lastName: data.lastName,
        role: role as 'admin' | 'manager' | 'analyst' | 'viewer',
      });

      logger.info(`New user registered: ${user.email} (role ${role}, ${byAdmin ? `by admin ${actor?.id}` : 'self-registered'})`);
      return toPublicUser(user);
    } catch (error) {
      logger.error('Registration error:', error);
      throw error;
    }
  }

  async login(email: string, password: string, mfaToken?: string): Promise<LoginResult> {
    try {
      // Find user with password
      const user = await User.findOne({
        where: { email },
      });

      if (!user || !(await user.validatePassword(password))) {
        throw new AppError('Invalid email or password', 401);
      }

      if (!user.isActive) {
        throw new AppError('Your account has been deactivated', 401);
      }

      // Check MFA if enabled
      if (user.mfaEnabled) {
        if (!mfaToken) {
          throw new AppError('MFA token required', 401);
        }

        const verified = speakeasy.totp.verify({
          secret: user.mfaSecret!,
          encoding: 'base32',
          token: mfaToken,
          window: 2,
        });

        if (!verified) {
          throw new AppError('Invalid MFA token', 401);
        }
      }

      // Update last login
      user.lastLogin = new Date();
      await user.save();

      // Generate tokens
      const token = generateToken(user);
      const refreshToken = generateRefreshToken(user);

      logger.info(`User logged in: ${user.email}`);
      return { user, token, refreshToken };
    } catch (error) {
      logger.error('Login error:', error);
      throw error;
    }
  }

  async refreshToken(refreshToken: string): Promise<LoginResult> {
    try {
      // Verify refresh token
      const decoded = jwt.verify(refreshToken, config.jwt.refreshSecret) as {
        id: number;
        type: string;
      };

      if (decoded.type !== 'refresh') {
        throw new AppError('Invalid token type', 401);
      }

      // Find user
      const user = await User.findByPk(decoded.id);
      if (!user || !user.isActive) {
        throw new AppError('User not found or inactive', 401);
      }

      // Generate new tokens
      const token = generateToken(user);
      const newRefreshToken = generateRefreshToken(user);

      return { user, token, refreshToken: newRefreshToken };
    } catch (error) {
      logger.error('Token refresh error:', error);
      throw new AppError('Invalid refresh token', 401);
    }
  }

  async setupMFA(userId: number): Promise<MFASetupResult> {
    try {
      const user = await User.findByPk(userId);
      if (!user) {
        throw new AppError('User not found', 404);
      }

      // Generate secret
      const secret = speakeasy.generateSecret({
        name: `StratCap (${user.email})`,
      });

      // One-time backup codes: shown to the user once, stored only as hashes.
      const backupCodes = Array.from({ length: 8 }, () =>
        crypto.randomBytes(4).toString('hex').toUpperCase()
      );

      // Save secret to user
      user.mfaSecret = secret.base32;
      user.mfaBackupCodes = JSON.stringify(backupCodes.map(hashBackupCode));
      await user.save();

      // Generate QR code
      const qrCode = await qrcode.toDataURL(secret.otpauth_url!);

      return {
        secret: secret.base32,
        qrCode,
        backupCodes,
      };
    } catch (error) {
      logger.error('MFA setup error:', error);
      throw error;
    }
  }

  async verifyMFA(userId: number, token: string): Promise<boolean> {
    try {
      const user = await User.findByPk(userId);
      if (!user || !user.mfaSecret) {
        throw new AppError('MFA not set up for this user', 400);
      }

      const verified = speakeasy.totp.verify({
        secret: user.mfaSecret,
        encoding: 'base32',
        token,
        window: 2,
      });

      if (verified) {
        user.mfaEnabled = true;
        await user.save();
        return true;
      }

      return false;
    } catch (error) {
      logger.error('MFA verification error:', error);
      throw error;
    }
  }

  async disableMFA(
    userId: number,
    proof: { token?: string; password?: string } = {}
  ): Promise<void> {
    try {
      const user = await User.findByPk(userId);
      if (!user) {
        throw new AppError('User not found', 404);
      }

      const { token, password } = proof;
      if (!token && !password) {
        throw new AppError('An MFA token or your password is required to disable MFA', 400);
      }

      const tokenValid =
        !!token &&
        !!user.mfaSecret &&
        speakeasy.totp.verify({
          secret: user.mfaSecret,
          encoding: 'base32',
          token,
          window: 2,
        });
      const passwordValid = !tokenValid && !!password && (await user.validatePassword(password));

      if (!tokenValid && !passwordValid) {
        throw new AppError('Invalid MFA token or password', 401);
      }

      user.mfaEnabled = false;
      user.mfaSecret = null as any;
      user.mfaBackupCodes = null as any;
      await user.save();

      logger.info(`MFA disabled for user: ${user.email}`);
    } catch (error) {
      logger.error('MFA disable error:', error);
      throw error;
    }
  }

  async changePassword(
    userId: number,
    currentPassword: string,
    newPassword: string
  ): Promise<void> {
    try {
      const user = await User.findByPk(userId);
      if (!user) {
        throw new AppError('User not found', 404);
      }

      // Validate current password
      if (!(await bcrypt.compare(currentPassword, user.password))) {
        throw new AppError('Current password is incorrect', 401);
      }

      // Update password
      user.password = newPassword;
      await user.save();

      logger.info(`Password changed for user: ${user.email}`);
    } catch (error) {
      logger.error('Password change error:', error);
      throw error;
    }
  }

  async requestPasswordReset(email: string): Promise<string> {
    try {
      const user = await User.findOne({ where: { email } });
      if (!user) {
        // Same answer either way, so the response does not reveal who has an account.
        return PASSWORD_RESET_MESSAGE;
      }

      // Generate reset token
      const resetToken = crypto.randomBytes(32).toString('hex');
      const hashedToken = crypto
        .createHash('sha256')
        .update(resetToken)
        .digest('hex');

      // Save token and expiry
      user.passwordResetToken = hashedToken;
      user.passwordResetExpires = new Date(Date.now() + 3600000); // 1 hour
      await user.save();

      logger.info(`Password reset requested for: ${user.email}`);

      // The raw token goes only to the user's inbox, never into the HTTP response.
      // TODO: deliver `resetToken` by email once an email service is configured.
      return PASSWORD_RESET_MESSAGE;
    } catch (error) {
      logger.error('Password reset request error:', error);
      throw error;
    }
  }

  async resetPassword(token: string, newPassword: string): Promise<void> {
    try {
      // Hash the token
      const hashedToken = crypto
        .createHash('sha256')
        .update(token)
        .digest('hex');

      // Find user with valid token
      const user = await User.findOne({
        where: {
          passwordResetToken: hashedToken,
        },
      });

      if (!user || !user.passwordResetExpires || user.passwordResetExpires < new Date()) {
        throw new AppError('Invalid or expired reset token', 400);
      }

      // Update password
      user.password = newPassword;
      user.passwordResetToken = undefined;
      user.passwordResetExpires = undefined;
      await user.save();

      logger.info(`Password reset completed for: ${user.email}`);
    } catch (error) {
      logger.error('Password reset error:', error);
      throw error;
    }
  }
}

export default new AuthService();