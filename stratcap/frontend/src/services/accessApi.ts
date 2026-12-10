// Calls for user administration, the audit trail, system settings, preferences and two-step sign-in.
import api from './api';

export type Role = 'admin' | 'manager' | 'analyst' | 'viewer';
export const ROLES: Role[] = ['admin', 'manager', 'analyst', 'viewer'];
const RANK: Record<string, number> = { viewer: 0, analyst: 1, manager: 2, admin: 3 };
export const hasRole = (role: string | undefined, minimum: Role): boolean => (RANK[role ?? ''] ?? -1) >= RANK[minimum];

export interface AdminUser {
  id: number;
  email: string;
  firstName: string;
  lastName: string;
  role: Role;
  status: 'active' | 'pending' | 'disabled';
  mfaEnabled: boolean;
  lastLogin: string | null;
  approvedAt: string | null;
  createdAt: string;
}

export interface AuditRow {
  id: number;
  action: string;
  entityType: string;
  entityId: number | null;
  userId: number | null;
  user: { id: number; email: string; firstName: string; lastName: string } | null;
  newValues: Record<string, unknown> | null;
  metadata: { method?: string; path?: string; statusCode?: number } | null;
  timestamp: string;
}

export interface AuditQuery {
  userId?: number;
  entityType?: string;
  entityId?: number;
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
}

export interface Setting {
  key: string;
  label: string;
  description: string;
  type: 'boolean' | 'number' | 'string';
  defaultValue: boolean | number | string;
  options?: Array<{ value: boolean | number | string; label: string }>;
  value: boolean | number | string;
  updatedAt: string | null;
  updatedBy: { id: number; email: string; firstName: string; lastName: string } | null;
}

export interface Preferences {
  definitions: Array<Omit<Setting, 'value' | 'updatedAt' | 'updatedBy'>>;
  values: Record<string, boolean | number | string>;
}

const data = <T>(request: Promise<{ data: { data: T } }>): Promise<T> => request.then((response) => response.data.data);

export const adminUsersAPI = {
  list: () => data<AdminUser[]>(api.get('/admin/users')),
  approve: (id: number, role: Role) => data<AdminUser>(api.post(`/admin/users/${id}/approve`, { role })),
  disable: (id: number) => data<AdminUser>(api.post(`/admin/users/${id}/disable`)),
  enable: (id: number) => data<AdminUser>(api.post(`/admin/users/${id}/enable`)),
  setRole: (id: number, role: Role) => data<AdminUser>(api.patch(`/admin/users/${id}`, { role })),
  resetTwoStep: (id: number) => data<AdminUser>(api.post(`/admin/users/${id}/reset-two-step`)),
  resetPassword: (id: number) => api.post(`/admin/users/${id}/reset-password`).then((response) => response.data.message as string),
};

export const auditAPI = {
  search: (params: AuditQuery) =>
    api.get('/audit-log', { params }).then((response) => response.data as {
      data: AuditRow[];
      pagination: { total: number; page: number; limit: number; pages: number };
      entityTypes: string[];
    }),
  history: (entityType: string, entityId: number) => data<AuditRow[]>(api.get(`/audit-log/history/${entityType}/${entityId}`)),
};

export const settingsAPI = {
  system: () => data<Setting[]>(api.get('/configuration/system')),
  setSystem: (key: string, value: boolean | number | string) =>
    data<Setting>(api.put(`/configuration/system/${encodeURIComponent(key)}`, { value })),
  preferences: () => data<Preferences>(api.get('/configuration/preferences')),
  setPreferences: (values: Preferences['values']) => data<Preferences>(api.put('/configuration/preferences', { values })),
};

export const twoStepAPI = {
  status: () => data<{ enabled: boolean }>(api.get('/auth/mfa/status')),
  setup: () => data<{ secret: string; qrCode: string }>(api.post('/auth/mfa/setup')),
  confirm: (token: string) => api.post('/auth/mfa/verify', { token }),
  disable: (token: string) => api.post('/auth/mfa/disable', { token }),
};
