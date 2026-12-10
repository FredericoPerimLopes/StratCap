import React, { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Grid,
  IconButton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Add as AddIcon,
  DeleteOutline as DeleteIcon,
  Edit as EditIcon,
} from '@mui/icons-material';
import { useSnackbar } from 'notistack';
import { RootState } from '../../store/store';
import { fractionToPercent, percentToFraction } from '../../utils/rates';
import { formatCurrency } from '../../utils/formatters';
import termsApi, { InvestorClassItem, InvestorClassPayload } from '../../services/termsApi';

interface Props {
  fund: {
    id: number;
    name: string;
    currency?: string;
    managementFeeRate: string;
    carriedInterestRate: string;
    preferredReturnRate: string;
  };
}

interface ClassFormState {
  name: string;
  code: string;
  description: string;
  managementFeePercent: string;
  carriedInterestPercent: string;
  preferredReturnPercent: string;
  catchUpPercent: string;
  minCommitment: string;
  maxCommitment: string;
  priority: string;
  isDefault: boolean;
}

const apiErrorText = (err: any): string =>
  err?.response?.data?.error || err?.response?.data?.message || (err instanceof Error ? err.message : 'Something went wrong');

const plainAmount = (text: string) => text.replace(/[,$\s]/g, '');

const fmtPct = (fraction?: string | null) => {
  if (fraction === undefined || fraction === null || fraction === '') return '-';
  return `${fractionToPercent(fraction)}%`;
};

const FundClasses: React.FC<Props> = ({ fund }) => {
  const { enqueueSnackbar } = useSnackbar();
  const role = useSelector((state: RootState) => state.auth.user?.role);
  const canWrite = role !== 'viewer';
  const isManager = role === 'manager' || role === 'admin';

  const [classes, setClasses] = useState<InvestorClassItem[] | null>(null);
  const [error, setError] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<InvestorClassItem | null>(null);
  const [deleting, setDeleting] = useState<InvestorClassItem | null>(null);
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  const emptyForm = (): ClassFormState => ({
    name: '',
    code: '',
    description: '',
    managementFeePercent: fractionToPercent(fund.managementFeeRate),
    carriedInterestPercent: fractionToPercent(fund.carriedInterestRate),
    preferredReturnPercent: fractionToPercent(fund.preferredReturnRate),
    catchUpPercent: '',
    minCommitment: '',
    maxCommitment: '',
    priority: '0',
    isDefault: false,
  });

  const [form, setForm] = useState<ClassFormState>(emptyForm);

  const load = useCallback(async () => {
    try {
      const response = await termsApi.listInvestorClasses(fund.id);
      setClasses(response.data.data || []);
      setError('');
    } catch (e) {
      setError(apiErrorText(e));
    }
  }, [fund.id]);

  useEffect(() => {
    load();
  }, [load]);

  const openAdd = () => {
    setEditing(null);
    setForm(emptyForm());
    setFormError('');
    setDialogOpen(true);
  };

  const openEdit = (item: InvestorClassItem) => {
    setEditing(item);
    setForm({
      name: item.name,
      code: item.code,
      description: item.description || '',
      managementFeePercent: fractionToPercent(item.managementFeeRate),
      carriedInterestPercent: fractionToPercent(item.carriedInterestRate),
      preferredReturnPercent: fractionToPercent(item.preferredReturnRate),
      catchUpPercent: item.catchUpRate != null ? fractionToPercent(item.catchUpRate) : '',
      minCommitment: item.minCommitment != null ? String(item.minCommitment) : '',
      maxCommitment: item.maxCommitment != null ? String(item.maxCommitment) : '',
      priority: String(item.priority ?? 0),
      isDefault: Boolean(item.isDefault),
    });
    setFormError('');
    setDialogOpen(true);
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setFormError('');
    try {
      const payload: InvestorClassPayload = {
        name: form.name.trim(),
        code: form.code.trim(),
        description: form.description.trim() || null,
        managementFeeRate: percentToFraction(form.managementFeePercent),
        carriedInterestRate: percentToFraction(form.carriedInterestPercent),
        preferredReturnRate: percentToFraction(form.preferredReturnPercent),
        catchUpRate: form.catchUpPercent.trim() !== '' ? percentToFraction(form.catchUpPercent) : null,
        minCommitment: plainAmount(form.minCommitment) || null,
        maxCommitment: plainAmount(form.maxCommitment) || null,
        priority: form.priority.trim() !== '' ? Number(form.priority) : 0,
        isDefault: form.isDefault,
      };
      if (editing) {
        await termsApi.updateInvestorClass(editing.id, payload);
        enqueueSnackbar(`Investor class "${payload.name}" updated`, { variant: 'success' });
      } else {
        await termsApi.createInvestorClass(fund.id, payload);
        enqueueSnackbar(`Investor class "${payload.name}" created`, { variant: 'success' });
      }
      setDialogOpen(false);
      await load();
    } catch (e) {
      setFormError(apiErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await termsApi.deleteInvestorClass(deleting.id);
      enqueueSnackbar(`Investor class "${deleting.name}" deleted`, { variant: 'success' });
      setDeleting(null);
      await load();
    } catch (e) {
      enqueueSnackbar(apiErrorText(e), { variant: 'error' });
      setDeleting(null);
    } finally {
      setBusy(false);
    }
  };

  const fmtMoney = (value?: string | null) =>
    value != null && value !== '' ? formatCurrency(Number(value), fund.currency || 'USD') : '-';

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 2, mb: 2 }}>
        <Box>
          <Typography variant="h6">Investor Classes</Typography>
          <Typography variant="body2" color="text.secondary">
            Fee, carry, preferred return, and commitment limits per share class. Class rates differing from the fund override the fund defaults unless a commitment side letter sets its own.
          </Typography>
        </Box>
        {canWrite && (
          <Button variant="contained" startIcon={<AddIcon />} onClick={openAdd}>
            Add class
          </Button>
        )}
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {!classes && !error && (
        <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
          <CircularProgress size={32} />
        </Box>
      )}

      {classes && classes.length === 0 && (
        <Alert severity="info">
          No investor classes defined for {fund.name} yet.
          {canWrite ? ' Click Add class to configure fee and carry tiers.' : ''}
        </Alert>
      )}

      {classes && classes.length > 0 && (
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Class</TableCell>
                <TableCell>Code</TableCell>
                <TableCell align="right">Mgmt Fee</TableCell>
                <TableCell align="right">Carry</TableCell>
                <TableCell align="right">Pref Return</TableCell>
                <TableCell align="right">Catch-Up</TableCell>
                <TableCell align="right">Min / Max</TableCell>
                <TableCell align="right">Commitments</TableCell>
                {canWrite && <TableCell align="right">Actions</TableCell>}
              </TableRow>
            </TableHead>
            <TableBody>
              {classes.map((item) => {
                const count = item.commitmentCount ?? 0;
                return (
                  <TableRow key={item.id} hover>
                    <TableCell>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        <Typography variant="body2" fontWeight={600}>{item.name}</Typography>
                        {item.isDefault && <Chip label="Default" size="small" color="primary" variant="outlined" />}
                      </Box>
                      {item.description && (
                        <Typography variant="caption" color="text.secondary">{item.description}</Typography>
                      )}
                    </TableCell>
                    <TableCell>{item.code}</TableCell>
                    <TableCell align="right">{fmtPct(item.managementFeeRate)}</TableCell>
                    <TableCell align="right">{fmtPct(item.carriedInterestRate)}</TableCell>
                    <TableCell align="right">{fmtPct(item.preferredReturnRate)}</TableCell>
                    <TableCell align="right">{item.catchUpRate != null ? fmtPct(item.catchUpRate) : 'Fund default'}</TableCell>
                    <TableCell align="right">
                      {item.minCommitment || item.maxCommitment
                        ? `${fmtMoney(item.minCommitment)} / ${fmtMoney(item.maxCommitment)}`
                        : '-'}
                    </TableCell>
                    <TableCell align="right">{count}</TableCell>
                    {canWrite && (
                      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                        <Tooltip title="Edit class">
                          <IconButton size="small" aria-label={`Edit class ${item.name}`} onClick={() => openEdit(item)}>
                            <EditIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                        {isManager && (
                          <Tooltip title={count > 0 ? `Cannot delete: ${count} commitment(s) use this class` : 'Delete class'}>
                            <span>
                              <IconButton
                                size="small"
                                color="error"
                                disabled={count > 0}
                                aria-label={`Delete class ${item.name}`}
                                onClick={() => setDeleting(item)}
                              >
                                <DeleteIcon fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {/* Add / Edit Dialog */}
      <Dialog open={dialogOpen} onClose={() => !busy && setDialogOpen(false)} fullWidth maxWidth="sm">
        <form onSubmit={handleSave} noValidate>
          <DialogTitle>{editing ? `Edit investor class "${editing.name}"` : `Add investor class to ${fund.name}`}</DialogTitle>
          <DialogContent>
            {formError && <Alert severity="error" sx={{ mb: 2 }}>{formError}</Alert>}
            <Grid container spacing={2} sx={{ mt: 0.5 }}>
              <Grid size={{ xs: 12, md: 7 }}>
                <TextField
                  label="Class name"
                  required
                  fullWidth
                  size="small"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </Grid>
              <Grid size={{ xs: 12, md: 5 }}>
                <TextField
                  label="Code"
                  required
                  fullWidth
                  size="small"
                  value={form.code}
                  onChange={(e) => setForm({ ...form, code: e.target.value })}
                />
              </Grid>
              <Grid size={{ xs: 12 }}>
                <TextField
                  label="Description"
                  fullWidth
                  size="small"
                  multiline
                  rows={2}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                />
              </Grid>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  label="Management fee (%)"
                  required
                  fullWidth
                  size="small"
                  type="number"
                  inputProps={{ step: '0.05', min: '0', max: '100' }}
                  value={form.managementFeePercent}
                  onChange={(e) => setForm({ ...form, managementFeePercent: e.target.value })}
                  helperText="e.g. 1.5 for 1.5%"
                />
              </Grid>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  label="Carried interest (%)"
                  required
                  fullWidth
                  size="small"
                  type="number"
                  inputProps={{ step: '0.5', min: '0', max: '99.99' }}
                  value={form.carriedInterestPercent}
                  onChange={(e) => setForm({ ...form, carriedInterestPercent: e.target.value })}
                  helperText="e.g. 15 for 15%"
                />
              </Grid>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  label="Preferred return (%)"
                  required
                  fullWidth
                  size="small"
                  type="number"
                  inputProps={{ step: '0.25', min: '0', max: '100' }}
                  value={form.preferredReturnPercent}
                  onChange={(e) => setForm({ ...form, preferredReturnPercent: e.target.value })}
                  helperText="e.g. 8 for 8%"
                />
              </Grid>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  label="Catch-up (%)"
                  fullWidth
                  size="small"
                  type="number"
                  inputProps={{ step: '1', min: '0', max: '100' }}
                  value={form.catchUpPercent}
                  onChange={(e) => setForm({ ...form, catchUpPercent: e.target.value })}
                  helperText="Optional (blank = fund default)"
                />
              </Grid>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  label={`Min commitment (${fund.currency || 'USD'})`}
                  fullWidth
                  size="small"
                  value={form.minCommitment}
                  onChange={(e) => setForm({ ...form, minCommitment: e.target.value })}
                  helperText="Optional"
                />
              </Grid>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  label={`Max commitment (${fund.currency || 'USD'})`}
                  fullWidth
                  size="small"
                  value={form.maxCommitment}
                  onChange={(e) => setForm({ ...form, maxCommitment: e.target.value })}
                  helperText="Optional"
                />
              </Grid>
              <Grid size={{ xs: 12, md: 4 }}>
                <TextField
                  label="Priority"
                  fullWidth
                  size="small"
                  type="number"
                  inputProps={{ min: '0', step: '1' }}
                  value={form.priority}
                  onChange={(e) => setForm({ ...form, priority: e.target.value })}
                />
              </Grid>
              <Grid size={{ xs: 12, md: 8 }} sx={{ display: 'flex', alignItems: 'center' }}>
                <FormControlLabel
                  control={
                    <Checkbox
                      checked={form.isDefault}
                      onChange={(e) => setForm({ ...form, isDefault: e.target.checked })}
                    />
                  }
                  label="Default investor class for new commitments"
                />
              </Grid>
            </Grid>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setDialogOpen(false)} disabled={busy}>Cancel</Button>
            <Button type="submit" variant="contained" disabled={busy || !form.name.trim() || !form.code.trim()}>
              {editing ? 'Save changes' : 'Create class'}
            </Button>
          </DialogActions>
        </form>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog open={Boolean(deleting)} onClose={() => !busy && setDeleting(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Delete investor class?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            Delete investor class <strong>{deleting?.name}</strong> ({deleting?.code}) from {fund.name}? This cannot be undone.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleting(null)} disabled={busy}>Cancel</Button>
          <Button color="error" variant="contained" onClick={handleDelete} disabled={busy}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default FundClasses;
