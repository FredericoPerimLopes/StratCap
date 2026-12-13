import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TablePagination,
  TextField,
  Typography,
} from '@mui/material';
import { fundAPI, transactionAPI } from '../../services/api';
import { apiErrorMessage, asList, formatDateShort, formatMoney } from '../../utils/apiData';

const TYPES = ['capital_call', 'distribution', 'fee', 'expense', 'equalization', 'transfer', 'adjustment'] as const;
const label = (v: string) => v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const TransactionsPage: React.FC = () => {
  const [transactions, setTransactions] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [funds, setFunds] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [fundId, setFundId] = useState('');
  const [transactionType, setTransactionType] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);

  useEffect(() => {
    fundAPI.getAll({ limit: 100 }).then((res) => setFunds(asList(res.data))).catch(() => setFunds([]));
  }, []);

  // Debounce the free-text search.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 400);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    setPage(0);
  }, [fundId, transactionType, startDate, endDate, search]);

  const dateRangeInvalid = Boolean(startDate && endDate && startDate > endDate);

  useEffect(() => {
    if (dateRangeInvalid) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    transactionAPI
      .getAll({
        page: page + 1,
        limit: rowsPerPage,
        ...(fundId ? { fundId: Number(fundId) } : {}),
        ...(transactionType ? { transactionType } : {}),
        // The API applies a date filter only when both ends are set.
        ...(startDate && endDate ? { startDate, endDate } : {}),
        ...(search ? { search } : {}),
      })
      .then((res) => {
        if (cancelled) return;
        const list = asList(res.data);
        const pagination = (res.data as any)?.data?.pagination || (res.data as any)?.pagination;
        setTransactions(list);
        setTotal(Number(pagination?.total ?? pagination?.totalItems ?? list.length));
      })
      .catch((err) => !cancelled && setError(apiErrorMessage(err, 'Failed to load transactions')))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [page, rowsPerPage, fundId, transactionType, startDate, endDate, search, dateRangeInvalid]);

  const clearFilters = () => {
    setFundId('');
    setTransactionType('');
    setStartDate('');
    setEndDate('');
    setSearchInput('');
  };

  return (
    <Box>
      <Typography variant="h4">Transactions</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
        Investor-level ledger of capital calls, distributions, fees and adjustments.
      </Typography>

      <Card>
        <CardContent>
          <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', mb: 2, alignItems: 'flex-start' }}>
            <TextField size="small" label="Search code, reference or description" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} sx={{ minWidth: 260 }} />
            <TextField size="small" select label="Fund" value={fundId} onChange={(e) => setFundId(e.target.value)} sx={{ minWidth: 200 }}>
              <MenuItem value="">All funds</MenuItem>
              {funds.map((f) => <MenuItem key={f.id} value={String(f.id)}>{f.name}</MenuItem>)}
            </TextField>
            <TextField size="small" select label="Type" value={transactionType} onChange={(e) => setTransactionType(e.target.value)} sx={{ minWidth: 170 }}>
              <MenuItem value="">All types</MenuItem>
              {TYPES.map((t) => <MenuItem key={t} value={t}>{label(t)}</MenuItem>)}
            </TextField>
            <TextField size="small" type="date" label="From" InputLabelProps={{ shrink: true }} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            <TextField
              size="small"
              type="date"
              label="To"
              InputLabelProps={{ shrink: true }}
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              error={dateRangeInvalid}
              helperText={dateRangeInvalid ? 'Must be after From' : (startDate || endDate) && !(startDate && endDate) ? 'Set both dates' : undefined}
            />
            <Button onClick={clearFilters}>Clear</Button>
          </Box>

          {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

          {loading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}><CircularProgress /></Box>
          ) : transactions.length === 0 ? (
            <Alert severity="info">No transactions found. Transactions are created when capital calls and distributions are processed.</Alert>
          ) : (
            <>
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Date</TableCell>
                      <TableCell>Code</TableCell>
                      <TableCell>Type</TableCell>
                      <TableCell>Fund</TableCell>
                      <TableCell>Investor</TableCell>
                      <TableCell>Description</TableCell>
                      <TableCell align="right">Amount</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {transactions.map((t) => (
                      <TableRow key={t.id} hover sx={t.isReversed ? { opacity: 0.6 } : undefined}>
                        <TableCell>{formatDateShort(t.transactionDate)}</TableCell>
                        <TableCell sx={{ fontFamily: 'monospace' }}>{t.transactionCode || '—'}</TableCell>
                        <TableCell>
                          <Chip size="small" variant="outlined" label={label(String(t.transactionType || ''))} />
                          {t.isReversed && <Chip size="small" color="warning" label="Reversed" sx={{ ml: 1 }} />}
                        </TableCell>
                        <TableCell>{t.fund?.name || `Fund #${t.fundId}`}</TableCell>
                        <TableCell>{t.commitment?.investorEntity?.name || '—'}</TableCell>
                        <TableCell>{t.description || '—'}</TableCell>
                        <TableCell align="right" sx={{ color: t.direction === 'credit' ? 'success.main' : undefined }}>
                          {formatMoney(t.amount, t.currency || t.fund?.currency || 'USD')}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              <TablePagination
                component="div"
                count={total}
                page={page}
                onPageChange={(_, p) => setPage(p)}
                rowsPerPage={rowsPerPage}
                onRowsPerPageChange={(e) => {
                  setRowsPerPage(parseInt(e.target.value, 10));
                  setPage(0);
                }}
                rowsPerPageOptions={[25, 50, 100]}
              />
            </>
          )}
        </CardContent>
      </Card>
    </Box>
  );
};

export default TransactionsPage;
