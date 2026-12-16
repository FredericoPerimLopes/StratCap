import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  InputAdornment,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { Add as AddIcon } from '@mui/icons-material';
import { commitmentAPI, fundAPI, investorAPI } from '../../services/api';
import { apiErrorMessage, dataOf, formatDateShort, formatMoney, rowsOf, todayISO, toNumber } from '../../utils/apiData';

type CommitmentStatus = 'pending' | 'active' | 'suspended' | 'terminated';

const STATUS_COLOR: Record<CommitmentStatus, 'default' | 'success' | 'warning' | 'error'> = {
  pending: 'default',
  active: 'success',
  suspended: 'warning',
  terminated: 'error',
};

const EMPTY_FORM = { fundId: '', investorEntityId: '', investorClassId: '', commitmentAmount: '', commitmentDate: todayISO(), notes: '' };

const CommitmentsPage: React.FC = () => {
  const [commitments, setCommitments] = useState<any[]>([]);
  const [funds, setFunds] = useState<any[]>([]);
  const [investors, setInvestors] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fundFilter, setFundFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');

  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [classes, setClasses] = useState<any[]>([]);
  const [classesLoading, setClassesLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusBusy, setStatusBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // The list endpoints reject unknown filters, so everything is filtered on the client.
      const [commitRes, fundRes, investorRes] = await Promise.all([
        commitmentAPI.getAll({ limit: 100 }),
        fundAPI.getAll({ limit: 100 }),
        investorAPI.getAll({ limit: 100 }),
      ]);
      setCommitments(rowsOf(commitRes.data));
      setFunds(rowsOf(fundRes.data));
      setInvestors(rowsOf(investorRes.data));
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to load commitments'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Investor classes belong to a fund; reload them whenever the chosen fund changes.
  useEffect(() => {
    if (!form.fundId) {
      setClasses([]);
      return;
    }
    let cancelled = false;
    setClassesLoading(true);
    fundAPI
      .getInvestorClasses(Number(form.fundId))
      .then((res) => rowsOf(res.data))
      .catch(async () => {
        const res = await fundAPI.getById(Number(form.fundId));
        return dataOf<any>(res.data).investorClasses ?? [];
      })
      .then((list) => {
        if (cancelled) return;
        setClasses(list);
        setForm((prev) => ({ ...prev, investorClassId: list.length === 1 ? String(list[0].id) : '' }));
      })
      .catch(() => !cancelled && setClasses([]))
      .finally(() => !cancelled && setClassesLoading(false));
    return () => {
      cancelled = true;
    };
  }, [form.fundId]);

  const fundById = useMemo(() => new Map(funds.map((f) => [String(f.id), f])), [funds]);

  const filtered = commitments.filter((c) => {
    if (fundFilter && String(c.fundId) !== fundFilter) return false;
    if (statusFilter && c.status !== statusFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      const name = `${c.investorEntity?.name || ''} ${c.fund?.name || ''}`.toLowerCase();
      if (!name.includes(q)) return false;
    }
    return true;
  });

  const live = filtered.filter((c) => c.status !== 'terminated');
  const totals = live.reduce(
    (acc, c) => ({
      committed: acc.committed + toNumber(c.commitmentAmount),
      called: acc.called + toNumber(c.capitalCalled),
      unfunded: acc.unfunded + toNumber(c.unfundedCommitment ?? toNumber(c.commitmentAmount) - toNumber(c.capitalCalled)),
      returned: acc.returned + toNumber(c.capitalReturned),
    }),
    { committed: 0, called: 0, unfunded: 0, returned: 0 }
  );
  const filterCurrency = fundFilter ? fundById.get(fundFilter)?.currency || 'USD' : 'USD';
  const currencies = new Set(live.map((c) => c.fund?.currency || fundById.get(String(c.fundId))?.currency || 'USD'));
  const mixedCurrencies = !fundFilter && currencies.size > 1;

  const openCreate = () => {
    setForm({ ...EMPTY_FORM, fundId: fundFilter || '' });
    setFormError(null);
    setDialogOpen(true);
  };

  const formCurrency = fundById.get(form.fundId)?.currency || 'USD';
  const amount = toNumber(form.commitmentAmount);
  const canSave = form.fundId && form.investorEntityId && form.investorClassId && amount > 0 && form.commitmentDate;

  const handleCreate = async () => {
    if (!canSave) return;
    setSaving(true);
    setFormError(null);
    try {
      await commitmentAPI.create({
        fundId: Number(form.fundId),
        investorEntityId: Number(form.investorEntityId),
        investorClassId: Number(form.investorClassId),
        commitmentAmount: String(amount),
        commitmentDate: form.commitmentDate,
        ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
      });
      setDialogOpen(false);
      await load();
    } catch (err) {
      setFormError(apiErrorMessage(err, 'Failed to create commitment'));
    } finally {
      setSaving(false);
    }
  };

  const changeStatus = async (id: number, status: CommitmentStatus) => {
    setStatusBusy(id);
    setError(null);
    try {
      await commitmentAPI.updateStatus(id, status);
      await load();
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to update commitment status'));
    } finally {
      setStatusBusy(null);
    }
  };

  const tiles = [
    { title: 'Total Committed', value: totals.committed },
    { title: 'Capital Called', value: totals.called, sub: totals.committed > 0 ? `${((totals.called / totals.committed) * 100).toFixed(1)}% called` : undefined },
    { title: 'Unfunded', value: totals.unfunded },
    { title: 'Capital Returned', value: totals.returned },
  ];

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3 }}>
        <Box>
          <Typography variant="h4">Commitments</Typography>
          <Typography variant="body2" color="text.secondary">Investor commitments across all funds.</Typography>
        </Box>
        <Button variant="contained" startIcon={<AddIcon />} onClick={openCreate} disabled={loading}>
          New Commitment
        </Button>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(4, 1fr)' }, gap: 2, mb: 1 }}>
        {tiles.map((t) => (
          <Card key={t.title}>
            <CardContent>
              <Typography variant="body2" color="text.secondary">{t.title}</Typography>
              <Typography variant="h5">{formatMoney(t.value, filterCurrency, { compact: true })}</Typography>
              {t.sub && <Typography variant="caption" color="text.secondary">{t.sub}</Typography>}
            </CardContent>
          </Card>
        ))}
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 3 }}>
        Totals exclude terminated commitments.
        {mixedCurrencies && ' Funds use different currencies; filter by fund for exact totals.'}
      </Typography>

      <Card>
        <CardContent>
          <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', mb: 2 }}>
            <TextField size="small" label="Search investor or fund" value={search} onChange={(e) => setSearch(e.target.value)} sx={{ minWidth: 240 }} />
            <TextField size="small" select label="Fund" value={fundFilter} onChange={(e) => setFundFilter(e.target.value)} sx={{ minWidth: 200 }}>
              <MenuItem value="">All funds</MenuItem>
              {funds.map((f) => <MenuItem key={f.id} value={String(f.id)}>{f.name}</MenuItem>)}
            </TextField>
            <TextField size="small" select label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} sx={{ minWidth: 160 }}>
              <MenuItem value="">All statuses</MenuItem>
              {(Object.keys(STATUS_COLOR) as CommitmentStatus[]).map((s) => (
                <MenuItem key={s} value={s} sx={{ textTransform: 'capitalize' }}>{s}</MenuItem>
              ))}
            </TextField>
          </Box>

          {loading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}><CircularProgress /></Box>
          ) : filtered.length === 0 ? (
            <Alert severity="info">
              {commitments.length === 0 ? 'No commitments yet. Create one to start tracking investor capital.' : 'No commitments match these filters.'}
            </Alert>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Investor</TableCell>
                    <TableCell>Fund</TableCell>
                    <TableCell>Class</TableCell>
                    <TableCell>Date</TableCell>
                    <TableCell align="right">Commitment</TableCell>
                    <TableCell align="right">Called</TableCell>
                    <TableCell align="right">Unfunded</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell align="right">Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {filtered.map((c) => {
                    const currency = c.fund?.currency || fundById.get(String(c.fundId))?.currency || 'USD';
                    const status = (c.status || 'pending') as CommitmentStatus;
                    return (
                      <TableRow key={c.id} hover>
                        <TableCell>
                          {c.investorEntity ? (
                            <Link to={`/investors/${c.investorEntityId}`}>{c.investorEntity.name}</Link>
                          ) : `Investor #${c.investorEntityId}`}
                        </TableCell>
                        <TableCell>{c.fund?.name || fundById.get(String(c.fundId))?.name || `Fund #${c.fundId}`}</TableCell>
                        <TableCell>{c.investorClass?.name || '—'}</TableCell>
                        <TableCell>{formatDateShort(c.commitmentDate)}</TableCell>
                        <TableCell align="right">{formatMoney(c.commitmentAmount, currency)}</TableCell>
                        <TableCell align="right">{formatMoney(c.capitalCalled, currency)}</TableCell>
                        <TableCell align="right">{formatMoney(c.unfundedCommitment, currency)}</TableCell>
                        <TableCell>
                          <Chip size="small" label={status} color={STATUS_COLOR[status] || 'default'} sx={{ textTransform: 'capitalize' }} />
                        </TableCell>
                        <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                          {status === 'pending' && (
                            <Button size="small" disabled={statusBusy === c.id} onClick={() => changeStatus(c.id, 'active')}>Activate</Button>
                          )}
                          {status === 'active' && (
                            <Button size="small" color="warning" disabled={statusBusy === c.id} onClick={() => changeStatus(c.id, 'suspended')}>Suspend</Button>
                          )}
                          {status === 'suspended' && (
                            <Button size="small" disabled={statusBusy === c.id} onClick={() => changeStatus(c.id, 'active')}>Reactivate</Button>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onClose={() => !saving && setDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>New Commitment</DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'grid', gap: 2, mt: 1 }}>
            {formError && <Alert severity="error">{formError}</Alert>}
            <TextField select label="Fund" required value={form.fundId} onChange={(e) => setForm({ ...form, fundId: e.target.value, investorClassId: '' })}>
              {funds.length === 0 && <MenuItem value="" disabled>No funds available</MenuItem>}
              {funds.map((f) => <MenuItem key={f.id} value={String(f.id)}>{f.name}</MenuItem>)}
            </TextField>
            <TextField select label="Investor" required value={form.investorEntityId} onChange={(e) => setForm({ ...form, investorEntityId: e.target.value })}>
              {investors.length === 0 && <MenuItem value="" disabled>No investors available</MenuItem>}
              {investors.map((i) => <MenuItem key={i.id} value={String(i.id)}>{i.name}</MenuItem>)}
            </TextField>
            <TextField
              select
              label="Investor Class"
              required
              disabled={!form.fundId || classesLoading}
              value={form.investorClassId}
              onChange={(e) => setForm({ ...form, investorClassId: e.target.value })}
              helperText={
                !form.fundId ? 'Choose a fund first'
                  : classesLoading ? 'Loading classes…'
                  : classes.length === 0 ? 'This fund has no investor classes. Add one in fund configuration.'
                  : ' '
              }
            >
              {classes.map((cls) => (
                <MenuItem key={cls.id} value={String(cls.id)}>{cls.name || cls.className || `Class #${cls.id}`}</MenuItem>
              ))}
            </TextField>
            <TextField
              label="Commitment Amount"
              type="number"
              required
              value={form.commitmentAmount}
              onChange={(e) => setForm({ ...form, commitmentAmount: e.target.value })}
              InputProps={{ startAdornment: <InputAdornment position="start">{formCurrency}</InputAdornment> }}
              error={form.commitmentAmount !== '' && amount <= 0}
              helperText={form.commitmentAmount !== '' && amount <= 0 ? 'Amount must be greater than 0' : ' '}
            />
            <TextField
              label="Commitment Date"
              type="date"
              required
              InputLabelProps={{ shrink: true }}
              value={form.commitmentDate}
              onChange={(e) => setForm({ ...form, commitmentDate: e.target.value })}
            />
            <TextField label="Notes" multiline rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialogOpen(false)} disabled={saving}>Cancel</Button>
          <Button variant="contained" onClick={handleCreate} disabled={!canSave || saving}>
            {saving ? 'Saving…' : 'Create Commitment'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default CommitmentsPage;
