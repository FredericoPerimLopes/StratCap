import type { Response } from 'express';
import type { ApiFailure, ApiSuccess, Pagination } from '../types/apiEnvelope';

interface OkOptions {
  status?: number;
  message?: string;
  pagination?: Pagination;
}

/** Rows go in `data` and their pagination beside it: `sendOk(res, rows, { pagination })`. */
type NotAPage<T> = T extends { pagination: unknown } ? never : T;

export const pageInfo = (page: number, limit: number, total: number): Pagination => ({
  page,
  limit,
  total,
  totalPages: Math.ceil(total / limit),
});

export const sendOk = <T>(res: Response, data: NotAPage<T>, options: OkOptions = {}): void => {
  const { status = 200, message, pagination } = options;
  const body: ApiSuccess<T> = {
    success: true,
    data,
    ...(message !== undefined && { message }),
    ...(pagination !== undefined && { pagination }),
  };
  res.status(status).json(body);
};

export const sendError = (res: Response, status: number, error: string, details?: unknown): void => {
  const body: ApiFailure = { success: false, error, ...(details !== undefined && { details }) };
  res.status(status).json(body);
};
