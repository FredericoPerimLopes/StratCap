import { Request, Response, NextFunction } from 'express';
import authService, { toPublicUser } from '../services/authService';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';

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

export class AuthController {
  async register(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = await authService.register(req.body);
      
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

  async logout(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      // Clearing must use the same attributes the cookies were set with.
      res.clearCookie('jwt', authCookieBase());
      res.clearCookie('refreshToken', authCookieBase());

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

      res.status(200).json({
        success: true,
        message: 'Password changed successfully',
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