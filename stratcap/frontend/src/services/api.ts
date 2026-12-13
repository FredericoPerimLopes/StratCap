import axios, { AxiosInstance, AxiosResponse, AxiosError } from 'axios';
import { store } from '../store/store';
import { clearCredentials, refreshTokens } from '../store/slices/authSlice';
import type { FundAssetClass, FundLiquidityStructure } from '../types/api';

const API_BASE_URL = (import.meta as any).env?.VITE_API_URL || 'http://localhost:8000/api';

// Create axios instance
const api: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
  },
  withCredentials: true,
});

// Request interceptor
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Auth endpoints answer 401 for bad credentials or a bad refresh token; retrying them through a
// refresh would loop.
const AUTH_ENDPOINTS = ['/auth/login', '/auth/register', '/auth/refresh-token'];
const isAuthEndpoint = (url?: string) => !!url && AUTH_ENDPOINTS.some((path) => url.includes(path));

// Every 401 that arrives while a refresh is running waits on this one promise.
let refreshPromise: Promise<string> | null = null;

const refreshAccessToken = (): Promise<string> => {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      const res = await store.dispatch(refreshTokens());
      if (refreshTokens.fulfilled.match(res) && res.payload?.token) {
        return res.payload.token;
      }
      throw new Error('Token refresh failed');
    })().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
};

const signOutAndRedirect = () => {
  store.dispatch(clearCredentials());
  localStorage.removeItem('token');
  localStorage.removeItem('refreshToken');
  if (!window.location.pathname.startsWith('/auth/login')) {
    window.location.href = '/auth/login';
  }
};

// Response interceptor
api.interceptors.response.use(
  (response: AxiosResponse) => {
    return response;
  },
  async (error: AxiosError) => {
    const originalRequest = error.config as any;

    if (
      error.response?.status !== 401 ||
      !originalRequest ||
      originalRequest._retry ||
      isAuthEndpoint(originalRequest.url)
    ) {
      return Promise.reject(error);
    }

    const storedRefreshToken = localStorage.getItem('refreshToken');
    if (!storedRefreshToken) {
      signOutAndRedirect();
      return Promise.reject(error);
    }

    originalRequest._retry = true;
    try {
      const token = await refreshAccessToken();
      originalRequest.headers = originalRequest.headers ?? {};
      originalRequest.headers.Authorization = `Bearer ${token}`;
      return api(originalRequest);
    } catch {
      signOutAndRedirect();
      return Promise.reject(error);
    }
  }
);

// API response interface
/** Decimal amounts arrive as strings (DECIMAL columns) or numbers (computed values). */
export type DecimalValue = string | number | null;

interface APIResponse<T = any> {
  success: boolean;
  data: T;
  message?: string;
  pagination?: {
    total: number;
    page: number;
    limit: number;
    pages: number;
  };
}

// Auth API
export const authAPI = {
  login: (credentials: { email: string; password: string; mfaToken?: string }) =>
    api.post<APIResponse<{ user: any; token: string; refreshToken: string }>>('/auth/login', credentials),

  register: (userData: {
    email: string;
    password: string;
    firstName: string;
    lastName: string;
    role?: string;
  }) => api.post<APIResponse<any>>('/auth/register', userData),

  logout: () => api.post<APIResponse>('/auth/logout'),

  getProfile: () => api.get<APIResponse<any>>('/auth/profile'),

  updateProfile: (userData: { firstName?: string; lastName?: string }) =>
    api.patch<APIResponse<any>>('/auth/profile', userData),

  changePassword: (passwordData: { currentPassword: string; newPassword: string }) =>
    api.post<APIResponse>('/auth/password/change', passwordData),

  refreshToken: (refreshToken: string) =>
    api.post<APIResponse<{ user: any; token: string; refreshToken: string }>>('/auth/refresh-token', {
      refreshToken,
    }),

  requestPasswordReset: (email: string) =>
    api.post<APIResponse>('/auth/password/forgot', { email }),

  resetPassword: (token: string, password: string) =>
    api.post<APIResponse>('/auth/password/reset', { token, password }),

  setupMFA: () => api.post<APIResponse<{ secret: string; qrCode: string }>>('/auth/mfa/setup'),

  verifyMFA: (token: string) => api.post<APIResponse>('/auth/mfa/verify', { token }),

  disableMFA: () => api.post<APIResponse>('/auth/mfa/disable'),
};

// Fund Family API
export const fundFamilyAPI = {
  getAll: (params?: { page?: number; limit?: number; search?: string; status?: string }) =>
    api.get<APIResponse<any[]>>('/fund-families', { params }),

  getById: (id: number) => api.get<APIResponse<any>>(`/fund-families/${id}`),

  getSummary: (id: number) => api.get<APIResponse<any>>(`/fund-families/${id}/summary`),

  create: (data: any) => api.post<APIResponse<any>>('/fund-families', data),

  update: (id: number, data: any) => api.patch<APIResponse<any>>(`/fund-families/${id}`, data),

  delete: (id: number) => api.delete<APIResponse>(`/fund-families/${id}`),

  addUser: (id: number, userId: number) =>
    api.post<APIResponse>(`/fund-families/${id}/users`, { userId }),

  removeUser: (id: number, userId: number) =>
    api.delete<APIResponse>(`/fund-families/${id}/users/${userId}`),
};

// Fund API
export type {
  Fund,
  FundAssetClass,
  FundLiquidityStructure,
  FundTaxStructure,
  FundParentSummary,
} from '../types/api';

export interface FundListParams {
  page?: number;
  limit?: number;
  search?: string;
  fundFamilyId?: number;
  assetClass?: FundAssetClass;
  liquidityStructure?: FundLiquidityStructure;
}

export const fundAPI = {
  getAll: (params?: FundListParams) =>
    api.get<APIResponse<any[]>>('/funds', { params }),

  getById: (id: number) => api.get<APIResponse<any>>(`/funds/${id}`),

  create: (data: any) => api.post<APIResponse<any>>('/funds', data),

  update: (id: number, data: any) => api.patch<APIResponse<any>>(`/funds/${id}`, data),

  delete: (id: number) => api.delete<APIResponse>(`/funds/${id}`),

  getInvestorClasses: (fundId: number) =>
    api.get<APIResponse<any[]>>(`/funds/${fundId}/investor-classes`),
};

// Investor API
export const investorAPI = {
  getAll: (params?: { page?: number; limit?: number; search?: string; type?: string }) =>
    api.get<APIResponse<any[]>>('/investors', { params }),

  getById: (id: number) => api.get<APIResponse<any>>(`/investors/${id}`),

  getByFund: (fundId: number) => api.get<APIResponse<any[]>>(`/investors/fund/${fundId}`),

  create: (data: any) => api.post<APIResponse<any>>('/investors', data),

  update: (id: number, data: any) => api.patch<APIResponse<any>>(`/investors/${id}`, data),

  delete: (id: number) => api.delete<APIResponse>(`/investors/${id}`),

  getPortfolio: (id: number) => api.get<APIResponse<any>>(`/investors/${id}/portfolio`),

  getDueDiligence: (id: number) => api.get<APIResponse<any>>(`/investors/${id}/due-diligence`),

  updateKycStatus: (id: number, kycStatus: 'pending' | 'approved' | 'rejected' | 'expired') =>
    api.patch<APIResponse<any>>(`/investors/${id}/kyc-status`, { kycStatus }),

  updateAmlStatus: (id: number, amlStatus: 'pending' | 'approved' | 'rejected' | 'expired') =>
    api.patch<APIResponse<any>>(`/investors/${id}/aml-status`, { amlStatus }),
};

// Commitment API
export const commitmentAPI = {
  getAll: (params?: { page?: number; limit?: number; fundId?: number; investorId?: number }) =>
    api.get<APIResponse<any[]>>('/commitments', { params }),

  getById: (id: number) => api.get<APIResponse<any>>(`/commitments/${id}`),

  create: (data: any) => api.post<APIResponse<any>>('/commitments', data),

  update: (id: number, data: any) => api.patch<APIResponse<any>>(`/commitments/${id}`, data),

  updateStatus: (id: number, status: 'pending' | 'active' | 'suspended' | 'terminated', reason?: string) =>
    api.patch<APIResponse<any>>(`/commitments/${id}/status`, { status, reason }),

  delete: (id: number) => api.delete<APIResponse>(`/commitments/${id}`),
};

// Capital Activity API
export const capitalActivityAPI = {
  getAll: (params?: { page?: number; limit?: number; fundId?: number; eventType?: string }) =>
    api.get<APIResponse<any[]>>('/capital-activities', { params }),

  getById: (id: number) => api.get<APIResponse<any>>(`/capital-activities/${id}`),

  create: (data: any) => api.post<APIResponse<any>>('/capital-activities', data),

  update: (id: number, data: any) => api.put<APIResponse<any>>(`/capital-activities/${id}`, data),

  cancel: (id: number, reason?: string) =>
    api.put<APIResponse<any>>(`/capital-activities/${id}/cancel`, { reason }),

  delete: (id: number) => api.delete<APIResponse>(`/capital-activities/${id}`),

  approve: (id: number) => api.put<APIResponse>(`/capital-activities/${id}/approve`),

  complete: (id: number) => api.post<APIResponse>(`/capital-activities/${id}/complete`),
  
  // Capital Call specific endpoints
  createCapitalCall: (data: {
    fundId: number;
    eventNumber: string;
    eventDate: string;
    dueDate?: string;
    description: string;
    totalAmount: string;
    baseAmount?: string;
    feeAmount?: string;
    expenseAmount?: string;
    purpose?: string;
    allocationMethod: 'pro_rata' | 'custom' | 'class_based';
    customAllocations?: Array<{ commitmentId: number; amount: string }>;
  }) => 
    api.post<APIResponse<any>>('/capital-activities/capital-calls', data),
  getCapitalCallTemplate: (fundId: number) => 
    api.get<APIResponse<any>>(`/capital-activities/capital-calls/template/${fundId}`),
  calculateAllocations: (fundId: number, amount: number) => 
    api.post<APIResponse<any>>(`/capital-activities/capital-calls/allocations`, { fundId, amount }),
  sendNotifications: (id: number, options: any) => 
    api.post<APIResponse<any>>(`/capital-activities/${id}/notifications`, options),
  dispatchNotices: (id: number) =>
    api.post<APIResponse<any>>(`/capital-activities/${id}/dispatch-notices`),
  
  // Distribution specific endpoints
  createDistribution: (data: {
    fundId: number;
    eventNumber: string;
    eventDate: string;
    description: string;
    totalDistributionAmount: string;
    distributionBreakdown: {
      returnOfCapital: string;
      gain: string;
      carriedInterest: string;
      managementFees: string;
      otherFees: string;
      expenses: string;
    };
    waterfallTier?: number;
  }) => 
    api.post<APIResponse<any>>('/capital-activities/distributions', data),
  getDistributionTemplate: (fundId: number) => 
    api.get<APIResponse<any>>(`/capital-activities/distributions/template/${fundId}`)
};

// Transaction API
export const transactionAPI = {
  getAll: (params?: {
    page?: number;
    limit?: number;
    fundId?: number;
    commitmentId?: number;
    capitalActivityId?: number;
    transactionType?: string;
    startDate?: string;
    endDate?: string;
    search?: string;
  }) => api.get<APIResponse<any[]>>('/transactions', { params }),

  getById: (id: number) => api.get<APIResponse<any>>(`/transactions/${id}`),

  create: (data: any) => api.post<APIResponse<any>>('/transactions', data),

  update: (id: number, data: any) => api.patch<APIResponse<any>>(`/transactions/${id}`, data),

  delete: (id: number) => api.delete<APIResponse>(`/transactions/${id}`),
};

// Fee Management API
export const feeAPI = {
  // Fee Calculations
  getFeeCalculations: (fundId: number, params?: { 
    startDate?: string; 
    endDate?: string; 
    feeType?: string;
  }) => api.get<APIResponse<any[]>>(`/fees/funds/${fundId}/calculations`, { params }),

  getFeeSummary: (fundId: number, params?: { year?: number }) => 
    api.get<APIResponse<any>>(`/fees/funds/${fundId}/summary`, { params }),

  calculateManagementFee: (fundId: number, data: {
    periodStartDate: string;
    periodEndDate: string;
    basisType?: string;
    customBasisAmount?: number;
    isAccrual?: boolean;
    useTimeWeighted?: boolean;
  }) => api.post<APIResponse<any>>(`/fees/funds/${fundId}/management-fees/calculate`, data),

  calculateCarriedInterest: (fundId: number, data: {
    asOfDate: string;
    distributionAmount?: number;
    useAccrualMethod?: boolean;
    onDistribution?: boolean;
  }) => api.post<APIResponse<any>>(`/fees/funds/${fundId}/carried-interest/calculate`, data),

  // Fee Postings
  postFeeCalculation: (calculationId: number) => 
    api.post<APIResponse>(`/fees/calculations/${calculationId}/post`),

  reverseFeeCalculation: (calculationId: number, data: { reason: string }) => 
    api.post<APIResponse>(`/fees/calculations/${calculationId}/reverse`, data),

  // Fee Offsets
  createFeeOffset: (calculationId: number, data: {
    offsetType: string;
    offsetAmount: number;
    description: string;
    sourceReference?: string;
    offsetDate?: string;
  }) => api.post<APIResponse<any>>(`/fees/calculations/${calculationId}/offsets`, data),

  getPendingOffsets: (params?: { fundId?: number }) => 
    api.get<APIResponse<any[]>>('/fees/offsets/pending', { params }),

  approveFeeOffset: (offsetId: number, data?: { userId?: number }) => 
    api.post<APIResponse>(`/fees/offsets/${offsetId}/approve`, data),

  getOffsetSummary: (fundId: number, params?: { year?: number }) => 
    api.get<APIResponse<any>>(`/fees/funds/${fundId}/offsets/summary`, { params }),

  // Fee Basis
  createFeeBasisSnapshot: (fundId: number, data: {
    asOfDate: string;
    basisData: object;
    currency?: string;
  }) => api.post<APIResponse<any>>(`/fees/funds/${fundId}/basis/snapshot`, data),

  getFeeBasisHistory: (fundId: number, params?: {
    basisType?: string;
    startDate?: string;
    endDate?: string;
  }) => api.get<APIResponse<any[]>>(`/fees/funds/${fundId}/basis/history`, { params }),

  // Health check
  healthCheck: () => api.get<APIResponse>('/fees/health'),
};

// Waterfall API
export type WaterfallStructure = 'european' | 'american';
export type PreferredReturnCompounding = 'compound' | 'simple';

export const waterfallAPI = {
  // Main waterfall calculations
  calculateWaterfall: (data: {
    fundId: number;
    distributionAmount: string;
    distributionDate: string;
    calculationType?: 'distribution' | 'hypothetical' | 'irr_analysis';
    capitalActivityId?: number;
    waterfallType?: WaterfallStructure;
    preferredReturnCompounding?: PreferredReturnCompounding;
  }) => api.post<APIResponse<any>>('/waterfall/calculate', data),

  // GP clawback exposure (carry paid vs carry earned on whole-fund results)
  calculateClawback: (data: {
    fundId: number;
    asOfDate?: string;
    waterfallType?: WaterfallStructure;
    totalDistributions?: string;
    totalContributions?: string;
    totalCarriedInterestPaid?: string;
    carriedInterestRate?: string;
  }) => api.post<APIResponse<any>>('/waterfall/clawback/calculate', data),

  // Get waterfall calculations
  getWaterfallCalculation: (id: number) => 
    api.get<APIResponse<any>>(`/waterfall/${id}`),

  getFundWaterfallCalculations: (fundId: number, params?: { page?: number; limit?: number }) =>
    api.get<APIResponse<any>>(`/waterfall/fund/${fundId}`, { params }),

  // Hypothetical scenarios
  createHypotheticalScenarios: (data: {
    fundId: number;
    scenarios: Array<{
      name: string;
      totalProceedsAmount: number;
      parameters?: object;
    }>;
  }) => api.post<APIResponse<any[]>>('/waterfall/hypothetical', data),

  // Calculation management
  getAuditTrail: (calculationId: number) => 
    api.get<APIResponse<any[]>>(`/waterfall/${calculationId}/audit`),

  validateCalculation: (calculationId: number) => 
    api.get<APIResponse<any>>(`/waterfall/${calculationId}/validate`),

  approveCalculation: (calculationId: number) => 
    api.post<APIResponse>(`/waterfall/${calculationId}/approve`),

  // Distribution events
  getDistributionEvents: (calculationId: number) => 
    api.get<APIResponse<any[]>>(`/waterfall/${calculationId}/distributions`),

  updateDistributionEventStatus: (eventId: number, data: { status: string }) => 
    api.put<APIResponse>(`/waterfall/distribution/${eventId}/status`, data),

  // Allocation summary
  getAllocationSummary: (calculationId: number) => 
    api.get<APIResponse<any>>(`/waterfall/${calculationId}/allocation-summary`),

  // Specific calculations
  calculatePreferredReturn: (data: {
    fundId: number;
    asOfDate: string;
    preferredReturnRate?: number;
  }) => api.post<APIResponse<any>>('/waterfall/preferred-return/calculate', data),

  calculateCarriedInterest: (data: {
    fundId: number;
    totalProceeds: number;
    asOfDate: string;
  }) => api.post<APIResponse<any>>('/waterfall/carried-interest/calculate', data),
};

// Report API
export const reportAPI = {
  getDashboard: () => api.get<APIResponse<any>>('/reports/dashboard'),

  getFundPerformance: (fundId: number, params?: { startDate?: string; endDate?: string }) =>
    api.get<APIResponse<any>>(`/reports/fund/${fundId}/performance`, { params }),

  exportReport: (reportType: string, params: { format: 'csv' | 'xlsx' | 'pdf' | 'json'; fundId?: number; investorId?: number; startDate?: string; endDate?: string }) =>
    api.get<Blob>(`/reports/export/${reportType}`, { params, responseType: 'blob' }),

  dispatchFundK1: (fundId: number, taxYear?: number) =>
    api.post<APIResponse<any>>(`/reports/funds/${fundId}/k1/dispatch`, { taxYear }),

  getDispatchHistory: (params?: { entityType?: string; entityId?: number; limit?: number }) =>
    api.get<APIResponse<any[]>>('/reports/dispatch-history', { params }),
};

// Investor Transfer API
export interface InvestorTransferPayload {
  fundId: number;
  commitmentId: number;
  transferorId: number;
  transfereeId: number;
  transferType: 'full' | 'partial';
  transferAmount?: string;
  transferPercentage?: string;
  transferDate: string;
  effectiveDate: string;
  transferReason: string;
  pricePerUnit?: string;
  totalConsideration?: string;
  notes?: string;
}

export const investorTransferAPI = {
  // Get all transfers with filtering
  getAll: (params?: {
    page?: number;
    limit?: number;
    fundId?: number;
    status?: string;
    transferType?: string;
    dateFrom?: string;
    dateTo?: string;
  }) => api.get<APIResponse<any[]>>('/investor-transfers', { params }),

  // Get transfer by ID
  getById: (id: number) => api.get<APIResponse<any>>(`/investor-transfers/${id}`),

  getByFund: (fundId: number, params?: {
    status?: string;
    transferType?: 'full' | 'partial';
    page?: number;
    limit?: number;
  }) => api.get<APIResponse<any>>(`/investor-transfers/fund/${fundId}`, { params }),

  // Create new transfer (POST /investor-transfers)
  create: (data: InvestorTransferPayload | Record<string, any>) =>
    api.post<APIResponse<any>>('/investor-transfers', data),

  // Update transfer
  update: (id: number, data: any) => 
    api.patch<APIResponse<any>>(`/investor-transfers/${id}`, data),

  // Delete transfer
  delete: (id: number) => api.delete<APIResponse>(`/investor-transfers/${id}`),

  // Approval workflow
  submit: (id: number) => api.post<APIResponse>(`/investor-transfers/${id}/submit`),
  approve: (id: number, data?: { comments?: string }) => 
    api.post<APIResponse>(`/investor-transfers/${id}/approve`, data),
  reject: (id: number, data: { reason: string }) => 
    api.post<APIResponse>(`/investor-transfers/${id}/reject`, data),
  execute: (id: number) => api.post<APIResponse>(`/investor-transfers/${id}/execute`),
  complete: (id: number) => api.post<APIResponse<any>>(`/investor-transfers/${id}/complete`),

  // Validation and checks
  validateTransfer: (data: {
    fromInvestorId: number;
    toInvestorId: number;
    fundId: number;
    interestAmount: number;
  }) => api.post<APIResponse<any>>('/investor-transfers/validate', data),

  // Document management
  uploadDocument: (transferId: number, file: FormData) =>
    api.post<APIResponse<any>>(`/investor-transfers/${transferId}/documents`, file, {
      headers: { 'Content-Type': 'multipart/form-data' }
    }),

  deleteDocument: (transferId: number, documentId: number) =>
    api.delete<APIResponse>(`/investor-transfers/${transferId}/documents/${documentId}`),

  // Legal compliance
  getComplianceChecks: (transferId: number) =>
    api.get<APIResponse<any>>(`/investor-transfers/${transferId}/compliance`),

  runComplianceCheck: (transferId: number, checkType: string) =>
    api.post<APIResponse<any>>(`/investor-transfers/${transferId}/compliance/${checkType}`),

  // Transfer templates
  getTransferTemplate: (fundId: number, transferType: string) =>
    api.get<APIResponse<any>>(`/investor-transfers/template/${fundId}/${transferType}`),

  // Reporting
  getTransferSummary: (params?: {
    fundId?: number;
    dateFrom?: string;
    dateTo?: string;
  }) => api.get<APIResponse<any>>('/investor-transfers/summary', { params }),

  // Notifications
  sendNotification: (transferId: number, data: {
    recipients: string[];
    template: string;
    customMessage?: string;
  }) => api.post<APIResponse>(`/investor-transfers/${transferId}/notify`, data),
};

// Credit Facility API
export const creditFacilityAPI = {
  // Credit Facility Management
  getAll: (params?: { page?: number; limit?: number; search?: string; status?: string }) =>
    api.get<APIResponse<any[]>>('/credit-facilities', { params }),

  getById: (id: string | number) => api.get<APIResponse<any>>(`/credit-facilities/${id}`),

  create: (data: any) => api.post<APIResponse<any>>('/credit-facilities', data),

  update: (id: string | number, data: any) => api.put<APIResponse<any>>(`/credit-facilities/${id}`, data),

  delete: (id: string | number) => api.delete<APIResponse>(`/credit-facilities/${id}`),

  // Drawdown Operations
  createDrawdown: (facilityId: string | number, data: {
    amount: number;
    requestedDate: string;
    purpose: string;
    maturityDate?: string;
    interestRate?: number;
  }) => api.post<APIResponse<any>>(`/credit-facilities/${facilityId}/drawdowns`, data),

  getDrawdowns: (facilityId: string | number, params?: { page?: number; limit?: number }) =>
    api.get<APIResponse<any[]>>(`/credit-facilities/${facilityId}/drawdowns`, { params }),

  approveDrawdown: (drawdownId: string | number) => 
    api.post<APIResponse>(`/credit-facilities/drawdowns/${drawdownId}/approve`),

  executeDrawdown: (drawdownId: string | number) => 
    api.post<APIResponse>(`/credit-facilities/drawdowns/${drawdownId}/execute`),

  // Paydown Operations
  createPaydown: (facilityId: string | number, data: {
    amount: number;
    paydownDate: string;
    paydownType: 'principal' | 'interest' | 'both';
    accountingDate?: string;
  }) => api.post<APIResponse<any>>(`/credit-facilities/${facilityId}/paydowns`, data),

  getPaydowns: (facilityId: string | number, params?: { page?: number; limit?: number }) =>
    api.get<APIResponse<any[]>>(`/credit-facilities/${facilityId}/paydowns`, { params }),

  // Outstanding Balance and Reporting
  getOutstandingBalance: (facilityId: string | number, asOfDate?: string) =>
    api.get<APIResponse<any>>(`/credit-facilities/${facilityId}/balance`, { 
      params: { asOfDate } 
    }),

  getUtilizationReport: (facilityId: string | number, params?: {
    startDate?: string;
    endDate?: string;
  }) => api.get<APIResponse<any>>(`/credit-facilities/${facilityId}/utilization`, { params }),

  // Interest Calculations
  calculateInterest: (facilityId: string | number, data: {
    startDate: string;
    endDate: string;
    principalAmount?: number;
  }) => api.post<APIResponse<any>>(`/credit-facilities/${facilityId}/interest/calculate`, data),

  // Covenant Monitoring
  getCovenants: (facilityId: string | number) =>
    api.get<APIResponse<any[]>>(`/credit-facilities/${facilityId}/covenants`),

  checkCovenantCompliance: (facilityId: string | number, asOfDate: string) =>
    api.post<APIResponse<any>>(`/credit-facilities/${facilityId}/covenants/check`, { asOfDate }),
};

// Document Management API
export const DOCUMENT_CATEGORIES = ['kyc', 'aml', 'legal', 'closing', 'transfer', 'compliance', 'financial', 'other'] as const;
export const DOCUMENT_ENTITY_TYPES = ['fund', 'investor', 'commitment', 'closing', 'transfer', 'transaction'] as const;
export const DOCUMENT_STATUSES = ['pending', 'processing', 'approved', 'rejected', 'archived'] as const;
export const DOCUMENT_ACCESS_LEVELS = ['public', 'internal', 'confidential', 'restricted'] as const;

export interface DocumentListParams {
  category?: string;
  entityType?: string;
  entityId?: number;
  status?: string;
  textSearch?: string;
  page?: number;
  limit?: number;
}

export const documentAPI = {
  // GET /documents — same filters as /documents/search
  list: (params?: DocumentListParams) => api.get<APIResponse<any>>('/documents', { params }),

  search: (params?: DocumentListParams) => api.get<APIResponse<any>>('/documents/search', { params }),

  getById: (id: string) => api.get<APIResponse<any>>(`/documents/${id}`),

  // Multipart: `document` file + category, entityType, entityId, accessLevel, requiresApproval
  upload: (formData: FormData) =>
    api.post<APIResponse<any>>('/documents/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 60000,
    }),

  download: (id: string) => api.get<Blob>(`/documents/${id}/download`, { responseType: 'blob' }),

  approve: (id: string, data: { decision: 'approve' | 'reject'; comments?: string }) =>
    api.post<APIResponse<any>>(`/documents/${id}/approve`, data),

  delete: (id: string, reason?: string) =>
    api.delete<APIResponse>(`/documents/${id}`, reason ? { data: { reason } } : undefined),

  getPendingApprovals: (params?: { category?: string; entityType?: string }) =>
    api.get<APIResponse<any[]>>('/documents/approvals/pending', { params }),

  getVersions: (id: string) => api.get<APIResponse<any[]>>(`/documents/${id}/versions`),
};

// Global Entity API
export const globalEntityAPI = {
  // Entity Management
  getAll: (params?: {
    page?: number;
    limit?: number;
    search?: string;
    entityType?: string;
    jurisdiction?: string;
    status?: string;
  }) => api.get<APIResponse<any[]>>('/global-entities', { params }),

  getById: (id: number) => api.get<APIResponse<any>>(`/global-entities/${id}`),

  create: (data: {
    name: string;
    entityType: string;
    jurisdiction: string;
    taxId?: string;
    registrationNumber?: string;
    address: any;
    incorporationDate?: string;
    status?: string;
  }) => api.post<APIResponse<any>>('/global-entities', data),

  update: (id: number, data: any) => 
    api.patch<APIResponse<any>>(`/global-entities/${id}`, data),

  delete: (id: number) => api.delete<APIResponse>(`/global-entities/${id}`),

  // Entity Relationships
  getRelationships: (entityId: number) =>
    api.get<APIResponse<any[]>>(`/global-entities/${entityId}/relationships`),

  createRelationship: (entityId: number, data: {
    relatedEntityId: number;
    relationshipType: string;
    startDate: string;
    endDate?: string;
    description?: string;
  }) => api.post<APIResponse<any>>(`/global-entities/${entityId}/relationships`, data),

  updateRelationship: (entityId: number, relationshipId: number, data: any) =>
    api.patch<APIResponse<any>>(`/global-entities/${entityId}/relationships/${relationshipId}`, data),

  deleteRelationship: (entityId: number, relationshipId: number) =>
    api.delete<APIResponse>(`/global-entities/${entityId}/relationships/${relationshipId}`),

  // Ownership Structure
  getOwnershipStructure: (entityId: number, asOfDate?: string) =>
    api.get<APIResponse<any>>(`/global-entities/${entityId}/ownership`, {
      params: { asOfDate }
    }),

  updateOwnership: (entityId: number, data: {
    owners: Array<{
      ownerId: number;
      ownershipPercentage: number;
      ownershipType: string;
      effectiveDate: string;
    }>;
  }) => api.post<APIResponse<any>>(`/global-entities/${entityId}/ownership`, data),

  // Compliance and Reporting
  getComplianceStatus: (entityId: number) =>
    api.get<APIResponse<any>>(`/global-entities/${entityId}/compliance`),

  generateReport: (entityId: number, reportType: string, params?: any) =>
    api.post<APIResponse<any>>(`/global-entities/${entityId}/reports/${reportType}`, params),

  // Entity Directory Features
  searchDirectory: (query: string, filters?: {
    entityType?: string;
    jurisdiction?: string;
    status?: string;
  }) => api.get<APIResponse<any[]>>('/global-entities/directory/search', {
    params: { query, ...filters }
  }),

  getEntityHierarchy: (rootEntityId: number) =>
    api.get<APIResponse<any>>(`/global-entities/${rootEntityId}/hierarchy`),
};

// Data Analysis API  
export const dataAnalysisAPI = {
  // Pivot Table Operations
  createPivotTable: (data: {
    name: string;
    dataSource: string;
    configuration: {
      rows: string[];
      columns: string[];
      values: string[];
      filters?: any[];
      aggregations?: any[];
    };
    schedule?: {
      frequency: string;
      time?: string;
      recipients?: string[];
    };
  }) => api.post<APIResponse<any>>('/data-analysis/pivot-tables', data),

  getPivotTables: (params?: { page?: number; limit?: number; search?: string }) =>
    api.get<APIResponse<any[]>>('/data-analysis/pivot-tables', { params }),

  getPivotTableById: (id: number) => 
    api.get<APIResponse<any>>(`/data-analysis/pivot-tables/${id}`),

  updatePivotTable: (id: number, data: any) =>
    api.patch<APIResponse<any>>(`/data-analysis/pivot-tables/${id}`, data),

  deletePivotTable: (id: number) => 
    api.delete<APIResponse>(`/data-analysis/pivot-tables/${id}`),

  executePivotTable: (id: number, params?: {
    filters?: any[];
    dateRange?: { start: string; end: string };
  }) => api.post<APIResponse<any>>(`/data-analysis/pivot-tables/${id}/execute`, params),

  // Data Sources
  getDataSources: () => api.get<APIResponse<any[]>>('/data-analysis/data-sources'),

  getDataSourceSchema: (sourceId: string) =>
    api.get<APIResponse<any>>(`/data-analysis/data-sources/${sourceId}/schema`),

  previewData: (sourceId: string, params?: {
    limit?: number;
    filters?: any[];
  }) => api.get<APIResponse<any>>(`/data-analysis/data-sources/${sourceId}/preview`, { params }),

  // Custom Queries
  executeCustomQuery: (data: {
    query: string;
    dataSource: string;
    parameters?: any[];
  }) => api.post<APIResponse<any>>('/data-analysis/custom-query', data),

  validateQuery: (data: { query: string; dataSource: string }) =>
    api.post<APIResponse<any>>('/data-analysis/custom-query/validate', data),

  // Export and Sharing
  exportPivotTable: (id: number, format: 'excel' | 'csv' | 'pdf') =>
    api.get(`/data-analysis/pivot-tables/${id}/export/${format}`, { responseType: 'blob' }),

  sharePivotTable: (id: number, data: {
    recipients: string[];
    includeData: boolean;
    expirationDate?: string;
  }) => api.post<APIResponse<any>>(`/data-analysis/pivot-tables/${id}/share`, data),

  // Analytics and Insights
  getInsights: (data: {
    dataSource: string;
    dimensions: string[];
    metrics: string[];
    dateRange?: { start: string; end: string };
  }) => api.post<APIResponse<any>>('/data-analysis/insights', data),

  getTrendAnalysis: (data: {
    dataSource: string;
    metric: string;
    dimension: string;
    period: string;
  }) => api.post<APIResponse<any>>('/data-analysis/trends', data),
};

// General Ledger API
export const generalLedgerAPI = {
  // Chart of Accounts
  getChartOfAccounts: (params?: { 
    accountType?: string; 
    status?: string;
    level?: number;
  }) => api.get<APIResponse<any[]>>('/general-ledger/accounts', { params }),

  getAccountById: (id: number) => 
    api.get<APIResponse<any>>(`/general-ledger/accounts/${id}`),

  createAccount: (data: {
    accountCode: string;
    accountName: string;
    accountType: string;
    parentAccountId?: number;
    description?: string;
    isActive: boolean;
  }) => api.post<APIResponse<any>>('/general-ledger/accounts', data),

  updateAccount: (id: number, data: any) =>
    api.patch<APIResponse<any>>(`/general-ledger/accounts/${id}`, data),

  deactivateAccount: (id: number) =>
    api.patch<APIResponse>(`/general-ledger/accounts/${id}/deactivate`),

  // Journal Entries
  getJournalEntries: (params?: {
    page?: number;
    limit?: number;
    dateFrom?: string;
    dateTo?: string;
    accountId?: number;
    status?: string;
    reference?: string;
    fundId?: number;
    sourceType?: string;
    startDate?: string;
    endDate?: string;
    search?: string;
  }) => api.get<APIResponse<any[]>>('/general-ledger/journal-entries', { params }),

  getJournalEntryById: (id: number) =>
    api.get<APIResponse<any>>(`/general-ledger/journal-entries/${id}`),

  createJournalEntry: (data: {
    entryDate: string;
    reference: string;
    description: string;
    totalAmount: number;
    lines: Array<{
      accountId: number;
      debitAmount?: number;
      creditAmount?: number;
      description?: string;
      reference?: string;
    }>;
    attachments?: number[];
  }) => api.post<APIResponse<any>>('/general-ledger/journal-entries', data),

  updateJournalEntry: (id: number, data: any) =>
    api.patch<APIResponse<any>>(`/general-ledger/journal-entries/${id}`, data),

  deleteJournalEntry: (id: number) =>
    api.delete<APIResponse>(`/general-ledger/journal-entries/${id}`),

  postJournalEntry: (id: number) =>
    api.post<APIResponse>(`/general-ledger/journal-entries/${id}/post`),

  reverseJournalEntry: (id: number, data: { reason: string; reversalDate: string }) =>
    api.post<APIResponse<any>>(`/general-ledger/journal-entries/${id}/reverse`, data),

  // Trial Balance
  getTrialBalance: (params: {
    asOfDate: string;
    fundId?: number;
    accountLevel?: number;
    includeZeroBalances?: boolean;
    accountTypes?: string[];
  }) => api.get<APIResponse<any>>('/general-ledger/trial-balance', { params }),

  getDetailedTrialBalance: (params: {
    asOfDate: string;
    accountId?: number;
    includeTransactions?: boolean;
  }) => api.get<APIResponse<any>>('/general-ledger/trial-balance/detailed', { params }),

  // General Ledger Reports
  getGeneralLedger: (params: {
    accountId?: number;
    dateFrom: string;
    dateTo: string;
    includeOpeningBalance?: boolean;
  }) => api.get<APIResponse<any>>('/general-ledger/general-ledger', { params }),

  getAccountBalance: (accountId: number, asOfDate: string) =>
    api.get<APIResponse<any>>(`/general-ledger/accounts/${accountId}/balance`, {
      params: { asOfDate }
    }),

  getAccountActivity: (accountId: number, params: {
    dateFrom: string;
    dateTo: string;
    page?: number;
    limit?: number;
  }) => api.get<APIResponse<any[]>>(`/general-ledger/accounts/${accountId}/activity`, { params }),

  // Financial Statements
  getBalanceSheet: (params: {
    asOfDate: string;
    consolidate?: boolean;
    entityIds?: number[];
  }) => api.get<APIResponse<any>>('/general-ledger/balance-sheet', { params }),

  getIncomeStatement: (params: {
    startDate: string;
    endDate: string;
    consolidate?: boolean;
    entityIds?: number[];
  }) => api.get<APIResponse<any>>('/general-ledger/income-statement', { params }),

  getCashFlowStatement: (params: {
    startDate: string;
    endDate: string;
    method?: 'direct' | 'indirect';
    consolidate?: boolean;
  }) => api.get<APIResponse<any>>('/general-ledger/cash-flow', { params }),

  // Period Management
  getAccountingPeriods: () => 
    api.get<APIResponse<any[]>>('/general-ledger/periods'),

  createAccountingPeriod: (data: {
    name: string;
    startDate: string;
    endDate: string;
    fiscalYear: number;
    status: string;
  }) => api.post<APIResponse<any>>('/general-ledger/periods', data),

  closePeriod: (periodId: number) =>
    api.post<APIResponse>(`/general-ledger/periods/${periodId}/close`),

  reopenPeriod: (periodId: number, data: { reason: string }) =>
    api.post<APIResponse>(`/general-ledger/periods/${periodId}/reopen`, data),
};

// Portfolio Investments & Valuations API
export type InvestmentType = 'equity' | 'debt' | 'hybrid' | 'other';

export interface InvestmentPayload {
  fundId: number;
  name: string;
  code: string;
  investmentType: InvestmentType;
  sector?: string;
  geography?: string;
  investmentDate: string;
  initialCost: string;
  description?: string;
}

export interface ValuationPayload {
  valuationDate: string;
  fairValue: string;
  realizedProceeds?: string;
  valuationMethod?: string;
  notes?: string;
}

export const investmentAPI = {
  getAll: (params?: { fundId?: number; status?: string; page?: number; limit?: number }) =>
    api.get<APIResponse<any>>('/investments', { params }),

  getByFund: (fundId: number) => api.get<APIResponse<any>>('/investments', { params: { fundId } }),

  getById: (id: number) => api.get<APIResponse<any>>(`/investments/${id}`),

  create: (data: InvestmentPayload) => api.post<APIResponse<any>>('/investments', data),

  update: (id: number, data: Partial<InvestmentPayload> & Record<string, any>) =>
    api.put<APIResponse<any>>(`/investments/${id}`, data),

  delete: (id: number) => api.delete<APIResponse>(`/investments/${id}`),

  recordValuation: (id: number, data: ValuationPayload) =>
    api.post<APIResponse<any>>(`/investments/${id}/valuations`, data),

  getValuations: (id: number) => api.get<APIResponse<any>>(`/investments/${id}/valuations`),
};

// Real Estate API (properties/SPVs, property debt, promote waterfall, RE fees)
export type PropertyDebtLoanType = 'senior_mortgage' | 'construction' | 'mezzanine' | 'bridge' | 'preferred_equity';
export type RealEstateFeeType = 'acquisition' | 'asset_management' | 'development' | 'disposition';

export interface PropertyDrawPayload {
  drawAmount: string;
  drawDate?: string;
  description?: string;
  capexCategory?: string;
}

export const RE_DISTRIBUTION_CATEGORIES = [
  'operating_income',
  'refinancing_proceeds',
  'return_of_capital',
  'disposition_gain',
] as const;
export type RealEstateDistributionCategory = typeof RE_DISTRIBUTION_CATEGORIES[number];

export interface RealEstateDistributionPayload {
  eventNumber: string;
  eventDate: string;
  description?: string;
  distributionCategory: RealEstateDistributionCategory;
  totalDistributionAmount: string;
  propertyId?: number;
  notes?: string;
}

/** Distribution event the API created; extra keys (allocations, GL entries) pass through. */
export interface RealEstateDistributionResult {
  id?: number;
  eventNumber?: string;
  eventDate?: string;
  distributionCategory?: RealEstateDistributionCategory;
  totalDistributionAmount?: DecimalValue;
  status?: string;
  [key: string]: unknown;
}

export const realEstateAPI = {
  getProperties: (fundId?: number) =>
    api.get<APIResponse<any[]>>('/real-estate/properties', { params: { fundId } }),

  getProperty: (id: number) => api.get<APIResponse<any>>(`/real-estate/properties/${id}`),

  createProperty: (data: any) => api.post<APIResponse<any>>('/real-estate/properties', data),

  updateProperty: (id: number, data: any) => api.patch<APIResponse<any>>(`/real-estate/properties/${id}`, data),

  deleteProperty: (id: number) => api.delete<APIResponse>(`/real-estate/properties/${id}`),

  getPropertyDebt: (propertyId: number) =>
    api.get<APIResponse<any[]>>(`/real-estate/properties/${propertyId}/debt`),

  createPropertyDebt: (propertyId: number, data: any) =>
    api.post<APIResponse<any>>(`/real-estate/properties/${propertyId}/debt`, data),

  drawDebt: (debtId: number, data: PropertyDrawPayload) =>
    api.post<APIResponse<any>>(`/real-estate/debt/${debtId}/draw`, data),

  getFundSummary: (fundId: number) => api.get<APIResponse<any>>(`/real-estate/funds/${fundId}/summary`),

  calculateFee: (data: any) => api.post<APIResponse<any>>('/real-estate/fees/calculate', data),

  calculatePromoteWaterfall: (data: any) =>
    api.post<APIResponse<any>>('/real-estate/promote-waterfall/calculate', data),

  createDistribution: (fundId: number, data: RealEstateDistributionPayload) =>
    api.post<APIResponse<RealEstateDistributionResult>>(`/real-estate/funds/${fundId}/distributions`, data),
};

// Hedge Fund API (share classes, NAV, subscriptions/redemptions, HWM & crystallization, analytics)
export type HedgeOrderType = 'subscription' | 'redemption' | 'side_pocket_transfer';

export interface RedemptionBatchRequest {
  investorEntityId: number;
  requestedAmount: string;
  waiveLockUp?: boolean;
  waiveNotice?: boolean;
}

export interface RedemptionBatchPayload {
  shareClassId: number;
  settlementDate: string;
  requestDate?: string;
  requests: RedemptionBatchRequest[];
}

export interface RedemptionBatchOrderResult {
  id?: number;
  investorEntityId: number;
  requestedAmount?: DecimalValue;
  approvedAmount?: DecimalValue;
  gatedAmount?: DecimalValue;
  shares?: DecimalValue;
  status?: string;
  reason?: string | null;
  [key: string]: unknown;
}

export interface RedemptionBatchResult {
  fundGateApplied?: boolean;
  fundGatePct?: DecimalValue;
  totalRequested?: DecimalValue;
  totalApproved?: DecimalValue;
  totalGated?: DecimalValue;
  orders?: RedemptionBatchOrderResult[];
  results?: RedemptionBatchOrderResult[];
  [key: string]: unknown;
}

export interface SeriesRollUpPayload {
  shareClassId: number;
  asOfDate?: string;
  navPerShare?: string;
}

export interface SeriesRollUpResult {
  rolledUp?: Array<Record<string, unknown>> | number;
  skipped?: Array<Record<string, unknown>> | number;
  [key: string]: unknown;
}

export interface CrystallizePayload {
  shareClassId: number;
  crystallizationDate: string;
  navPerShare?: string;
}

export const hedgeFundAPI = {
  getShareClasses: (fundId: number) =>
    api.get<APIResponse<any[]>>(`/hedge-funds/funds/${fundId}/share-classes`),

  createShareClass: (fundId: number, data: any) =>
    api.post<APIResponse<any>>(`/hedge-funds/funds/${fundId}/share-classes`, data),

  updateShareClass: (id: number, data: any) => api.patch<APIResponse<any>>(`/hedge-funds/share-classes/${id}`, data),

  getNavValuations: (fundId: number, shareClassId?: number) =>
    api.get<APIResponse<any[]>>(`/hedge-funds/funds/${fundId}/nav`, { params: { shareClassId } }),

  strikeNav: (fundId: number, data: any) => api.post<APIResponse<any>>(`/hedge-funds/funds/${fundId}/nav/strike`, data),

  getOrders: (fundId: number, params?: any) =>
    api.get<APIResponse<any[]>>(`/hedge-funds/funds/${fundId}/orders`, { params }),

  submitOrder: (fundId: number, data: any) => api.post<APIResponse<any>>(`/hedge-funds/funds/${fundId}/orders`, data),

  getHighWaterMarks: (fundId: number) =>
    api.get<APIResponse<any[]>>(`/hedge-funds/funds/${fundId}/high-water-marks`),

  crystallize: (fundId: number, data: CrystallizePayload) =>
    api.post<APIResponse<any>>(`/hedge-funds/funds/${fundId}/crystallize`, data),

  getAnalytics: (fundId: number, shareClassId?: number) =>
    api.get<APIResponse<any>>(`/hedge-funds/funds/${fundId}/analytics`, { params: { shareClassId } }),

  processRedemptionBatch: (fundId: number, data: RedemptionBatchPayload) =>
    api.post<APIResponse<RedemptionBatchResult>>(`/hedge-funds/funds/${fundId}/orders/process-batch`, data),

  rollUpSeries: (fundId: number, data: SeriesRollUpPayload) =>
    api.post<APIResponse<SeriesRollUpResult>>(`/hedge-funds/funds/${fundId}/series/roll-up`, data),
};

// LP Portal API (investor-scoped overview, notices, documents, hedge positions, ILPA & K-1)
export interface LpPortalScope {
  investorEntityId?: number;
}

export interface LpPortalInvestor {
  id: number;
  name: string;
  investorType?: string | null;
  email?: string | null;
  [key: string]: unknown;
}

export interface LpPortalFundRef {
  id: number;
  name: string;
  currency?: string | null;
  assetClass?: string | null;
  [key: string]: unknown;
}

export interface LpPortalSummary {
  totalCommitment: DecimalValue;
  totalCalled: DecimalValue;
  totalReturned: DecimalValue;
  unfunded: DecimalValue;
  hedgeNav: DecimalValue;
  activeFundsCount: number;
}

export interface LpPortalCommitment {
  id: number;
  fundId: number;
  investorEntityId?: number;
  fund?: LpPortalFundRef | null;
  commitmentAmount?: DecimalValue;
  capitalCalled?: DecimalValue;
  capitalReturned?: DecimalValue;
  unfundedCommitment?: DecimalValue;
  status?: string;
  [key: string]: unknown;
}

export type LpPortalRecord = Record<string, unknown>;

export interface LpPortalOverview {
  investor: LpPortalInvestor | null;
  summary: LpPortalSummary;
  commitments: LpPortalCommitment[];
  recentTransactions: LpPortalRecord[];
  availableInvestors?: LpPortalInvestor[];
}

export interface IlpaStatementParams extends LpPortalScope {
  startDate?: string;
  endDate?: string;
  format?: 'json' | 'csv';
}

export interface K1PackageParams extends LpPortalScope {
  taxYear?: number;
}

/** ILPA quarterly statement. Sections are key/value maps whose keys name their own meaning. */
export interface IlpaStatement {
  fund?: LpPortalFundRef | null;
  investor?: LpPortalInvestor | null;
  period?: { startDate?: string; endDate?: string } | null;
  capitalAccount?: Record<string, DecimalValue> | null;
  feesAndCarry?: Record<string, DecimalValue> | null;
  performance?: Record<string, DecimalValue> | null;
  [key: string]: unknown;
}

export interface K1Package {
  fund?: LpPortalFundRef | null;
  investor?: LpPortalInvestor | null;
  taxYear?: number;
  [key: string]: unknown;
}

export const lpPortalAPI = {
  getOverview: (investorEntityId?: number) =>
    api.get<APIResponse<LpPortalOverview>>('/lp-portal/overview', { params: { investorEntityId } }),

  getCapitalNotices: (investorEntityId?: number) =>
    api.get<APIResponse<LpPortalRecord[] | LpPortalRecord>>('/lp-portal/capital-notices', { params: { investorEntityId } }),

  getDocuments: (investorEntityId?: number) =>
    api.get<APIResponse<LpPortalRecord[] | LpPortalRecord>>('/lp-portal/documents', { params: { investorEntityId } }),

  getHedgePositions: (investorEntityId?: number) =>
    api.get<APIResponse<LpPortalRecord[] | LpPortalRecord>>('/lp-portal/hedge-positions', { params: { investorEntityId } }),

  getIlpaStatement: (fundId: number, params?: IlpaStatementParams) =>
    api.get<APIResponse<IlpaStatement> | Blob>(`/lp-portal/ilpa-statement/${fundId}`, {
      params,
      ...(params?.format === 'csv' ? { responseType: 'blob' as const } : {}),
    }),

  getK1Package: (fundId: number, params?: K1PackageParams) =>
    api.get<APIResponse<K1Package>>(`/lp-portal/k1/${fundId}`, { params }),

  downloadK1Pdf: (fundId: number, params?: K1PackageParams) =>
    api.get<Blob>(`/lp-portal/k1/${fundId}`, { params: { ...params, format: 'pdf' }, responseType: 'blob', timeout: 60000 }),
};

// Configuration API
export const configurationAPI = {
  // System configuration persisted in Postgres
  getSystem: () => api.get<APIResponse<any>>('/configuration/system'),

  updateSystem: (payload: Record<string, any>) => api.put<APIResponse<any>>('/configuration/system', payload),

  updateSystemKey: (key: string, payload: Record<string, any>) =>
    api.put<APIResponse<any>>(`/configuration/system/${encodeURIComponent(key)}`, payload),

  // Per-user preferences
  getPreferences: () => api.get<APIResponse<any>>('/configuration/preferences'),

  updatePreferences: (payload: Record<string, any>) =>
    api.put<APIResponse<any>>('/configuration/preferences', payload),

  getAuditLogs: (params?: {
    entityType?: string;
    action?: string;
    userId?: number;
    riskLevel?: string;
    startDate?: string;
    endDate?: string;
    page?: number;
    limit?: number;
  }) => api.get<APIResponse<any>>('/configuration/audit-logs', { params }),

  // Legacy system settings helpers (admin console)
  getSystemSettings: () => api.get<APIResponse<any>>('/configuration/system'),

  updateSystemSettings: (data: {
    organizationName?: string;
    timezone?: string;
    currency?: string;
    fiscalYearEnd?: string;
    dateFormat?: string;
    decimalPrecision?: number;
    features?: any;
  }) => api.patch<APIResponse<any>>('/configuration/system', data),

  // User Preferences
  getUserPreferences: () => api.get<APIResponse<any>>('/configuration/preferences'),

  updateUserPreferences: (data: {
    language?: string;
    timezone?: string;
    dateFormat?: string;
    numberFormat?: string;
    dashboardLayout?: any;
    notifications?: any;
  }) => api.patch<APIResponse<any>>('/configuration/preferences', data),

  // Application Configuration
  getFeatureFlags: () => api.get<APIResponse<any>>('/configuration/features'),

  updateFeatureFlag: (flagName: string, enabled: boolean) =>
    api.patch<APIResponse>(`/configuration/features/${flagName}`, { enabled }),

  // Email Templates
  getEmailTemplates: () => api.get<APIResponse<any[]>>('/configuration/email-templates'),

  getEmailTemplate: (templateId: string) =>
    api.get<APIResponse<any>>(`/configuration/email-templates/${templateId}`),

  updateEmailTemplate: (templateId: string, data: {
    subject?: string;
    body?: string;
    variables?: string[];
  }) => api.patch<APIResponse<any>>(`/configuration/email-templates/${templateId}`, data),

  // Notification Settings
  getNotificationSettings: () => 
    api.get<APIResponse<any>>('/configuration/notifications'),

  updateNotificationSettings: (data: {
    emailNotifications?: boolean;
    smsNotifications?: boolean;
    inAppNotifications?: boolean;
    channels?: any;
  }) => api.patch<APIResponse<any>>('/configuration/notifications', data),

  // Integration Settings
  getIntegrations: () => api.get<APIResponse<any[]>>('/configuration/integrations'),

  getIntegration: (integrationId: string) =>
    api.get<APIResponse<any>>(`/configuration/integrations/${integrationId}`),

  updateIntegration: (integrationId: string, data: any) =>
    api.patch<APIResponse<any>>(`/configuration/integrations/${integrationId}`, data),

  testIntegration: (integrationId: string) =>
    api.post<APIResponse<any>>(`/configuration/integrations/${integrationId}/test`),

  // Audit Configuration
  getAuditSettings: () => api.get<APIResponse<any>>('/configuration/audit'),

  updateAuditSettings: (data: {
    retentionPeriod?: number;
    logLevel?: string;
    enableUserTracking?: boolean;
    enableDataChanges?: boolean;
  }) => api.patch<APIResponse<any>>('/configuration/audit', data),

  // Backup and Maintenance
  getBackupSettings: () => api.get<APIResponse<any>>('/configuration/backup'),

  updateBackupSettings: (data: {
    schedule?: string;
    retention?: number;
    enabled?: boolean;
    destination?: string;
  }) => api.patch<APIResponse<any>>('/configuration/backup', data),

  createBackup: () => api.post<APIResponse<any>>('/configuration/backup/create'),

  getBackupHistory: () => api.get<APIResponse<any[]>>('/configuration/backup/history'),

  // Performance and Monitoring
  getPerformanceSettings: () => 
    api.get<APIResponse<any>>('/configuration/performance'),

  updatePerformanceSettings: (data: {
    cacheTimeout?: number;
    maxQueryTime?: number;
    enableMetrics?: boolean;
    alertingEnabled?: boolean;
  }) => api.patch<APIResponse<any>>('/configuration/performance', data),

  getSystemHealth: () => api.get<APIResponse<any>>('/configuration/health'),

  getSystemMetrics: (timeRange?: string) =>
    api.get<APIResponse<any>>('/configuration/metrics', { params: { timeRange } }),
};

export const fxAPI = {
  listRates: (params?: { baseCurrency?: string; quoteCurrency?: string; rateType?: string }) =>
    api.get<APIResponse<any[]>>('/fx/rates', { params }),

  upsertRate: (data: {
    baseCurrency: string;
    quoteCurrency: string;
    rate: string | number;
    rateType?: 'spot' | 'closing' | 'average';
    effectiveDate: string;
    source?: string;
  }) => api.post<APIResponse<any>>('/fx/rates', data),

  convert: (data: {
    amount: string | number;
    fromCurrency: string;
    toCurrency: string;
    rateType?: 'spot' | 'closing' | 'average';
    asOfDate?: string;
  }) => api.post<APIResponse<any>>('/fx/convert', data),

  getTranslatedTrialBalance: (fundId: number, params?: { targetCurrency?: string; asOfDate?: string }) =>
    api.get<APIResponse<any>>(`/fx/funds/${fundId}/trial-balance`, { params }),
};

export const privateCreditAPI = {
  getLoans: (params?: { fundId?: number; status?: string }) =>
    api.get<APIResponse<any[]>>('/private-credit/loans', { params }),

  createLoan: (data: Record<string, any>) =>
    api.post<APIResponse<any>>('/private-credit/loans', data),

  updateLoan: (id: number, data: Record<string, any>) =>
    api.put<APIResponse<any>>(`/private-credit/loans/${id}`, data),

  accrueInterest: (id: number, data: { startDate?: string; endDate: string }) =>
    api.post<APIResponse<any>>(`/private-credit/loans/${id}/accrue`, data),

  repayLoan: (id: number, data: { principalAmount?: string | number; interestAmount?: string | number; paymentDate: string }) =>
    api.post<APIResponse<any>>(`/private-credit/loans/${id}/repay`, data),

  getSchedule: (id: number, ioMonths?: number) =>
    api.get<APIResponse<any>>(`/private-credit/loans/${id}/schedule`, { params: { ioMonths } }),

  getFundSummary: (fundId: number) =>
    api.get<APIResponse<any>>(`/private-credit/funds/${fundId}/summary`),
};

export const infrastructureAPI = {
  getAssets: (params?: { fundId?: number; sector?: string; status?: string }) =>
    api.get<APIResponse<any[]>>('/infrastructure/assets', { params }),

  createAsset: (data: Record<string, any>) =>
    api.post<APIResponse<any>>('/infrastructure/assets', data),

  updateAsset: (id: number, data: Record<string, any>) =>
    api.put<APIResponse<any>>(`/infrastructure/assets/${id}`, data),

  projectAsset: (id: number, options?: { horizonYears?: number; inflationRate?: number; discountRate?: number; terminalGrowthRate?: number }) =>
    api.post<APIResponse<any>>(`/infrastructure/assets/${id}/project`, options || {}),

  recordCashFlow: (id: number, data: { amount: string | number; distributionDate: string; periodLabel?: string }) =>
    api.post<APIResponse<any>>(`/infrastructure/assets/${id}/cashflow`, data),

  getFundSummary: (fundId: number) =>
    api.get<APIResponse<any>>(`/infrastructure/funds/${fundId}/summary`),
};

export default api;