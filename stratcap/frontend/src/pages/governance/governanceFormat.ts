import type { ApprovalStatus } from '../../services/governanceApi';

export const ACTION_LABELS: Record<string, string> = {
  capital_call_approval: 'Capital call approval',
  distribution_approval: 'Distribution approval',
  waterfall_approval: 'Waterfall approval',
  waterfall_distribution_paid: 'Distribution marked paid',
  journal_entry_post: 'Journal entry posting',
  journal_entry_reverse: 'Journal entry reversal',
  wire_instruction_change: 'Wire instruction change',
  payment_batch_release: 'Payment batch release',
};

export const actionLabel = (actionType: string): string =>
  ACTION_LABELS[actionType] ?? actionType.replace(/_/g, ' ');

export const STATUS_COLORS: Record<ApprovalStatus, 'default' | 'warning' | 'success' | 'error' | 'info'> = {
  pending: 'warning',
  approved: 'info',
  executed: 'success',
  rejected: 'error',
  failed: 'error',
  cancelled: 'default',
  expired: 'default',
};

export const formatDateTime = (value?: string | null): string =>
  value ? new Date(value).toLocaleString() : '—';

export const formatAmount = (value?: string | null): string => {
  if (value === null || value === undefined || value === '') return '—';
  const [whole, fraction = '00'] = String(value).split('.');
  const sign = whole.startsWith('-') ? '-' : '';
  const digits = whole.replace('-', '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${digits}.${fraction.padEnd(2, '0').slice(0, 2)}`;
};
