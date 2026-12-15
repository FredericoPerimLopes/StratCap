import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config/config';
import { User } from '../models';
import { v4 as uuidv4 } from 'uuid';
import { AppError } from './errorHandler';
import { assertWithinAccessBoundary } from './accessBoundary';
import { assertTokenUsable, RevocableClaims } from '../services/TokenRevocationService';
import { Role, withPolicy } from './routePolicy';

export interface AuthRequest extends Request {
  user?: User;
  userId?: string;
}

export const generateToken = (user: User): string => {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
      iatMs: Date.now(),
    },
    config.jwt.secret,
    {
      expiresIn: config.jwt.expiresIn,
      jwtid: uuidv4(),
    } as jwt.SignOptions
  );
};

export const generateRefreshToken = (user: User): string => {
  return jwt.sign(
    {
      id: user.id,
      type: 'refresh',
      iatMs: Date.now(),
    },
    config.jwt.refreshSecret,
    {
      expiresIn: config.jwt.refreshExpiresIn,
      jwtid: uuidv4(),
    } as jwt.SignOptions
  );
};

export const protect = withPolicy(async (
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

    // Verify token
    const decoded = jwt.verify(token, config.jwt.secret) as RevocableClaims & {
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

    await assertTokenUsable(decoded, user);
    assertWithinAccessBoundary(user, req);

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
}, { kind: 'session' });

export const authorize = (...roles: Role[]) => {
  return withPolicy((req: AuthRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError('User not authenticated', 401));
    }

    if (!roles.includes(req.user.role)) {
      return next(
        new AppError('You do not have permission to perform this action', 403)
      );
    }

    next();
  }, { kind: 'roles', roles });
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
      const decoded = jwt.verify(token, config.jwt.secret) as RevocableClaims;

      const user = await User.findByPk(decoded.id);
      if (user && user.isActive) {
        await assertTokenUsable(decoded, user);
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