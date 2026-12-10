// Investor notices, their templates and the mail they go out in (API: /api/notices).
import api from './api';

export type NoticeType = 'capital_call' | 'distribution' | 'reminder';
export type MailStatus = 'queued' | 'sending' | 'sent' | 'outboxed' | 'failed' | 'no_address';

export interface NoticeBrief {
  id: number;
  status: MailStatus;
  toAddress: string | null;
  sentAt: string | null;
  createdAt: string;
  lastError: string | null;
}

export interface AllocationNotice {
  allocationId: number;
  investorEntityId: number;
  investor: string | null;
  email: string | null;
  notice: NoticeBrief | null;
  reminders: number;
  lastReminder: NoticeBrief | null;
}

export interface ActivityNotices {
  activityId: number;
  transport: 'smtp' | 'outbox';
  hasWireInstructions: boolean;
  allocations: AllocationNotice[];
}

export interface NoticeTemplate {
  id: number;
  type: NoticeType;
  fundId: number | null;
  fund: { id: number; name: string; code: string } | null;
  name: string;
  subject: string;
  body: string;
  isActive: boolean;
  version: number;
  updatedAt: string;
}

export interface TemplateCatalog {
  types: { type: NoticeType; label: string; builtIn: { subject: string; body: string } }[];
  fields: { name: string; description: string; block?: boolean }[];
  templates: NoticeTemplate[];
}

export interface WireInstructions {
  bankName?: string;
  bankAddress?: string;
  accountName?: string;
  accountNumber?: string;
  routingNumber?: string;
  swiftCode?: string;
  iban?: string;
  reference?: string;
  notes?: string;
}

export const noticeAPI = {
  forActivity: (activityId: number) => api.get<{ data: ActivityNotices }>(`/notices/activities/${activityId}`),
  pdf: (activityId: number, allocationId: number, kind?: NoticeType) =>
    api.get<Blob>(`/notices/activities/${activityId}/allocations/${allocationId}/pdf`, { params: { kind }, responseType: 'blob' }),
  sendReminders: (activityId: number, allocationIds?: number[]) =>
    api.post<{ data: { message: string; sent: number; outboxed: number; failed: number; noAddress: number; skipped: number } }>(
      `/notices/activities/${activityId}/reminders`, allocationIds ? { allocationIds } : {}),

  mail: (params: { status?: string; kind?: string; page?: number; limit?: number }) => api.get<{ data: any }>('/notices/mail', { params }),
  message: (id: number) => api.get<{ data: any }>(`/notices/mail/${id}`),
  attachment: (id: number, attachmentId: number) =>
    api.get<Blob>(`/notices/mail/${id}/attachments/${attachmentId}`, { responseType: 'blob' }),
  resend: (id: number) => api.post<{ data: { message: any; note: string } }>(`/notices/mail/${id}/resend`),
  sendHeld: () => api.post<{ data: { queued: number } }>('/notices/mail/send-held'),

  templates: () => api.get<{ data: TemplateCatalog }>('/notices/templates'),
  createTemplate: (data: { type: NoticeType; fundId?: number | null; subject: string; body: string }) =>
    api.post<{ data: NoticeTemplate }>('/notices/templates', data),
  updateTemplate: (id: number, data: { subject?: string; body?: string; isActive?: boolean }) =>
    api.patch<{ data: NoticeTemplate }>(`/notices/templates/${id}`, data),
  deleteTemplate: (id: number) => api.delete(`/notices/templates/${id}`),
  preview: (data: { type: NoticeType; subject?: string; body?: string; fundId?: number; activityId?: number; allocationId?: number }) =>
    api.post<{ data: any }>('/notices/templates/preview', data),

  wireInstructions: (fundId: number) =>
    api.get<{ data: { fundId: number; fundName: string; wireInstructions: WireInstructions } }>(`/notices/funds/${fundId}/wire-instructions`),
  saveWireInstructions: (fundId: number, data: WireInstructions) =>
    api.put<{ data: { wireInstructions: WireInstructions } }>(`/notices/funds/${fundId}/wire-instructions`, data),
};

/** Hands a downloaded file to the browser to save. */
export const saveBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

export const MAIL_STATUS: Record<MailStatus, { label: string; color: 'success' | 'warning' | 'error' | 'default' | 'info'; hint: string }> = {
  sent: { label: 'Sent', color: 'success', hint: 'The mail server accepted the message' },
  outboxed: { label: 'In outbox', color: 'warning', hint: 'Mail is not set up, so the message is held and was not emailed' },
  failed: { label: 'Failed', color: 'error', hint: 'The mail server refused the message or could not be reached' },
  no_address: { label: 'No email', color: 'error', hint: 'The investor has no contact email, so nothing was sent' },
  queued: { label: 'Queued', color: 'info', hint: 'Waiting to be sent' },
  sending: { label: 'Sending', color: 'info', hint: 'Being sent now' },
};
