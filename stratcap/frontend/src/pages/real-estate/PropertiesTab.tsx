import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  MenuItem,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { Add as AddIcon, Delete as DeleteIcon, Edit as EditIcon } from '@mui/icons-material';
import { realEstateAPI } from '../../services/api';
import {
  apiErrorMessage,
  rowsOf,
  formatDateShort,
  formatMoney,
  percentToRate,
  rateToPercent,
  toNumber,
  todayISO,
} from '../../utils/apiData';
import { multiple, pct } from '../../utils/strategy';
import { formatDateForInput } from '../../utils/validation';

const PROPERTY_TYPES = ['multifamily', 'office', 'industrial', 'retail', 'hospitality', 'mixed_use', 'land', 'other'];
const PROPERTY_STATUSES = ['pipeline', 'stabilized', 'value_add', 'development', 'under_contract', 'exited'];
const label = (v?: string) => (v ? v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '—');

interface PropertyForm {
  name: string;
  code: string;
  spvEntityName: string;
  propertyType: string;
  status: string;
  address: string;
  city: string;
  state: string;
  country: string;
  acquisitionDate: string;
  purchasePrice: string;
  currentValuation: string;
  capexBudget: string;
  grossPotentialRent: string;
  operatingExpenses: string;
  squareFootage: string;
  unitCount: string;
  occupancyRate: string; // percent
  ownershipPercentage: string; // percent
}

const EMPTY: PropertyForm = {
  name: '',
  code: '',
  spvEntityName: '',
  propertyType: 'multifamily',
  status: 'stabilized',
  address: '',
  city: '',
  state: '',
  country: 'US',
  acquisitionDate: todayISO(),
  purchasePrice: '',
  currentValuation: '',
  capexBudget: '0',
  grossPotentialRent: '0',
  operatingExpenses: '0',
  squareFootage: '',
  unitCount: '',
  occupancyRate: '',
  ownershipPercentage: '100',
};

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));

const toForm = (p: any): PropertyForm => ({
  name: str(p.name),
  code: str(p.code),
  spvEntityName: str(p.spvEntityName),
  propertyType: p.propertyType || 'other',
  status: p.status || 'stabilized',
  address: str(p.address),
  city: str(p.city),
  state: str(p.state),
  country: p.country || 'US',
  acquisitionDate: formatDateForInput(p.acquisitionDate),
  purchasePrice: str(p.purchasePrice),
  currentValuation: str(p.currentValuation),
  capexBudget: str(p.capexBudget ?? '0'),
  grossPotentialRent: str(p.grossPotentialRent ?? '0'),
  operatingExpenses: str(p.operatingExpenses ?? '0'),
  squareFootage: str(p.squareFootage),
  unitCount: str(p.unitCount),
  occupancyRate: rateToPercent(p.occupancyRate),
  ownershipPercentage: p.ownershipPercentage !== undefined && p.ownershipPercentage !== null ? rateToPercent(p.ownershipPercentage) : '100',
});

const isLiveDebt = (d: any) => !d.status || d.status === 'active' || d.status === 'drawn';

interface Props {
  fundId: number;
  currency: string;
  properties: any[];
  loading: boolean;
  onChanged: () => void;
}

const PropertiesTab: React.FC<Props> = ({ fundId, currency, properties, loading, onChanged }) => {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [form, setForm] = useState<PropertyForm>(EMPTY);
  const [debts, setDebts] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<any | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const money = (v: unknown) => formatMoney(v, currency, { compact: true });

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY);
    setDebts([]);
    setFormError(null);
    setDialogOpen(true);
  };

  const openEdit = (p: any) => {
    setEditing(p);
    setForm(toForm(p));
    setDebts([]);
    setFormError(null);
    setDialogOpen(true);
  };

  // Load the property's debt so the dialog can preview LTV and DSCR against the new figures.
  useEffect(() => {
    if (!dialogOpen || !editing) return;
    let cancelled = false;
    realEstateAPI
      .getPropertyDebt(editing.id)
      .then((res) => !cancelled && setDebts(rowsOf(res.data)))
      .catch(() => !cancelled && setDebts([]));
    return () => {
      cancelled = true;
    };
  }, [dialogOpen, editing]);

  const preview = useMemo(() => {
    const noi = Math.max(0, toNumber(form.grossPotentialRent) - toNumber(form.operatingExpenses));
    const valuation = toNumber(form.currentValuation);
    const live = debts.filter(isLiveDebt);
    const totalDebt = live.reduce((s, d) => s + toNumber(d.currentBalance), 0);
    const debtService = live.reduce((s, d) => s + toNumber(d.annualDebtService), 0);
    return {
      noi,
      capRate: valuation > 0 ? noi / valuation : null,
      ltv: valuation > 0 && live.length > 0 ? totalDebt / valuation : null,
      dscr: debtService > 0 ? noi / debtService : null,
      totalDebt,
      debtCount: live.length,
    };
  }, [form, debts]);

  const set = (key: keyof PropertyForm) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((prev) => ({ ...prev, [key]: e.target.value }));

  const validate = (): string | null => {
    if (!form.name.trim()) return 'Property name is required';
    if (!form.code.trim()) return 'Property code is required';
    if (!form.acquisitionDate) return 'Acquisition date is required';
    if (!(toNumber(form.purchasePrice) > 0)) return 'Purchase price must be greater than zero';
    if (form.currentValuation.trim() === '' || toNumber(form.currentValuation) < 0) return 'Current valuation is required';
    const occ = form.occupancyRate.trim();
    if (occ && (toNumber(occ) < 0 || toNumber(occ) > 100)) return 'Occupancy must be between 0 and 100%';
    const own = toNumber(form.ownershipPercentage);
    if (!(own > 0 && own <= 100)) return 'Ownership must be between 0 and 100%';
    return null;
  };

  const handleSave = async () => {
    const problem = validate();
    if (problem) {
      setFormError(problem);
      return;
    }
    setSaving(true);
    setFormError(null);
    const payload: Record<string, unknown> = {
      fundId,
      name: form.name.trim(),
      code: form.code.trim(),
      propertyType: form.propertyType,
      status: form.status,
      country: form.country.trim() || 'US',
      acquisitionDate: form.acquisitionDate,
      purchasePrice: form.purchasePrice.trim(),
      currentValuation: form.currentValuation.trim(),
      capexBudget: form.capexBudget.trim() || '0',
      grossPotentialRent: form.grossPotentialRent.trim() || '0',
      operatingExpenses: form.operatingExpenses.trim() || '0',
      ownershipPercentage: percentToRate(form.ownershipPercentage),
    };
    (['spvEntityName', 'address', 'city', 'state', 'squareFootage'] as const).forEach((k) => {
      if (form[k].trim()) payload[k] = form[k].trim();
      else if (editing) payload[k] = null;
    });
    if (form.unitCount.trim()) payload.unitCount = Number(form.unitCount);
    else if (editing) payload.unitCount = null;
    if (form.occupancyRate.trim()) payload.occupancyRate = percentToRate(form.occupancyRate);
    else if (editing) payload.occupancyRate = null;

    try {
      if (editing) await realEstateAPI.updateProperty(editing.id, payload);
      else await realEstateAPI.createProperty(payload);
      setDialogOpen(false);
      onChanged();
    } catch (err) {
      setFormError(apiErrorMessage(err, 'Failed to save property'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setDeleteError(null);
    try {
      await realEstateAPI.deleteProperty(deleting.id);
      setDeleting(null);
      onChanged();
    } catch (err) {
      setDeleteError(apiErrorMessage(err, 'Failed to delete property'));
    }
  };

  const field = (key: keyof PropertyForm, text: string, extra: Record<string, unknown> = {}) => (
    <TextField label={text} value={form[key]} onChange={set(key)} size="small" fullWidth {...extra} />
  );

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
        <Typography variant="h6">Properties &amp; SPVs</Typography>
        <Button variant="contained" startIcon={<AddIcon />} onClick={openCreate}>
          Add Property
        </Button>
      </Box>

      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Property / SPV</TableCell>
              <TableCell>Type</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Location</TableCell>
              <TableCell>Acquired</TableCell>
              <TableCell align="right">Valuation</TableCell>
              <TableCell align="right">NOI</TableCell>
              <TableCell align="right">Cap Rate</TableCell>
              <TableCell align="right">LTV</TableCell>
              <TableCell align="right">DSCR</TableCell>
              <TableCell align="right">Occupancy</TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={12} align="center" sx={{ py: 4 }}>
                  <CircularProgress size={28} />
                </TableCell>
              </TableRow>
            ) : properties.length === 0 ? (
              <TableRow>
                <TableCell colSpan={12} align="center" sx={{ py: 4 }}>
                  <Typography color="text.secondary">No properties in this fund yet.</Typography>
                </TableCell>
              </TableRow>
            ) : (
              properties.map((p) => (
                <TableRow key={p.id} hover>
                  <TableCell>
                    <Typography variant="subtitle2">{p.name}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {p.code}
                      {p.spvEntityName ? ` · ${p.spvEntityName}` : ''}
                    </Typography>
                  </TableCell>
                  <TableCell>{label(p.propertyType)}</TableCell>
                  <TableCell>
                    <Chip size="small" label={label(p.status)} color={p.status === 'exited' ? 'default' : 'primary'} variant="outlined" />
                  </TableCell>
                  <TableCell>{[p.city, p.state, p.country].filter(Boolean).join(', ') || '—'}</TableCell>
                  <TableCell>{formatDateShort(p.acquisitionDate)}</TableCell>
                  <TableCell align="right">{money(p.currentValuation)}</TableCell>
                  <TableCell align="right">{money(p.annualNoi)}</TableCell>
                  <TableCell align="right">{pct(p.capRate)}</TableCell>
                  <TableCell align="right">{pct(p.ltv)}</TableCell>
                  <TableCell align="right">{multiple(p.dscr)}</TableCell>
                  <TableCell align="right">{pct(p.occupancyRate, 1)}</TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                    <IconButton size="small" color="primary" onClick={() => openEdit(p)} aria-label={`Edit ${p.name}`}>
                      <EditIcon fontSize="small" />
                    </IconButton>
                    <IconButton
                      size="small"
                      color="error"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleting(p);
                      }}
                      aria-label={`Delete ${p.name}`}
                    >
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableContainer>

      <Dialog open={dialogOpen} onClose={() => !saving && setDialogOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>{editing ? `Edit ${editing.name}` : 'Add Property / SPV'}</DialogTitle>
        <DialogContent dividers>
          {formError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {formError}
            </Alert>
          )}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, gap: 2 }}>
            {field('name', 'Property Name *')}
            {field('code', 'Property Code *')}
            {field('spvEntityName', 'SPV Entity Name')}
            {field('propertyType', 'Property Type', {
              select: true,
              children: PROPERTY_TYPES.map((t) => <MenuItem key={t} value={t}>{label(t)}</MenuItem>),
            })}
            {field('status', 'Status', {
              select: true,
              children: PROPERTY_STATUSES.map((t) => <MenuItem key={t} value={t}>{label(t)}</MenuItem>),
            })}
            {field('acquisitionDate', 'Acquisition Date *', { type: 'date', InputLabelProps: { shrink: true } })}
            {field('address', 'Address')}
            {field('city', 'City')}
            {field('state', 'State / Region')}
            {field('country', 'Country')}
            {field('squareFootage', 'Square Footage', { type: 'number' })}
            {field('unitCount', 'Unit Count', { type: 'number' })}
            {field('purchasePrice', `Purchase Price (${currency}) *`, { type: 'number' })}
            {field('currentValuation', `Current Valuation (${currency}) *`, { type: 'number' })}
            {field('capexBudget', `Capex Budget (${currency})`, { type: 'number' })}
            {field('grossPotentialRent', `Gross Potential Rent / yr (${currency})`, { type: 'number' })}
            {field('operatingExpenses', `Operating Expenses / yr (${currency})`, { type: 'number' })}
            {field('occupancyRate', 'Occupancy (%)', { type: 'number' })}
            {field('ownershipPercentage', 'Fund Ownership (%)', { type: 'number' })}
          </Box>

          <Paper variant="outlined" sx={{ p: 2, mt: 3, bgcolor: 'grey.50' }}>
            <Typography variant="subtitle2" gutterBottom>
              Computed metrics
            </Typography>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 2 }}>
              <Box>
                <Typography variant="caption" color="text.secondary">NOI (GPR − OpEx)</Typography>
                <Typography variant="h6">{formatMoney(preview.noi, currency)}</Typography>
              </Box>
              <Box>
                <Typography variant="caption" color="text.secondary">Cap Rate (NOI ÷ Valuation)</Typography>
                <Typography variant="h6">{preview.capRate === null ? '—' : pct(preview.capRate)}</Typography>
              </Box>
              <Box>
                <Typography variant="caption" color="text.secondary">LTV (Debt ÷ Valuation)</Typography>
                <Typography variant="h6">{preview.ltv === null ? '—' : pct(preview.ltv)}</Typography>
              </Box>
              <Box>
                <Typography variant="caption" color="text.secondary">DSCR (NOI ÷ Debt Service)</Typography>
                <Typography variant="h6">{preview.dscr === null ? '—' : multiple(preview.dscr)}</Typography>
              </Box>
            </Box>
            <Typography variant="caption" color="text.secondary">
              {editing
                ? preview.debtCount > 0
                  ? `LTV and DSCR use ${preview.debtCount} active loan${preview.debtCount === 1 ? '' : 's'} (${formatMoney(preview.totalDebt, currency)}).`
                  : 'No active debt on this property, so LTV and DSCR are not applicable.'
                : 'LTV and DSCR are calculated once debt is added in the Property Debt tab.'}{' '}
              The server recalculates all metrics on save.
            </Typography>
          </Paper>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialogOpen(false)} disabled={saving}>
            Cancel
          </Button>
          <Button variant="contained" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : editing ? 'Save Property' : 'Add Property'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(deleting)} onClose={() => setDeleting(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Delete property</DialogTitle>
        <DialogContent>
          {deleteError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {deleteError}
            </Alert>
          )}
          <DialogContentText>
            Delete <strong>{deleting?.name}</strong>? This cannot be undone.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleting(null)}>Cancel</Button>
          <Button color="error" variant="contained" onClick={handleDelete}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default PropertiesTab;
