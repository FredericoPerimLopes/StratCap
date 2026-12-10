// What the Closings tab, the transfer wizard and the transfer history have in common.
import React from 'react';
import { Chip } from '@mui/material';
import { formatCurrency } from '../../utils/formatters';

export const money = (value: string | number, currency = 'USD') => formatCurrency(Number(value), currency);

// "2,500,000" and "$2,500,000.00" are what people type. The API takes plain digits.
export const plainAmount = (text: string) => text.replace(/[,$\s]/g, '');
export const isAmount = (text: string) => /^\d+(\.\d{1,2})?$/.test(plainAmount(text)) && Number(plainAmount(text)) > 0;

/** A rate held as a fraction ("0.0800"), shown as a percentage ("8"). */
export const rateAsPercent = (fraction?: string | null) => String(Number((Number(fraction || 0) * 100).toFixed(2)));
export const isPercent = (text: string, max = 100) => /^\d{1,3}(\.\d{1,2})?$/.test(text.trim()) && Number(text) <= max;
export const percentAsRate = (percent: string) => (Number(percent) / 100).toFixed(4);

export const closeName = (closing: { closingType: string; closingNumber: number }) =>
  closing.closingType === 'initial' ? 'Initial close' : `Close ${closing.closingNumber}`;

const COLORS: Record<string, 'default' | 'info' | 'success' | 'warning'> = {
  draft: 'warning',
  pending: 'info',
  approved: 'info',
  completed: 'success',
  cancelled: 'default',
};

export const StatusChip: React.FC<{ status: string; label?: string }> = ({ status, label }) => (
  <Chip label={label || status} size="small" color={COLORS[status] || 'default'} />
);
