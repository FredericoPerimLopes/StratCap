// API client for Reports, Capital Account Statements, CSV/PDF downloads, and Documents.
import api from './api';

export interface APIEnvelope<T = any> {
  success: boolean;
  data: T;
  message?: string;
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface InvestorCapitalAccountStatement {
  fund: {
    id: number;
    name: string;
    code: string;
    vintage: number;
    currency: string;
    fundFamily?: string;
  };
  investor: {
    id: number;
    name: string;
    legalName: string;
    type: string;
    email?: string;
    investorClass: string;
  };
  period: {
    startDate: string | null;
    endDate: string;
    fromInception: boolean;
  };
  ownership: {
    commitmentAmount: string;
    totalFundCommitments: string;
    ownershipPercentage: string;
    ownershipShare: string;
    valuationShare: string;
  };
  openingBalances: {
    asOfDate: string | null;
    paidInCapital: string;
    distributions: string;
    managementFees: string;
    capitalAccountBalance: string;
  };
  periodActivity: {
    contributionsTotal: string;
    contributionsBase: string;
    contributionsFee: string;
    managementFeesCharged: string;
    managementFeesPaid: string;
    distributionsGross: string;
    distributionsReturnOfCapital: string;
    distributionsCapitalGains: string;
    distributionsCarriedInterest: string;
    distributionsNet: string;
    netValuationChange: string;
    contributions: Array<{
      id: number;
      date: string;
      eventNumber: string;
      description: string;
      baseAmount: string;
      feeAmount: string;
      feeOutsideCommitment: string;
      totalAmount: string;
      status: string;
    }>;
    fees: Array<{
      id: number;
      date: string;
      feeType: string;
      periodStartDate: string;
      periodEndDate: string;
      chargeAmount: string;
      paidAmount: string;
      remainingAmount: string;
      status: string;
      description: string;
    }>;
    distributions: Array<{
      id: number;
      date: string;
      eventNumber: string;
      description: string;
      grossAmount: string;
      returnOfCapital: string;
      capitalGains: string;
      carriedInterest: string;
      managementFees: string;
      expenses: string;
      taxWithholding: string;
      netDistribution: string;
      status: string;
    }>;
  };
  endingPosition: {
    asOfDate: string;
    commitmentAmount: string;
    cumulativePaidIn: string;
    unfundedCommitment: string;
    cumulativeDistributions: string;
    cumulativeFees: string;
    unrealizedPortfolioShare: string;
    uninvestedCashShare: string;
    endingCapitalAccount: string;
    fundUnrealizedPortfolio: string;
    fundUninvestedCash: string;
    fundNav: string;
  };
  metrics: {
    dpi: number | null;
    rvpi: number | null;
    tvpi: number | null;
    irr: number | null;
    calledPercentage: number;
  };
  generatedAt: string;
}

export interface FundCapitalAccountsResult {
  fund: InvestorCapitalAccountStatement['fund'];
  period: InvestorCapitalAccountStatement['period'];
  totals: {
    investorCount: number;
    totalCommitments: string;
    openingPaidIn: string;
    periodContributions: string;
    periodFees: string;
    periodDistributions: string;
    cumulativePaidIn: string;
    cumulativeDistributions: string;
    unfundedCommitment: string;
    unrealizedPortfolio: string;
    uninvestedCash: string;
    endingNav: string;
    dpi: number | null;
    rvpi: number | null;
    tvpi: number | null;
  };
  statements: InvestorCapitalAccountStatement[];
  generatedAt: string;
}

export interface DocumentItem {
  id: string;
  fileName: string;
  originalName: string;
  name: string;
  category: 'kyc' | 'aml' | 'legal' | 'closing' | 'transfer' | 'compliance' | 'financial' | 'other';
  entityType: 'fund' | 'investor' | 'commitment' | 'closing' | 'transfer' | 'transaction';
  entityId: number;
  entityName: string | null;
  fileSize: number;
  size: number;
  mimeType: string;
  accessLevel: 'public' | 'internal' | 'confidential' | 'restricted';
  uploadedBy: number;
  uploaderName: string | null;
  status: 'pending' | 'processing' | 'approved' | 'rejected' | 'archived';
  version: number;
  requiresApproval: boolean;
  approvedBy: number | null;
  approverName: string | null;
  approvedAt: string | null;
  rejectionReason: string | null;
  tags: string[];
  notes: string | null;
  uploadDate: string;
  createdAt: string;
  updatedAt: string;
}

export const reportingAPI = {
  getFundPerformance: (fundId: number, params?: { startDate?: string; endDate?: string }) =>
    api.get<APIEnvelope<any>>(`/reports/fund/${fundId}/performance`, { params }),

  getFundCapitalAccounts: (fundId: number, params?: { startDate?: string; endDate?: string }) =>
    api.get<APIEnvelope<FundCapitalAccountsResult>>(`/reports/capital-account/${fundId}`, { params }),

  getInvestorCapitalAccount: (
    fundId: number,
    investorId: number,
    params?: { startDate?: string; endDate?: string },
  ) =>
    api.get<APIEnvelope<InvestorCapitalAccountStatement>>(
      `/reports/capital-account/${fundId}/${investorId}`,
      { params },
    ),

  downloadInvestorCapitalAccountPdf: (
    fundId: number,
    investorId: number,
    params?: { startDate?: string; endDate?: string },
  ) =>
    api.get<Blob>(`/reports/capital-account/${fundId}/${investorId}/pdf`, {
      params,
      responseType: 'blob',
    }),

  downloadInvestorCapitalAccountCsv: (
    fundId: number,
    investorId: number,
    params?: { startDate?: string; endDate?: string },
  ) =>
    api.get<Blob>(`/reports/capital-account/${fundId}/${investorId}/csv`, {
      params,
      responseType: 'blob',
    }),

  getCapitalActivities: (params?: {
    fundId?: number;
    startDate?: string;
    endDate?: string;
    eventType?: string;
  }) => api.get<APIEnvelope<any>>('/reports/capital-activities', { params }),

  getCommitments: (params?: {
    fundId?: number;
    investorId?: number;
    status?: string;
    asOfDate?: string;
  }) => api.get<APIEnvelope<any>>('/reports/commitments', { params }),

  getFundFees: (
    fundId: number,
    params?: { startDate?: string; endDate?: string; feeType?: string },
  ) => api.get<APIEnvelope<any>>(`/reports/fund/${fundId}/fees`, { params }),

  exportCsv: (
    reportType: 'fund-performance' | 'capital-activities' | 'commitments' | 'fees' | 'capital-accounts',
    params?: Record<string, any>,
  ) =>
    api.get<Blob>(`/reports/export/${reportType}`, {
      params,
      responseType: 'blob',
    }),
};

export const documentsAPI = {
  list: (params?: {
    category?: string;
    entityType?: string;
    entityId?: number;
    status?: string;
    q?: string;
    page?: number;
    limit?: number;
  }) => api.get<APIEnvelope<DocumentItem[]>>('/documents', { params }),

  getById: (documentId: string) =>
    api.get<APIEnvelope<DocumentItem>>(`/documents/${documentId}`),

  upload: (formData: FormData) =>
    api.post<APIEnvelope<DocumentItem>>('/documents/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }),

  download: (documentId: string) =>
    api.get<Blob>(`/documents/${documentId}/download`, { responseType: 'blob' }),

  approve: (documentId: string, data: { decision: 'approve' | 'reject'; comments?: string }) =>
    api.post<APIEnvelope<DocumentItem>>(`/documents/${documentId}/approve`, data),

  bulkApprove: (data: { documentIds: string[]; decision: 'approve' | 'reject'; comments?: string }) =>
    api.post<APIEnvelope<any>>('/documents/approvals/bulk', data),

  delete: (documentId: string) =>
    api.delete<APIEnvelope<any>>(`/documents/${documentId}`),

  getPendingApprovals: (params?: { category?: string; entityType?: string }) =>
    api.get<APIEnvelope<DocumentItem[]>>('/documents/approvals/pending', { params }),

  getStatistics: (params?: { entityType?: string; entityId?: number }) =>
    api.get<APIEnvelope<any>>('/documents/statistics', { params }),
};

/** Triggers a real browser file download for a Blob response. */
export const saveBlob = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};
