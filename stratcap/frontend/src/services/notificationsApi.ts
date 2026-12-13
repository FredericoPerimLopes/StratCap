import api from './api';

/** Outbox delivery state computed by the API for every notification row. */
export type DeliveryState = 'queued' | 'sending' | 'retrying' | 'sent' | 'failed' | 'dead_letter' | 'cancelled';

export type QueueStatus = 'pending' | 'processing' | 'sent' | 'failed' | 'cancelled' | 'dead_letter';

export interface NotificationQueueItem {
  id: number;
  status: QueueStatus;
  deliveryState?: DeliveryState;
  attempts?: number;
  maxAttempts?: number;
  lastError?: string | null;
  nextAttemptAt?: string | null;
  subject?: string;
  entityType?: string;
  entityId?: number;
  recipientId: number;
  channel?: { email?: string };
  sentAt?: string | null;
  createdAt: string;
  attachments?: Array<{ filename: string; contentType: string; size?: number }>;
}

export interface QueueStats {
  total: number;
  byStatus: Record<QueueStatus, number>;
  retrying: number;
  awaitingDelivery: number;
  oldestUndeliveredAgeSeconds: number | null;
}

interface Envelope<T> {
  success: boolean;
  data: T;
  message?: string;
}

export const notificationsAPI = {
  list: (params?: { status?: QueueStatus; entityType?: string; entityId?: number; page?: number; pageSize?: number }) =>
    api.get<Envelope<{ items: NotificationQueueItem[]; pagination: { page: number; pageSize: number; total: number; totalPages: number } }>>(
      '/notifications/queue',
      { params },
    ),
  stats: () => api.get<Envelope<QueueStats>>('/notifications/queue/stats'),
  retry: (id: number) => api.post<Envelope<NotificationQueueItem>>(`/notifications/queue/${id}/retry`),
  cancel: (id: number) => api.post<Envelope<NotificationQueueItem>>(`/notifications/queue/${id}/cancel`),
};

/** Rows that will still change on their own; the UI keeps polling while any is present. */
export const isInFlight = (item: Partial<NotificationQueueItem>): boolean =>
  ['queued', 'sending', 'retrying'].includes(deliveryStateOf(item));

/** Older rows (before P6) have no deliveryState; derive the closest one from status. */
export const deliveryStateOf = (item: Partial<NotificationQueueItem>): DeliveryState => {
  if (item.deliveryState) return item.deliveryState;
  switch (item.status) {
    case 'pending':
      return 'queued';
    case 'processing':
      return 'sending';
    default:
      return (item.status as DeliveryState) || 'queued';
  }
};

export const DELIVERY_STATE_LABEL: Record<DeliveryState, string> = {
  queued: 'Queued',
  sending: 'Sending',
  retrying: 'Retrying',
  sent: 'Sent',
  failed: 'Failed',
  dead_letter: 'Dead letter',
  cancelled: 'Cancelled',
};

export const DELIVERY_STATE_COLOR: Record<DeliveryState, 'default' | 'info' | 'warning' | 'success' | 'error'> = {
  queued: 'info',
  sending: 'info',
  retrying: 'warning',
  sent: 'success',
  failed: 'error',
  dead_letter: 'error',
  cancelled: 'default',
};
