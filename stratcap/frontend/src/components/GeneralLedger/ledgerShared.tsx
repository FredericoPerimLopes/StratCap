// What the general ledger pages have in common: the API calls, the page tabs, the fund picker
// and how an entry's source is named and linked.
import React, { useEffect, useState } from 'react';
import { Link as RouterLink, useLocation } from 'react-router-dom';
import { Box, Chip, MenuItem, Tab, Tabs, TextField, Typography } from '@mui/material';
import api from '../../services/api';

export { money, useCanWrite } from '../Commitments/commitmentShared';
export { errorText, formatDay, today } from '../CreditFacility/creditShared';

export interface Account {
  id: number;
  fundId: number | null;
  systemKey: string | null;
  accountNumber: string;
  accountName: string;
  accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  normalBalance: 'debit' | 'credit';
  isActive: boolean;
  description?: string | null;
}

export interface EntryLine {
  id: number;
  lineNumber: number;
  glAccountId: number;
  debitAmount: string;
  creditAmount: string;
  description?: string | null;
  investorId?: number | null;
  investorName?: string | null;
  glAccount?: { accountNumber: string; accountName: string };
}

export interface Entry {
  id: number;
  entryNumber: string;
  entryDate: string;
  description: string;
  reference?: string | null;
  sourceType: string;
  sourceId?: string | null;
  sourceEvent?: string | null;
  status: 'draft' | 'posted' | 'reversed';
  totalDebitAmount: string;
  fundId?: number | null;
  reversalId?: number | null;
  reversalReason?: string | null;
  reversalEntry?: { id: number; entryNumber: string } | null;
  metadata?: Record<string, any> | null;
  lineItems?: EntryLine[];
}

export interface EntryFilters {
  fundId?: number | '';
  from?: string;
  to?: string;
  source?: string;
  status?: string;
  page?: number;
  limit?: number;
}

const params = (filters: object) => Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== '' && value !== undefined));

export const ledgerApi = {
  accounts: (fundId?: number | '', includeInactive = false) =>
    api.get('/general-ledger/accounts', { params: params({ fundId, includeInactive }) }).then((r) => r.data.data as Account[]),
  setUpAccounts: (fundId: number) => api.post('/general-ledger/accounts/setup', { fundId }).then((r) => r.data.data as Account[]),
  createAccount: (body: object) => api.post('/general-ledger/accounts', body),
  setAccountActive: (id: number, active: boolean) => api.post(`/general-ledger/accounts/${id}/${active ? 'activate' : 'deactivate'}`),
  entries: (filters: EntryFilters) =>
    api.get('/general-ledger/journal-entries', { params: params(filters) }).then((r) => r.data.data as { entries: Entry[]; total: number }),
  entry: (id: number | string) => api.get(`/general-ledger/journal-entries/${id}`).then((r) => r.data.data as Entry),
  createEntry: (body: object) => api.post('/general-ledger/journal-entries', body).then((r) => r.data.data as Entry),
  updateEntry: (id: number | string, body: object) => api.patch(`/general-ledger/journal-entries/${id}`, body).then((r) => r.data.data as Entry),
  deleteEntry: (id: number) => api.delete(`/general-ledger/journal-entries/${id}`),
  postEntry: (id: number | string) => api.post(`/general-ledger/journal-entries/${id}/post`).then((r) => r.data.data as Entry),
  reverseEntry: (id: number, body: { reason: string; date: string }) =>
    api.post(`/general-ledger/journal-entries/${id}/reverse`, body).then((r) => r.data.data as Entry),
  exportCsv: (filters: EntryFilters) =>
    api.get('/general-ledger/journal-entries/export', { params: params({ ...filters, page: undefined, limit: undefined }), responseType: 'blob' }).then((r) => r.data as Blob),
  trialBalance: (fundId: number | '', asOfDate: string, includeInactive: boolean) =>
    api.get('/general-ledger/trial-balance', { params: params({ fundId, asOfDate, includeInactive }) }).then((r) => r.data.data),
  periods: (fundId: number) => api.get('/general-ledger/periods', { params: { fundId } }).then((r) => r.data.data),
  closePeriod: (fundId: number, month: string) => api.post('/general-ledger/periods/close', { fundId, month }).then((r) => r.data.data),
  reopenPeriod: (fundId: number, month: string) => api.post('/general-ledger/periods/reopen', { fundId, month }).then((r) => r.data.data),
};

export interface FundOption { id: number; name: string; code: string; currency?: string }

/** The funds, and the one the ledger pages are looking at. The choice follows the user from page to page. */
export function useLedgerFund(allowAll = true) {
  const [funds, setFunds] = useState<FundOption[]>([]);
  const [fundId, setFundIdState] = useState<number | ''>(() => {
    const stored = Number(sessionStorage.getItem('ledger.fundId'));
    return stored > 0 ? stored : '';
  });
  const setFundId = (value: number | '') => {
    sessionStorage.setItem('ledger.fundId', String(value));
    setFundIdState(value);
  };
  useEffect(() => {
    api.get('/funds', { params: { limit: 100 } }).then((response) => {
      const list: FundOption[] = response.data.data || [];
      setFunds(list);
      if (!allowAll && list.length) setFundIdState((current) => (current && list.some((fund) => fund.id === current) ? current : list[0].id));
    }).catch(() => setFunds([]));
  }, [allowAll]);
  return { funds, fundId, setFundId, fund: funds.find((fund) => fund.id === fundId) };
}

export const FundPicker: React.FC<{
  funds: FundOption[]; value: number | ''; onChange: (value: number | '') => void; allLabel?: string; name?: string;
}> = ({ funds, value, onChange, allLabel, name = 'fundId' }) => (
  <TextField
    select size="small" label="Fund" name={name} sx={{ minWidth: 220 }}
    value={funds.length ? value : ''}
    onChange={(event) => onChange(event.target.value === '' ? '' : Number(event.target.value))}
    SelectProps={{ displayEmpty: Boolean(allLabel) }} InputLabelProps={allLabel ? { shrink: true } : undefined}
  >
    {allLabel && <MenuItem value="">{allLabel}</MenuItem>}
    {funds.map((fund) => <MenuItem key={fund.id} value={fund.id}>{fund.name} ({fund.code})</MenuItem>)}
  </TextField>
);

const TABS = [
  { label: 'Journal', path: '/general-ledger/journal-entries' },
  { label: 'Chart of accounts', path: '/general-ledger/accounts' },
  { label: 'Trial balance', path: '/general-ledger/trial-balance' },
  { label: 'Period close', path: '/general-ledger/periods' },
];

export const LedgerHeader: React.FC<{ title: string; children?: React.ReactNode }> = ({ title, children }) => {
  const { pathname } = useLocation();
  const current = TABS.find((tab) => pathname.startsWith(tab.path))?.path ?? TABS[0].path;
  return (
    <Box sx={{ mb: 3 }}>
      <Tabs value={current} sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}>
        {TABS.map((tab) => <Tab key={tab.path} label={tab.label} value={tab.path} component={RouterLink} to={tab.path} />)}
      </Tabs>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
        <Typography variant="h4">{title}</Typography>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>{children}</Box>
      </Box>
    </Box>
  );
};

const STATUS_COLOR = { draft: 'warning', posted: 'success', reversed: 'default' } as const;
export const StatusChip: React.FC<{ status: Entry['status'] }> = ({ status }) => (
  <Chip size="small" label={status} color={STATUS_COLOR[status] ?? 'default'} />
);

export const SOURCE_FILTERS = [
  { value: '', label: 'All sources' },
  { value: 'manual', label: 'Entered by hand' },
  { value: 'automatic', label: 'Posted automatically' },
  { value: 'capital', label: 'Capital calls and distributions' },
  { value: 'fees', label: 'Management fees' },
  { value: 'investments', label: 'Investments' },
  { value: 'credit', label: 'Credit facilities' },
];

const SOURCE_LABEL: Record<string, string> = {
  manual: 'Entered by hand',
  adjustment: 'Adjustment',
  closing: 'Closing',
  import: 'Import',
  capital_activity: 'Capital activity',
  capital_allocation: 'Capital call payment',
  distribution_allocation: 'Distribution payout',
  fee_calculation: 'Management fee',
  investment: 'Investment',
  investment_event: 'Investment event',
  credit_drawdown: 'Credit drawdown',
  credit_paydown: 'Credit paydown',
  credit_facility: 'Credit interest accrual',
};

export const sourceLabel = (entry: Pick<Entry, 'sourceType' | 'metadata'>): string =>
  `${SOURCE_LABEL[entry.sourceType] ?? entry.sourceType}${entry.metadata?.reversalOf ? ' (reversal)' : ''}`;

/** The page that shows the record an automatic entry was posted for. */
export const sourcePath = (entry: Entry): string | null => {
  const meta = entry.metadata ?? {};
  switch (entry.sourceType) {
    case 'capital_activity': return `/capital-activities/${entry.sourceId}`;
    case 'capital_allocation':
    case 'distribution_allocation': return meta.capitalActivityId ? `/capital-activities/${meta.capitalActivityId}` : null;
    case 'fee_calculation': return '/fee-management';
    case 'investment':
    case 'investment_event': return entry.fundId ? `/funds/${entry.fundId}` : null;
    case 'credit_drawdown':
    case 'credit_paydown':
    case 'credit_facility': return meta.facilityId ? `/credit-facilities/${meta.facilityId}` : null;
    default: return null;
  }
};

/** Adds amounts in whole cents, so a long column does not drift. */
export const sumCents = (values: Array<string | number | undefined | null>): number =>
  values.reduce<number>((cents, value) => cents + Math.round(Number(value || 0) * 100), 0) / 100;
