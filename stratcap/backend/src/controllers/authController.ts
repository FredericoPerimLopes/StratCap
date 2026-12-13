import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import authService, { toPublicUser } from '../services/authService';
import { AuthRequest, generateToken, generateRefreshToken } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { config } from '../config/config';
import { User } from '../models';
import {
  assertTokenUsable,
  revokeAllForUser,
  revokeToken,
  RevocableClaims,
} from '../services/TokenRevocationService';
import logger from '../utils/logger';

const ACCESS_COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days
const REFRESH_COOKIE_MAX_AGE = 30 * 24 * 60 * 60 * 1000; // 30 days

/**
 * Options shared by the HttpOnly `jwt` and `refreshToken` cookies. Production uses
 * SameSite=strict over HTTPS; elsewhere SameSite=lax so a frontend served from another
 * localhost port still sends the cookie. Bearer-header auth (middleware/auth.ts) is unaffected.
 */
const authCookieBase = () => {
  const production = process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    secure: production,
    sameSite: (production ? 'strict' : 'lax') as 'strict' | 'lax',
    path: '/',
  };
};

const setAuthCookies = (res: Response, token: string, refreshToken: string): void => {
  const base = authCookieBase();
  res.cookie('jwt', token, { ...base, maxAge: ACCESS_COOKIE_MAX_AGE });
  res.cookie('refreshToken', refreshToken, { ...base, maxAge: REFRESH_COOKIE_MAX_AGE });
};

/** Claims of a correctly signed, unexpired token, or null for anything else. */
const verifiedClaims = (token: unknown, secret: string): RevocableClaims | null => {
  if (typeof token !== 'string' || !token) return null;
  try {
    const claims = jwt.verify(token, secret);
    return typeof claims === 'object' ? (claims as RevocableClaims) : null;
  } catch {
    return null;
  }
};

const presentedAccessToken = (req: Request): string | undefined => {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) return header.slice(7);
  return req.cookies?.jwt;
};

const clearAuthCookies = (res: Response): void => {
  // Clearing must use the same attributes the cookies were set with.
  res.clearCookie('jwt', authCookieBase());
  res.clearCookie('refreshToken', authCookieBase());
};

export class AuthController {
  async register(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const caller = (req as Request & { user?: { id: number; role: string } }).user;
      const user = await authService.register(req.body, caller ? { id: Number(caller.id), role: caller.role } : null);
      
      res.status(201).json({
        success: true,
        data: user,
      });
    } catch (error) {
      next(error);
    }
  }

  async login(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { email, password, mfaToken } = req.body;
      
      const result = await authService.login(email, password, mfaToken);

      setAuthCookies(res, result.token, result.refreshToken);

      res.status(200).json({
        success: true,
        data: {
          user: toPublicUser(result.user),
          token: result.token,
          refreshToken: result.refreshToken,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  async logout(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      // Revokes whatever valid tokens the caller presents; unsigned or expired ones need nothing.
      const access = verifiedClaims(presentedAccessToken(req), config.jwt.secret);
      if (access && access.type !== 'refresh') await revokeToken(access, 'access');
      const refresh = verifiedClaims(
        req.body?.refreshToken || req.cookies?.refreshToken,
        config.jwt.refreshSecret
      );
      if (refresh && refresh.type === 'refresh') await revokeToken(refresh, 'refresh');

      clearAuthCookies(res);

      res.status(200).json({
        success: true,
        message: 'Logged out successfully',
      });
    } catch (error) {
      next(error);
    }
  }

  async refreshToken(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      // The refresh token comes from the body, or from the HttpOnly cookie for browser clients.
      const refreshToken = req.body?.refreshToken || req.cookies?.refreshToken;

      if (!refreshToken) {
        throw new AppError('Refresh token required', 400);
      }

      const claims = verifiedClaims(refreshToken, config.jwt.refreshSecret);
      if (!claims || claims.type !== 'refresh') {
        throw new AppError('Invalid refresh token', 401);
      }
      const owner = await User.findByPk(claims.id);
      if (!owner) {
        throw new AppError('Invalid refresh token', 401);
      }
      await assertTokenUsable(claims, owner);

      const result = await authService.refreshToken(refreshToken);

      setAuthCookies(res, result.token, result.refreshToken);

      res.status(200).json({
        success: true,
        data: {
          user: toPublicUser(result.user),
          token: result.token,
          refreshToken: result.refreshToken,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /** Signs the caller out everywhere: every token issued to them so far stops working. */
  async logoutAll(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new AppError('User not authenticated', 401);
      }
      await revokeAllForUser(req.user.id);
      logger.info(`All sessions revoked by user ${req.user.id}`);
      clearAuthCookies(res);

      res.status(200).json({
        success: true,
        message: 'All sessions have been signed out',
      });
    } catch (error) {
      next(error);
    }
  }

  /** Admin: revoke every token of another user (e.g. a lost laptop or an offboarded employee). */
  async revokeUserSessions(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = Number(req.params.id);
      if (!Number.isInteger(userId) || userId <= 0) {
        throw new AppError('Invalid user id', 400);
      }
      const found = await revokeAllForUser(userId);
      if (!found) {
        throw new AppError('User not found', 404);
      }
      logger.info(`Admin ${req.user?.id} revoked all sessions of user ${userId}`);

      res.status(200).json({
        success: true,
        message: 'All sessions of the user have been revoked',
      });
    } catch (error) {
      next(error);
    }
  }

  async getProfile(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new AppError('User not found', 404);
      }

      res.status(200).json({
        success: true,
        data: toPublicUser(req.user),
      });
    } catch (error) {
      next(error);
    }
  }

  async updateProfile(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new AppError('User not found', 404);
      }

      const { firstName, lastName } = req.body;

      if (firstName) req.user.firstName = firstName;
      if (lastName) req.user.lastName = lastName;

      await req.user.save();

      res.status(200).json({
        success: true,
        data: toPublicUser(req.user),
      });
    } catch (error) {
      next(error);
    }
  }

  async changePassword(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.userId) {
        throw new AppError('User not authenticated', 401);
      }

      const { currentPassword, newPassword } = req.body;
      await authService.changePassword(parseInt(req.userId!), currentPassword, newPassword);

      // The password change revoked every earlier token, including this one; hand the caller a
      // fresh pair so only the other sessions are signed out.
      const user = await User.findByPk(parseInt(req.userId!));
      if (!user) {
        throw new AppError('User not found', 404);
      }
      const token = generateToken(user);
      const refreshToken = generateRefreshToken(user);
      setAuthCookies(res, token, refreshToken);

      res.status(200).json({
        success: true,
        message: 'Password changed successfully',
        data: { token, refreshToken },
      });
    } catch (error) {
      next(error);
    }
  }

  async setupMFA(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.userId) {
        throw new AppError('User not authenticated', 401);
      }

      const result = await authService.setupMFA(parseInt(req.userId!));

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  async verifyMFA(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.userId) {
        throw new AppError('User not authenticated', 401);
      }

      const { token } = req.body;
      const verified = await authService.verifyMFA(parseInt(req.userId!), token);

      if (!verified) {
        throw new AppError('Invalid MFA token', 400);
      }

      res.status(200).json({
        success: true,
        message: 'MFA enabled successfully',
      });
    } catch (error) {
      next(error);
    }
  }

  async disableMFA(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.userId) {
        throw new AppError('User not authenticated', 401);
      }

      const { token, password } = req.body ?? {};
      await authService.disableMFA(parseInt(req.userId!), { token, password });

      res.status(200).json({
        success: true,
        message: 'MFA disabled successfully',
      });
    } catch (error) {
      next(error);
    }
  }

  async requestPasswordReset(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { email } = req.body;
      const message = await authService.requestPasswordReset(email);

      res.status(200).json({
        success: true,
        message,
      });
    } catch (error) {
      next(error);
    }
  }

  async resetPassword(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { token, password } = req.body;
      await authService.resetPassword(token, password);

      res.status(200).json({
        success: true,
        message: 'Password reset successfully',
      });
    } catch (error) {
      next(error);
    }
  }
}

export default new AuthController();