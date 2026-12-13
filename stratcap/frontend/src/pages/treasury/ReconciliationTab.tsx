import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, FormControl, InputLabel, MenuItem, Paper, Select, Table, TableBody, TableCell, TableHead,
  TablePagination, TableRow, TextField, Typography,
} from '@mui/material';
import {
  BankAccount, MatchStatus, ReconSummary, StatementLine, errorText, reconciliationAPI,
} from '../../services/treasuryApi';
import { formatMoney } from '../../utils/apiData';
import BankAccountDialog from './BankAccountDialog';
import ImportStatementDialog from './ImportStatementDialog';
import LineMatchDialog from './LineMatchDialog';
import ReconSummaryPanel from './ReconSummaryPanel';

const STATUS_COLORS: Record<MatchStatus, 'default' | 'success' | 'warning' | 'info'> = {
  matched: 'success',
  suggested: 'warning',
  unmatched: 'default',
  ignored: 'info',
};

const monthStart = () => `${new Date().toISOString().slice(0, 7)}-01`;
const today = () => new Date().toISOString().slice(0, 10);

const ReconciliationTab: React.FC<{ fundId: number; canEdit: boolean }> = ({ fundId, canEdit }) => {
  const [accounts, setAccounts] = useState<BankAccount[]>([]);
  const [accountId, setAccountId] = useState<number | ''>('');
  const [lines, setLines] = useState<StatementLine[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<MatchStatus | ''>('');
  const [page, setPage] = useState(0);
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [summary, setSummary] = useState<ReconSummary | null>(null);
  const [selected, setSelected] = useState<StatementLine | null>(null);
  const [editing, setEditing] = useState<BankAccount | null | 'new'>(null);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const account = accounts.find((a) => a.id === accountId) || null;

  const loadAccounts = useCallback(async () => {
    try {
      const list = await reconciliationAPI.bankAccounts(fundId);
      setAccounts(list);
      setAccountId((cur) => (list.some((a) => a.id === cur) ? cur : list[0]?.id ?? ''));
    } catch (e) {
      setError(errorText(e));
    }
  }, [fundId]);

  const loadLines = useCallback(async () => {
    try {
      const [l, s] = await Promise.all([
        reconciliationAPI.lines({ fundId, status: status || undefined, page: page + 1, limit: 25 }),
        reconciliationAPI.summary(fundId, from, to),
      ]);
      setLines(l.data);
      setTotal(l.total);
      setSummary(s);
    } catch (e) {
      setError(errorText(e));
    }
  }, [fundId, status, page, from, to]);

  useEffect(() => {
    loadAccounts();
  }, [loadAccounts]);
  useEffect(() => {
    loadLines();
  }, [loadLines]);

  const rematch = async () => {
    try {
      const r = await reconciliationAPI.rematch(fundId);
      setError(null);
      await loadLines();
      setError(`Matching run: ${r.autoMatched} auto-matched, ${r.suggested} with suggestions, ${r.unmatched} unmatched`);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <Box>
      {error && <Alert severity={error.startsWith('Matching run') ? 'info' : 'error'} sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
      <Paper sx={{ p: 2, mb: 2, display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <FormControl size="small" sx={{ minWidth: 240 }}>
          <InputLabel id="recon-account">Bank account</InputLabel>
          <Select labelId="recon-account" label="Bank account" value={accountId} onChange={(e) => setAccountId(Number(e.target.value))}>
            {accounts.map((a) => (
              <MenuItem key={a.id} value={a.id}>{a.name} · {a.currency}{a.accountLast4 ? ` ••••${a.accountLast4}` : ''}</MenuItem>
            ))}
          </Select>
        </FormControl>
        {canEdit && <Button onClick={() => setEditing('new')}>New account</Button>}
        {canEdit && account && <Button onClick={() => setEditing(account)}>Edit mapping</Button>}
        {canEdit && <Button variant="contained" disabled={!account} onClick={() => setImporting(true)}>Import statement</Button>}
        {canEdit && <Button onClick={rematch}>Re-run matching</Button>}
        <Box sx={{ flexGrow: 1 }} />
        <TextField type="date" size="small" label="From" InputLabelProps={{ shrink: true }} value={from} onChange={(e) => setFrom(e.target.value)} />
        <TextField type="date" size="small" label="To" InputLabelProps={{ shrink: true }} value={to} onChange={(e) => setTo(e.target.value)} />
      </Paper>

      {summary && <ReconSummaryPanel summary={summary} currency={account?.currency || 'USD'} />}

      <Paper>
        <Box sx={{ p: 2, display: 'flex', alignItems: 'center', gap: 2 }}>
          <Typography variant="subtitle1" sx={{ flexGrow: 1 }}>Statement lines</Typography>
          <FormControl size="small" sx={{ minWidth: 160 }}>
            <InputLabel id="recon-status">Status</InputLabel>
            <Select labelId="recon-status" label="Status" value={status} onChange={(e) => { setStatus(e.target.value as MatchStatus | ''); setPage(0); }}>
              <MenuItem value="">All</MenuItem>
              {(['suggested', 'unmatched', 'matched', 'ignored'] as const).map((s) => <MenuItem key={s} value={s}>{s}</MenuItem>)}
            </Select>
          </FormControl>
        </Box>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Booked</TableCell>
              <TableCell>Counterparty / text</TableCell>
              <TableCell align="right">In</TableCell>
              <TableCell align="right">Out</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Best match</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {lines.map((l) => {
              const top = l.suggestions?.[0];
              return (
                <TableRow key={l.id} hover>
                  <TableCell>{l.bookingDate}</TableCell>
                  <TableCell sx={{ maxWidth: 320 }}>
                    <Typography variant="body2" noWrap>{l.counterpartyName || '-'}</Typography>
                    <Typography variant="caption" color="text.secondary" noWrap display="block">{l.remittanceInfo || l.reference || l.endToEndId || ''}</Typography>
                  </TableCell>
                  <TableCell align="right">{l.direction === 'credit' ? formatMoney(l.amount, l.currency) : ''}</TableCell>
                  <TableCell align="right">{l.direction === 'debit' ? formatMoney(l.amount, l.currency) : ''}</TableCell>
                  <TableCell><Chip size="small" label={l.matchStatus} color={STATUS_COLORS[l.matchStatus]} /></TableCell>
                  <TableCell sx={{ maxWidth: 280 }}>
                    <Typography variant="caption" noWrap display="block">
                      {l.matchStatus === 'suggested' && top
                        ? `${top.confidence}% · ${top.targets.map((t) => t.label || t.targetId).join(' + ')}`
                        : l.matchStatus === 'matched'
                          ? `${l.matchedTargetType?.replace('_', ' ')} ${l.matchedTargetId}`
                          : l.matchStatus === 'ignored' ? l.ignoredReason : ''}
                    </Typography>
                    {l.matchStatus === 'suggested' && top && (
                      <Typography variant="caption" color="text.secondary" noWrap display="block">{top.reasons.join('; ')}</Typography>
                    )}
                  </TableCell>
                  <TableCell><Button size="small" onClick={() => setSelected(l)}>{canEdit ? 'Review' : 'View'}</Button></TableCell>
                </TableRow>
              );
            })}
            {lines.length === 0 && (
              <TableRow><TableCell colSpan={7}><Typography variant="body2" color="text.secondary">No statement lines.</Typography></TableCell></TableRow>
            )}
          </TableBody>
        </Table>
        <TablePagination component="div" count={total} page={page} rowsPerPage={25} rowsPerPageOptions={[25]} onPageChange={(_, p) => setPage(p)} />
      </Paper>

      <LineMatchDialog line={selected} canEdit={canEdit} onClose={() => setSelected(null)} onChanged={loadLines} />
      <BankAccountDialog
        open={editing !== null}
        fundId={fundId}
        account={editing === 'new' ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={(a) => { setEditing(null); loadAccounts().then(() => setAccountId(a.id)); }}
      />
      <ImportStatementDialog open={importing} account={account} onClose={() => setImporting(false)} onImported={() => loadLines()} />
    </Box>
  );
};

export default ReconciliationTab;
