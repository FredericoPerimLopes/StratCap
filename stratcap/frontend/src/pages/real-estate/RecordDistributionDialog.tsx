import React, { useEffect, useState } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  MenuItem,
  TextField,
} from '@mui/material';
import {
  RE_DISTRIBUTION_CATEGORIES,
  RealEstateDistributionCategory,
  RealEstateDistributionPayload,
  RealEstateDistributionResult,
  realEstateAPI,
} from '../../services/api';
import { apiErrorMessage, asRecord, toNumber, todayISO } from '../../utils/apiData';

export const DISTRIBUTION_CATEGORY_LABELS: Record<RealEstateDistributionCategory, string> = {
  operating_income: 'Operating Income (NOI cash flow)',
  refinancing_proceeds: 'Refinancing Proceeds',
  return_of_capital: 'Return of Capital',
  disposition_gain: 'Disposition Gain (sale proceeds)',
};

interface PropertyOption {
  id: number;
  name?: string;
}

interface Props {
  open: boolean;
  fundId: number;
  currency: string;
  properties: PropertyOption[];
  onClose: () => void;
  onRecorded: (result: RealEstateDistributionResult) => void;
}

const emptyForm = () => ({
  eventNumber: '',
  eventDate: todayISO(),
  distributionCategory: 'operating_income' as RealEstateDistributionCategory,
  totalDistributionAmount: '',
  propertyId: '',
  description: '',
  notes: '',
});

/** GP dialog that records a real estate distribution event, categorised for LP tax and ILPA reporting. */
const RecordDistributionDialog: React.FC<Props> = ({ open, fundId, currency, properties, onClose, onRecorded }) => {
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setForm(emptyForm());
      setError(null);
    }
  }, [open]);

  const submit = async () => {
    if (!form.eventNumber.trim()) return setError('Event number is required');
    if (!form.eventDate) return setError('Event date is required');
    if (!(toNumber(form.totalDistributionAmount) > 0)) return setError('Distribution amount must be greater than zero');
    const payload: RealEstateDistributionPayload = {
      eventNumber: form.eventNumber.trim(),
      eventDate: form.eventDate,
      distributionCategory: form.distributionCategory,
      totalDistributionAmount: form.totalDistributionAmount.trim(),
    };
    if (form.propertyId) payload.propertyId = Number(form.propertyId);
    if (form.description.trim()) payload.description = form.description.trim();
    if (form.notes.trim()) payload.notes = form.notes.trim();
    setBusy(true);
    setError(null);
    try {
      const res = await realEstateAPI.createDistribution(fundId, payload);
      onRecorded(asRecord<RealEstateDistributionResult>(res.data) ?? { ...payload });
    } catch (err) {
      setError(apiErrorMessage(err, 'Distribution was not recorded'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={() => !busy && onClose()} maxWidth="sm" fullWidth>
      <DialogTitle>Record RE Distribution</DialogTitle>
      <DialogContent dividers>
        <DialogContentText sx={{ mb: 2 }}>
          Creates a distribution event for this fund. The category drives LP tax character (operating income vs. return of
          capital vs. gain) on capital account statements and K-1s.
        </DialogContentText>
        {error && (
          <Alert severity="error" sx={{ mb: 2 }} role="alert">
            <AlertTitle>Distribution not recorded</AlertTitle>
            {error}
          </Alert>
        )}
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)' }, gap: 2 }}>
          <TextField
            size="small"
            label="Event Number *"
            placeholder="RE-DIST-001"
            value={form.eventNumber}
            onChange={(e) => setForm({ ...form, eventNumber: e.target.value })}
          />
          <TextField
            size="small"
            type="date"
            label="Event Date *"
            InputLabelProps={{ shrink: true }}
            value={form.eventDate}
            onChange={(e) => setForm({ ...form, eventDate: e.target.value })}
          />
          <TextField
            select
            size="small"
            label="Distribution Category *"
            value={form.distributionCategory}
            onChange={(e) => setForm({ ...form, distributionCategory: e.target.value as RealEstateDistributionCategory })}
            sx={{ gridColumn: { sm: 'span 2' } }}
          >
            {RE_DISTRIBUTION_CATEGORIES.map((c) => (
              <MenuItem key={c} value={c}>
                {DISTRIBUTION_CATEGORY_LABELS[c]}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            size="small"
            type="number"
            label={`Total Distribution (${currency}) *`}
            value={form.totalDistributionAmount}
            onChange={(e) => setForm({ ...form, totalDistributionAmount: e.target.value })}
          />
          <TextField
            select
            size="small"
            label="Property (optional)"
            value={form.propertyId}
            onChange={(e) => setForm({ ...form, propertyId: e.target.value })}
          >
            <MenuItem value="">Fund level (no property)</MenuItem>
            {properties.map((p) => (
              <MenuItem key={p.id} value={String(p.id)}>
                {p.name || `Property #${p.id}`}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            size="small"
            label="Description"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            sx={{ gridColumn: { sm: 'span 2' } }}
          />
          <TextField
            size="small"
            label="Notes"
            multiline
            minRows={2}
            value={form.notes}
            onChange={(e) => setForm({ ...form, notes: e.target.value })}
            sx={{ gridColumn: { sm: 'span 2' } }}
          />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" onClick={submit} disabled={busy}>
          {busy ? 'Recording…' : 'Record Distribution'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default RecordDistributionDialog;
