import api from './api';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired' | 'executed' | 'failed';

export interface ApprovalUser {
  id: number;
  name: string;
  email: string;
}

export interface ApprovalDecision {
  userId: number;
  role: string;
  decision: 'approved' | 'rejected' | 'cancelled';
  comment?: string | null;
  at: string;
  user?: ApprovalUser | null;
}

export interface ApprovalRequestView {
  id: number;
  actionType: string;
  policyKey: string;
  entityType: string;
  entityId: string;
  fundId: number | null;
  amount: string | null;
  summary: string;
  status: ApprovalStatus;
  maker: ApprovalUser;
  requiredApprovals: number;
  approvalsReceived: number;
  approverRoles: string[];
  decisions: ApprovalDecision[];
  expiresAt: string;
  decidedAt: string | null;
  executedAt: string | null;
  createdAt: string;
  executionError: string | null;
  canDecide: boolean;
  canCancel: boolean;
  payload?: Record<string, unknown>;
  payloadHash?: string;
  executionResult?: unknown;
}

export interface ApprovalPolicyView {
  id: number | null;
  actionType: string;
  description: string | null;
  enabled: boolean;
  mandatory: boolean;
  thresholdAmount: string | null;
  approverRoles: string[];
  requiredApprovals: number;
  expiryHours: number;
  coversActions: string[];
}

export interface PolicyUpdate {
  enabled?: boolean;
  thresholdAmount?: string | null;
  approverRoles?: string[];
  requiredApprovals?: number;
  expiryHours?: number;
}

export interface AuditLogRow {
  id: number;
  chainSeq: string | null;
  timestamp: string;
  userId: number;
  user?: { id: number; email: string; firstName: string; lastName: string } | null;
  action: string;
  entityType: string;
  entityId: number;
  fundId: number | null;
  description: string | null;
  riskLevel: string;
  ipAddress: string | null;
  newValues: unknown;
  metadata: Record<string, unknown> | null;
  prevHash: string | null;
  hash: string | null;
}

export interface AuditFilters {
  startDate?: string;
  endDate?: string;
  userId?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  fundId?: string;
}

export interface ChainVerification {
  ok: boolean;
  checkedRows: number;
  legacyUnchainedRows: number;
  unchainedRowsAfterChainStart: number;
  head: { chainSeq: number; auditLogId: number; hash: string; timestamp: string } | null;
  firstBrokenLink: { reason: string; chainSeq: number; auditLogId: number | null; detail: string } | null;
  verifiedAt: string;
}

export interface Paginated<T> {
  data: T[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

const clean = (params: object) =>
  Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));

export const governanceAPI = {
  inbox: async (): Promise<ApprovalRequestView[]> => (await api.get('/governance/approvals/inbox')).data.data,
  mine: async (params: { status?: string; page?: number; limit?: number } = {}): Promise<Paginated<ApprovalRequestView>> => {
    const { data } = await api.get('/governance/approvals/mine', { params: clean(params) });
    return { data: data.data, pagination: data.pagination };
  },
  detail: async (id: number): Promise<ApprovalRequestView> => (await api.get(`/governance/approvals/${id}`)).data.data,
  approve: async (id: number, comment?: string) => (await api.post(`/governance/approvals/${id}/approve`, { comment })).data,
  reject: async (id: number, comment?: string) => (await api.post(`/governance/approvals/${id}/reject`, { comment })).data,
  cancel: async (id: number, comment?: string) => (await api.post(`/governance/approvals/${id}/cancel`, { comment })).data,
  policies: async (): Promise<ApprovalPolicyView[]> => (await api.get('/governance/policies')).data.data,
  updatePolicy: async (actionType: string, update: PolicyUpdate) =>
    (await api.put(`/governance/policies/${actionType}`, update)).data.data,
};

export const auditAPI = {
  logs: async (filters: AuditFilters, page = 1, limit = 50): Promise<Paginated<AuditLogRow>> => {
    const { data } = await api.get('/audit/logs', { params: clean({ ...filters, page, limit }) });
    return { data: data.data, pagination: data.pagination };
  },
  verify: async (): Promise<ChainVerification> => (await api.get('/audit/verify')).data.data,
  /** Downloads the streamed export through the authenticated axios instance and saves it. */
  exportFile: async (filters: AuditFilters, format: 'csv' | 'jsonl'): Promise<void> => {
    const response = await api.get('/audit/export', { params: clean({ ...filters, format }), responseType: 'blob' });
    const disposition = String(response.headers['content-disposition'] ?? '');
    const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `audit-log.${format}`;
    const url = URL.createObjectURL(response.data as Blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  },
};

/**
 * For screens that call a gated endpoint: when the server parked the action for a second
 * approver (HTTP 202 with `data.approvalRequired`), returns the message to show instead of
 * "success"; otherwise null.
 */
export const approvalPendingMessage = (response: { status?: number; data?: any } | undefined | null): string | null => {
  if (!response || response.status !== 202 || !response.data?.data?.approvalRequired) return null;
  return `Submitted for approval (request #${response.data.data.approvalRequestId}). A second authorised user must approve it under Governance before it takes effect.`;
};
