// What the fund's Commitments tab and the investor's commitments list have in common.
import React, { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { Chip } from '@mui/material';
import { commitmentAPI } from '../../services/api';
import { RootState } from '../../store/store';
import { formatCurrency } from '../../utils/formatters';
import { errorText } from '../CreditFacility/creditShared';

export type CommitmentStatus = 'pending' | 'active' | 'suspended' | 'terminated';

export interface CommitmentRow {
  id: number;
  fundId: number;
  investorEntityId: number;
  investorClassId: number;
  commitmentAmount: string;
  commitmentDate: string;
  status: CommitmentStatus;
  /** Asked for by approved capital calls. */
  calledAmount: string;
  /** Paid in: the API moves this figure only when a payment is recorded. */
  capitalCalled: string;
  unfundedCommitment: string;
  fund?: { id: number; name: string; code: string; currency?: string };
  investorEntity?: { id: number; name: string; legalName?: string };
  investorClass?: { id: number; name: string; code: string };
}

export const STATUSES: CommitmentStatus[] = ['pending', 'active', 'suspended', 'terminated'];

const STATUS_COLOR: Record<CommitmentStatus, 'info' | 'success' | 'warning' | 'default'> = {
  pending: 'info',
  active: 'success',
  suspended: 'warning',
  terminated: 'default',
};

export const StatusChip: React.FC<{ status: CommitmentStatus }> = ({ status }) => (
  <Chip label={status} size="small" color={STATUS_COLOR[status] || 'default'} />
);

export const money = (value: string | number, currency = 'USD') => formatCurrency(Number(value), currency);

type MoneyField = 'commitmentAmount' | 'calledAmount' | 'capitalCalled' | 'unfundedCommitment';

/** Adds in whole cents, so a long column does not drift. */
export const total = (rows: CommitmentRow[], field: MoneyField): number =>
  rows.reduce((cents, row) => cents + Math.round(Number(row[field] || 0) * 100), 0) / 100;

/** The server refuses every write from a viewer, so the write buttons are left out for one. */
export const useCanWrite = (): boolean => useSelector((state: RootState) => state.auth.user?.role) !== 'viewer';

/** Every commitment of one fund or one investor. The API hands out 100 at a time. */
export function useCommitments(filter: { fundId?: number; investorEntityId?: number }) {
  const { fundId, investorEntityId } = filter;
  const [rows, setRows] = useState<CommitmentRow[]>();
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    try {
      const all: CommitmentRow[] = [];
      for (let page = 1; ; page += 1) {
        const response = await commitmentAPI.getAll({ fundId, investorEntityId, page, limit: 100, sort: 'id', order: 'asc' });
        const { commitments, pagination } = response.data.data;
        all.push(...commitments);
        if (page >= pagination.totalPages) {
          break;
        }
      }
      setRows(all);
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [fundId, investorEntityId]);

  useEffect(() => {
    reload();
  }, [reload]);

  return { rows, error, reload };
}
