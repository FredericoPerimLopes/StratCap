import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config/config';
import { User } from '../models';
import { AppError } from './errorHandler';

export interface AuthRequest extends Request {
  user?: User;
  userId?: string;
}

// Outside production any credentials sign in as one development user. It is stored in
// Users, because tables such as JournalEntries reference the acting user by foreign key.
export const devAuthEnabled = (): boolean =>
  process.env.NODE_ENV !== 'production' || process.env.TESTING_MODE === 'true';

export const MOCK_TOKEN = 'mock-jwt-token-for-testing';
const DEV_USER_EMAIL = 'test@example.com';
let devUser: Promise<User> | undefined;

export const getDevUser = (): Promise<User> => {
  devUser ??= User.findOrCreate({
    where: { email: DEV_USER_EMAIL },
    defaults: {
      email: DEV_USER_EMAIL,
      password: crypto.randomBytes(24).toString('hex'),
      firstName: 'Test',
      lastName: 'User',
      role: 'admin',
      isActive: true,
      mfaEnabled: false,
    },
  }).then(([user]) => user);
  devUser.catch(() => { devUser = undefined; });
  return devUser;
};

export const generateToken = (user: User): string => {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
    },
    config.jwt.secret,
    {
      expiresIn: config.jwt.expiresIn,
    } as jwt.SignOptions
  );
};

export const generateRefreshToken = (user: User): string => {
  return jwt.sign(
    {
      id: user.id,
      type: 'refresh',
    },
    config.jwt.refreshSecret,
    {
      expiresIn: config.jwt.refreshExpiresIn,
    } as jwt.SignOptions
  );
};

export const protect = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    let token: string | undefined;

    // Check for token in header
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }

    // Check for token in cookies
    if (!token && req.cookies?.jwt) {
      token = req.cookies.jwt;
    }

    if (!token) {
      throw new AppError('Not authorized to access this route', 401);
    }

    // Development sign-in: the mock token stands for the stored development user.
    if (token === MOCK_TOKEN && devAuthEnabled()) {
      const user = await getDevUser();
      req.user = user;
      req.userId = user.id.toString();
      return next();
    }

    // Verify token
    const decoded = jwt.verify(token, config.jwt.secret) as {
      id: number;
      email: string;
      role: string;
    };

    // Check if user still exists
    const user = await User.findByPk(decoded.id);
    if (!user) {
      throw new AppError('The user belonging to this token no longer exists', 401);
    }

    // Check if user is active
    if (!user.isActive) {
      throw new AppError('Your account has been deactivated', 401);
    }

    // Grant access to protected route
    req.user = user;
    req.userId = user.id.toString();
    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      next(new AppError('Invalid token', 401));
    } else if (error instanceof jwt.TokenExpiredError) {
      next(new AppError('Token has expired', 401));
    } else {
      next(error);
    }
  }
};

// Routes name job roles (fund_manager, credit_admin, accountant) that User.role cannot hold.
// Each stored role grants the route roles below. admin passes every check.
const ROLE_GRANTS: Record<string, string[]> = {
  manager: ['manager', 'fund_manager', 'credit_admin', 'accountant', 'analyst', 'viewer'],
  analyst: ['analyst', 'viewer'],
  viewer: ['viewer'],
};
const passes = (role: string, allowed: string[]): boolean =>
  role === 'admin' || (ROLE_GRANTS[role] ?? [role]).some((granted) => allowed.includes(granted));

export const authorize = (...roles: string[]) => {
  return (req: AuthRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError('User not authenticated', 401));
    }

    if (!passes(req.user.role, roles)) {
      return next(
        new AppError('You do not have permission to perform this action', 403)
      );
    }

    next();
  };
};

// Routers that check roles on every write themselves, and give viewers some (running a query).
const OWN_ROLE_CHECKS = /^\/(credit-facilities|data-analysis|general-ledger|global-entities|scenarios|configuration)(\/|$)/;

export const readOnlyViewers = (req: AuthRequest, _res: Response, next: NextFunction): void => {
  const reads = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (!reads && req.user?.role === 'viewer' && !OWN_ROLE_CHECKS.test(req.path)) {
    return next(new AppError('You do not have permission to perform this action', 403));
  }
  next();
};

export const optionalAuth = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    let token: string | undefined;

    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token && req.cookies?.jwt) {
      token = req.cookies.jwt;
    }

    if (token) {
      const decoded = jwt.verify(token, config.jwt.secret) as {
        id: number;
        email: string;
        role: string;
      };

      const user = await User.findByPk(decoded.id);
      if (user && user.isActive) {
        req.user = user;
        req.userId = user.id.toString();
      }
    }

    next();
  } catch (error) {
    // Continue without authentication
    next();
  }
};

// Export aliases for compatibility
export const auth = protect;
export const authenticateToken = protect;