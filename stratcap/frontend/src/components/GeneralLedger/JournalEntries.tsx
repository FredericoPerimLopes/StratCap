// The journal: every entry in the ledger, newest first, with filters and a CSV export.
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert, Box, Button, MenuItem, Paper, Table, TableBody, TableCell, TableContainer, TableHead, TablePagination, TableRow, TextField,
} from '@mui/material';
import { Add as AddIcon, Download as DownloadIcon } from '@mui/icons-material';
import {
  Entry, FundPicker, LedgerHeader, SOURCE_FILTERS, StatusChip, errorText, formatDay, ledgerApi, money, sourceLabel, useCanWrite, useLedgerFund,
} from './ledgerShared';

const JournalEntries: React.FC = () => {
  const navigate = useNavigate();
  const canWrite = useCanWrite();
  const { funds, fundId, setFundId } = useLedgerFund();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [source, setSource] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(0);
  const [limit, setLimit] = useState(25);
  const [result, setResult] = useState<{ entries: Entry[]; total: number }>({ entries: [], total: 0 });
  const [error, setError] = useState('');

  const filters = { fundId, from, to, source, status };
  const load = useCallback(async () => {
    try {
      setError('');
      setResult(await ledgerApi.entries({ fundId, from, to, source, status, page: page + 1, limit }));
    } catch (err) {
      setError(errorText(err));
    }
  }, [fundId, from, to, source, status, page, limit]);
  useEffect(() => { load(); }, [load]);

  const fundCode = (id?: number | null) => funds.find((fund) => fund.id === id)?.code ?? (id ? `#${id}` : 'Shared');
  const change = <T,>(set: (value: T) => void) => (value: T) => { set(value); setPage(0); };

  const exportCsv = async () => {
    try {
      const url = URL.createObjectURL(await ledgerApi.exportCsv(filters));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'journal-entries.csv';
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <Box>
      <LedgerHeader title="Journal">
        <Button variant="outlined" startIcon={<DownloadIcon />} onClick={exportCsv} disabled={!result.total}>Export CSV</Button>
        {canWrite && (
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => navigate('/general-ledger/journal-entries/new')}>New entry</Button>
        )}
      </LedgerHeader>

      <Paper variant="outlined" sx={{ p: 2, mb: 2, display: 'flex', gap: 2, flexWrap: 'wrap' }}>
        <FundPicker funds={funds} value={fundId} onChange={change(setFundId)} allLabel="All funds" />
        <TextField size="small" type="date" label="From" name="from" value={from} onChange={(e) => change(setFrom)(e.target.value)} InputLabelProps={{ shrink: true }} />
        <TextField size="small" type="date" label="To" name="to" value={to} onChange={(e) => change(setTo)(e.target.value)} InputLabelProps={{ shrink: true }} />
        <TextField select size="small" label="Source" name="source" value={source} onChange={(e) => change(setSource)(e.target.value)} sx={{ minWidth: 240 }}
          SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }}>
          {SOURCE_FILTERS.map((option) => <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>)}
        </TextField>
        <TextField select size="small" label="Status" name="status" value={status} onChange={(e) => change(setStatus)(e.target.value)} sx={{ minWidth: 140 }}
          SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }}>
          <MenuItem value="">Any status</MenuItem>
          <MenuItem value="draft">Draft</MenuItem>
          <MenuItem value="posted">Posted</MenuItem>
          <MenuItem value="reversed">Reversed</MenuItem>
        </TextField>
      </Paper>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Date</TableCell>
              <TableCell>Entry</TableCell>
              <TableCell>Fund</TableCell>
              <TableCell>Source</TableCell>
              <TableCell>Description</TableCell>
              <TableCell align="right">Amount</TableCell>
              <TableCell>Status</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {result.entries.map((entry) => (
              <TableRow key={entry.id} hover sx={{ cursor: 'pointer' }} onClick={() => navigate(`/general-ledger/journal-entries/${entry.id}`)}>
                <TableCell>{formatDay(entry.entryDate)}</TableCell>
                <TableCell>{entry.entryNumber}</TableCell>
                <TableCell>{fundCode(entry.fundId)}</TableCell>
                <TableCell>{sourceLabel(entry)}</TableCell>
                <TableCell>{entry.description}</TableCell>
                <TableCell align="right">{money(entry.totalDebitAmount)}</TableCell>
                <TableCell><StatusChip status={entry.status} /></TableCell>
              </TableRow>
            ))}
            {!result.entries.length && (
              <TableRow><TableCell colSpan={7} align="center" sx={{ py: 4, color: 'text.secondary' }}>
                No journal entries match. Entries appear here when a capital call, distribution, fee, investment or credit facility event is recorded, or when one is entered by hand.
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
        <TablePagination
          component="div" count={result.total} page={page} rowsPerPage={limit} rowsPerPageOptions={[25, 50, 100]}
          onPageChange={(_event, next) => setPage(next)}
          onRowsPerPageChange={(event) => { setLimit(Number(event.target.value)); setPage(0); }}
        />
      </TableContainer>
    </Box>
  );
};

export default JournalEntries;
