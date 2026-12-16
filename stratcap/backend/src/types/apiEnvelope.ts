/**
 * The shape of every JSON response from the API. The backend builds it in `utils/respond.ts`;
 * the frontend imports these types to read it.
 */
export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ApiSuccess<T> {
  success: true;
  /** A list endpoint puts the rows here, not under a named key. */
  data: T;
  message?: string;
  pagination?: Pagination;
}

export interface ApiFailure {
  success: false;
  error: string;
  details?: unknown;
}

export type ApiBody<T> = ApiSuccess<T> | ApiFailure;
