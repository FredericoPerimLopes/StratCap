import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Grid,
  InputAdornment,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { Add as AddIcon, Refresh as RefreshIcon, Search as SearchIcon } from '@mui/icons-material';
import { fundAPI, generalLedgerAPI } from '../../services/api';
import { apiErrorMessage, asList, formatDateShort, formatMoney } from '../../utils/apiData';
import GeneralLedgerTabs from './GeneralLedgerTabs';

const SOURCE_TYPES = [
  { value: 'manual', label: 'Manual' },
  { value: 'automated', label: 'Automated (subledger)' },
  { value: 'adjustment', label: 'Adjustment' },
  { value: 'closing', label: 'Closing' },
  { value: 'import', label: 'Import' },
];

const STATUS_COLOR: Record<string, 'default' | 'success' | 'warning'> = {
  draft: 'default',
  posted: 'success',
  reversed: 'warning',
};

const SOURCE_COLOR: Record<string, 'primary' | 'secondary' | 'default'> = {
  manual: 'primary',
  automated: 'secondary',
};

const JournalEntriesHistory: React.FC = () => {
  const navigate = useNavigate();
  const [entries, setEntries] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [funds, setFunds] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [fundId, setFundId] = useState('');
  const [sourceType, setSourceType] = useState('');
  const [status, setStatus] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((res) => setFunds(asList(res.data)))
      .catch(() => setFunds([]));
  }, []);

  // Debounce the free-text search so typing doesn't fire a request per key.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 350);
    return () => clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await generalLedgerAPI.getJournalEntries({
        page: page + 1,
        limit: rowsPerPage,
        ...(fundId ? { fundId: Number(fundId) } : {}),
        ...(sourceType ? { sourceType } : {}),
        ...(status ? { status } : {}),
        ...(search ? { search } : {}),
      });
      const list = asList(res.data);
      const pagination = (res.data as any)?.pagination;
      setEntries(list);
      setTotal(Number(pagination?.total ?? pagination?.totalItems ?? list.length));
    } catch (err) {
      setEntries([]);
      setTotal(0);
      setError(apiErrorMessage(err, 'Failed to load journal entries'));
    } finally {
      setLoading(false);
    }
  }, [page, rowsPerPage, fundId, sourceType, status, search]);

  useEffect(() => {
    load();
  }, [load]);

  const fundById = useMemo(() => new Map(funds.map((f) => [Number(f.id), f])), [funds]);

  const resetPage = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v);
    setPage(0);
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h4">General Ledger</Typography>
          <Typography variant="body2" color="text.secondary">
            Manual entries and the automated entries posted by capital activity, fee and transaction subledgers.
          </Typography>
        </Box>
        <Button variant="contained" startIcon={<AddIcon />} onClick={() => navigate('/general-ledger/journal-entries/new')}>
          New Journal Entry
        </Button>
      </Box>

      <GeneralLedgerTabs />

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Grid container spacing={2} alignItems="center">
            <Grid size={{ xs: 12, md: 3 }}>
              <TextField select fullWidth size="small" label="Fund" value={fundId} onChange={(e) => resetPage(setFundId)(e.target.value)}>
                <MenuItem value="">All Funds</MenuItem>
                {funds.map((f) => (
                  <MenuItem key={f.id} value={String(f.id)}>
                    {f.name}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 2 }}>
              <TextField select fullWidth size="small" label="Source" value={sourceType} onChange={(e) => resetPage(setSourceType)(e.target.value)}>
                <MenuItem value="">All Sources</MenuItem>
                {SOURCE_TYPES.map((s) => (
                  <MenuItem key={s.value} value={s.value}>
                    {s.label}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 2 }}>
              <TextField select fullWidth size="small" label="Status" value={status} onChange={(e) => resetPage(setStatus)(e.target.value)}>
                <MenuItem value="">All Statuses</MenuItem>
                <MenuItem value="draft">Draft</MenuItem>
                <MenuItem value="posted">Posted</MenuItem>
                <MenuItem value="reversed">Reversed</MenuItem>
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 4 }}>
              <TextField
                fullWidth
                size="small"
                label="Search"
                placeholder="Entry number, description or reference"
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  setPage(0);
                }}
                InputProps={{
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon fontSize="small" />
                    </InputAdornment>
                  ),
                }}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 1 }}>
              <Button fullWidth variant="outlined" onClick={load} disabled={loading} startIcon={<RefreshIcon />}>
                Reload
              </Button>
            </Grid>
          </Grid>
        </CardContent>
      </Card>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}

      <Card>
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Entry #</TableCell>
                <TableCell>Date</TableCell>
                <TableCell>Description</TableCell>
                <TableCell>Fund</TableCell>
                <TableCell>Source</TableCell>
                <TableCell>Status</TableCell>
                <TableCell align="right">Debits</TableCell>
                <TableCell align="right">Credits</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={8} align="center" sx={{ py: 4 }}>
                    <CircularProgress size={28} />
                  </TableCell>
                </TableRow>
              ) : entries.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} align="center" sx={{ py: 4 }}>
                    <Typography color="text.secondary">No journal entries match these filters.</Typography>
                  </TableCell>
                </TableRow>
              ) : (
                entries.map((e) => {
                  const fund = e.fund || fundById.get(Number(e.fundId));
                  const currency = fund?.currency || 'USD';
                  return (
                    <TableRow
                      key={e.id}
                      hover
                      sx={{ cursor: 'pointer' }}
                      onClick={() => navigate(`/general-ledger/journal-entries/${e.id}/edit`)}
                    >
                      <TableCell sx={{ fontFamily: 'monospace' }}>{e.entryNumber || `#${e.id}`}</TableCell>
                      <TableCell>{formatDateShort(e.entryDate)}</TableCell>
                      <TableCell>
                        <Typography variant="body2">{e.description}</Typography>
                        {e.reference && (
                          <Typography variant="caption" color="text.secondary">
                            Ref: {e.reference}
                          </Typography>
                        )}
                      </TableCell>
                      <TableCell>{fund?.name || (e.fundId ? `Fund #${e.fundId}` : '—')}</TableCell>
                      <TableCell>
                        <Chip
                          size="small"
                          variant="outlined"
                          color={SOURCE_COLOR[e.sourceType] || 'default'}
                          label={SOURCE_TYPES.find((s) => s.value === e.sourceType)?.label.split(' ')[0] || e.sourceType || '—'}
                        />
                      </TableCell>
                      <TableCell>
                        <Chip size="small" color={STATUS_COLOR[e.status] || 'default'} label={e.status || '—'} />
                      </TableCell>
                      <TableCell align="right">{formatMoney(e.totalDebitAmount, currency)}</TableCell>
                      <TableCell align="right">{formatMoney(e.totalCreditAmount, currency)}</TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </TableContainer>
        <TablePagination
          component="div"
          count={total}
          page={page}
          rowsPerPage={rowsPerPage}
          rowsPerPageOptions={[10, 25, 50, 100]}
          onPageChange={(_, p) => setPage(p)}
          onRowsPerPageChange={(e) => {
            setRowsPerPage(Number(e.target.value));
            setPage(0);
          }}
        />
      </Card>
    </Box>
  );
};

export default JournalEntriesHistory;
