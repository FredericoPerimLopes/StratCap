import { Request, Response, NextFunction } from 'express';
import authService, { MFA_CODE_REQUIRED } from '../services/authService';
import { AuthRequest, devAuthEnabled, getDevUser, MOCK_TOKEN } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';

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
      
      // TESTING BYPASS: Allow any credentials during testing
      if (devAuthEnabled()) {
        const devUser = await getDevUser();
        res.locals.auditUserId = devUser.id;
        const mockResult = {
          user: {
            id: devUser.id,
            email: devUser.email,
            firstName: devUser.firstName,
            lastName: devUser.lastName,
            role: devUser.role,
            isActive: devUser.isActive,
            mfaEnabled: devUser.mfaEnabled,
            lastLogin: new Date().toISOString(),
          },
          token: MOCK_TOKEN,
          refreshToken: 'mock-refresh-token-for-testing'
        };

        // Set cookies
        const cookieOptions = {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'strict' as const,
          maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
        };

        res.cookie('jwt', mockResult.token, cookieOptions);
        res.cookie('refreshToken', mockResult.refreshToken, {
          ...cookieOptions,
          maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
        });

        res.status(200).json({
          success: true,
          data: mockResult,
        });
        return;
      }

      // Normal authentication flow for production
      const result = await authService.login(email, password, mfaToken);
      res.locals.auditUserId = result.user.id;

      // Set cookies
      const cookieOptions = {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict' as const,
        maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
      };

      res.cookie('jwt', result.token, cookieOptions);
      res.cookie('refreshToken', result.refreshToken, {
        ...cookieOptions,
        maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
      });

      res.status(200).json({
        success: true,
        data: {
          user: result.user,
          token: result.token,
          refreshToken: result.refreshToken,
        },
      });
    } catch (error) {
      // The password was right and a code is still owed: tell the page to ask for it.
      if (error instanceof AppError && error.message === MFA_CODE_REQUIRED) {
        res.status(401).json({ success: false, error: error.message, mfaRequired: true });
        return;
      }
      next(error);
    }
  }

  async logout(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.clearCookie('jwt');
      res.clearCookie('refreshToken');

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
      const { refreshToken } = req.body;
      
      if (!refreshToken) {
        throw new AppError('Refresh token required', 400);
      }

      const result = await authService.refreshToken(refreshToken);

      // Set new cookies
      const cookieOptions = {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict' as const,
        maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
      };

      res.cookie('jwt', result.token, cookieOptions);
      res.cookie('refreshToken', result.refreshToken, {
        ...cookieOptions,
        maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
      });

      res.status(200).json({
        success: true,
        data: {
          user: result.user,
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
        data: req.user,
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
        data: req.user,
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

  async mfaStatus(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      res.status(200).json({ success: true, data: await authService.mfaStatus(req.user!.id) });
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

      await authService.disableMFA(parseInt(req.userId!), req.body?.token);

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