import bcrypt from 'bcrypt';
import crypto from 'crypto';
import speakeasy from 'speakeasy';
import qrcode from 'qrcode';
import { User } from '../models';
import { AppError } from '../middleware/errorHandler';
import { generateToken, generateRefreshToken } from '../middleware/auth';
import logger from '../utils/logger';
import { sendPasswordResetLink } from './passwordResetMail';

interface LoginResult {
  user: User;
  token: string;
  refreshToken: string;
}

interface MFASetupResult {
  secret: string;
  qrCode: string;
}

export const MFA_CODE_REQUIRED = 'Enter the six-digit code from your authenticator app';

export class AuthService {
  private codeMatches(user: User, token: string): boolean {
    return Boolean(user.mfaSecret) && speakeasy.totp.verify({
      secret: user.mfaSecret!, encoding: 'base32', token: String(token), window: 1,
    });
  }

  async mfaStatus(userId: number): Promise<{ enabled: boolean }> {
    const user = await User.findByPk(userId, { attributes: ['id', 'mfaEnabled'] });
    return { enabled: Boolean(user?.mfaEnabled) };
  }

  async register(data: {
    email: string;
    password: string;
    firstName: string;
    lastName: string;
  }): Promise<User> {
    try {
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
        role: 'viewer',
        // Pending: an administrator approves the account before it can sign in.
        isActive: false,
      });

      // Remove password from response
      user.password = undefined as any;

      logger.info(`New user registered: ${user.email}`);
      return user;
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

      // Said only to someone who has the right password. 403, not 401: signing in again will not help.
      if (!user.isActive) {
        throw new AppError(
          user.accountStatus === 'pending'
            ? 'Your account is waiting for an administrator to approve it'
            : 'Your account has been disabled. Ask an administrator to enable it.',
          403
        );
      }

      if (user.mfaEnabled) {
        if (!mfaToken) {
          throw new AppError(MFA_CODE_REQUIRED, 401);
        }
        if (!this.codeMatches(user, mfaToken)) {
          throw new AppError('That code is not right. Enter the current code from your authenticator app.', 401);
        }
      }

      // Update last login
      user.lastLogin = new Date();
      await user.save();

      // Generate tokens
      const token = generateToken(user);
      const refreshToken = generateRefreshToken(user);

      // Remove sensitive data
      user.password = undefined as any;
      user.mfaSecret = undefined;

      logger.info(`User logged in: ${user.email}`);
      return { user, token, refreshToken };
    } catch (error) {
      logger.error('Login error:', error);
      throw error;
    }
  }

  async refreshToken(refreshToken: string): Promise<LoginResult> {
    try {
      const jwt = require('jsonwebtoken');
      const config = require('../config/config').config;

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

      // Remove sensitive data
      user.password = undefined as any;
      user.mfaSecret = undefined;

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

      // A new secret would lock out the authenticator already enrolled.
      if (user.mfaEnabled) {
        throw new AppError('Two-step sign-in is already on. Turn it off before enrolling again.', 409);
      }

      // Generate secret
      const secret = speakeasy.generateSecret({
        name: `StratCap (${user.email})`,
      });

      // Save secret to user
      user.mfaSecret = secret.base32;
      await user.save();

      // Generate QR code
      const qrCode = await qrcode.toDataURL(secret.otpauth_url!);

      return {
        secret: secret.base32,
        qrCode,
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

      const verified = this.codeMatches(user, token);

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

  /** Turning it off takes a current code, so a borrowed session cannot remove the second step. */
  async disableMFA(userId: number, token?: string): Promise<void> {
    try {
      const user = await User.findByPk(userId);
      if (!user) {
        throw new AppError('User not found', 404);
      }
      if (user.mfaEnabled && !this.codeMatches(user, token ?? '')) {
        throw new AppError('Enter the current code from your authenticator app to turn two-step sign-in off', 400);
      }

      // Sequelize's save() skips undefined, so the secret must be set to null to be cleared.
      user.set({ mfaEnabled: false, mfaSecret: null } as any);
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

  // The reply is the same whether or not the account exists, and never carries the token: whoever holds it can set the password.
  async requestPasswordReset(email: string): Promise<string> {
    const reply = 'If an account exists with this email, a password reset link has been sent.';
    try {
      const user = await User.findOne({ where: { email } });
      if (!user) {
        return reply;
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

      const base = process.env.FRONTEND_URL || 'http://localhost:3000';
      const link = `${base}/auth/reset-password?token=${resetToken}`;
      // The mailer delivers the link, or holds it in the outbox when no SMTP server is configured.
      // Outside production it is also logged so a developer can finish the reset.
      if (process.env.NODE_ENV !== 'production') {
        logger.info(`Password reset link (development only): ${link}`);
      }
      await sendPasswordResetLink(user, link);

      return reply;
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
      // Sequelize's save() skips undefined, so the token must be set to null for it to stop working.
      user.set({ passwordResetToken: null, passwordResetExpires: null } as any);
      await user.save();

      logger.info(`Password reset completed for: ${user.email}`);
    } catch (error) {
      logger.error('Password reset error:', error);
      throw error;
    }
  }
}

export default new AuthService();