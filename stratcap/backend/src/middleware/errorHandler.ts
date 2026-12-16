import { Request, Response, NextFunction } from 'express';
import logger from '../utils/logger';
import { sendAlert } from '../utils/alerting';
import { getRoutePattern } from '../utils/metrics';
import { sendError } from '../utils/respond';

export class AppError extends Error {
  statusCode: number;
  isOperational: boolean;

  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = true;

    Error.captureStackTrace(this, this.constructor);
  }
}

// Postgres error codes that mean the request carried bad input, not a server fault.
const PG_CLIENT_ERROR_CODES: Record<string, string> = {
  '22P02': 'Invalid input syntax',
  '22003': 'Numeric value out of range',
  '22001': 'Value too long for column',
  '22007': 'Invalid date or time value',
  '22008': 'Date or time value out of range',
  '23502': 'A required field is missing',
  '23514': 'Value violates a check constraint',
};

const fromSequelizeError = (err: any): AppError | null => {
  switch (err?.name) {
    case 'SequelizeValidationError': {
      const message = (err.errors || []).map((e: any) => e.message).join(', ');
      return new AppError(message || 'Validation error', 400);
    }
    case 'SequelizeUniqueConstraintError': {
      const fields = Object.keys(err.fields || {});
      const message = fields.length
        ? `A record with this ${fields.join(', ')} already exists`
        : 'A record with these values already exists';
      return new AppError(message, 409);
    }
    case 'SequelizeForeignKeyConstraintError':
      return new AppError('A referenced record does not exist or is still in use', 400);
    case 'SequelizeDatabaseError': {
      const code = err.parent?.code ?? err.original?.code;
      if (code && PG_CLIENT_ERROR_CODES[code]) {
        return new AppError(PG_CLIENT_ERROR_CODES[code], 400);
      }
      if (/invalid input value for enum/i.test(err.message)) {
        return new AppError('Invalid value for a field', 400);
      }
      return null;
    }
    default:
      return null;
  }
};

/**
 * The AppError an error stands for, or null when it is a server fault: an AppError itself, an error
 * that carries a 4xx status (a refused status change, malformed JSON), or a Sequelize error that
 * the request caused.
 */
const asAppError = (err: unknown): AppError | null => {
  if (err instanceof AppError) return err;
  const { status, statusCode } = (err ?? {}) as { status?: unknown; statusCode?: unknown };
  const carried = status ?? statusCode;
  if (err instanceof Error && typeof carried === 'number' && carried >= 400 && carried < 500) {
    return new AppError(err.message, carried);
  }
  return fromSequelizeError(err);
};

/** The status an error is answered with: the error handler's, or `fallback` when it is a server fault. */
export const statusOf = (err: unknown, fallback: number): number => asAppError(err)?.statusCode ?? fallback;

export const errorHandler = (
  err: Error | AppError,
  req: Request,
  res: Response,
  _next: NextFunction
): void => {
  const error = asAppError(err) ?? new AppError(err.message, 500);

  const statusCode = error.statusCode || 500;
  const entry = {
    message: err.message,
    name: err.name,
    statusCode,
    url: req.url,
    method: req.method,
    ip: req.ip,
  };
  // The stack goes to the log only, never into the response.
  if (statusCode >= 500) {
    logger.error({ ...entry, stack: err.stack });
    sendAlert({
      kind: 'http_5xx',
      status: statusCode,
      method: req.method,
      route: getRoutePattern(req),
      errorName: err.name,
      message: err.message,
    });
  } else {
    logger.warn(entry);
  }

  // Unexpected failures keep their detail out of production responses.
  const hidden = statusCode >= 500 && !(err instanceof AppError) && process.env.NODE_ENV === 'production';
  sendError(res, statusCode, hidden ? 'Server Error' : error.message || 'Server Error');
};

export const notFound = (req: Request, _res: Response, next: NextFunction): void => {
  const error = new AppError(`Not found - ${req.originalUrl}`, 404);
  next(error);
};