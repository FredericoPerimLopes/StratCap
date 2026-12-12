import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  Divider,
  InputAdornment,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import { useSnackbar } from 'notistack';
import api, { creditFacilityAPI } from '../../services/api';
import { apiErrorMessage, asRecord, formatMoney, percentToRate, rateToPercent, todayISO, toNumber } from '../../utils/apiData';

type Priority = 'low' | 'medium' | 'high' | 'urgent';

const DrawdownForm: React.FC = () => {
  const navigate = useNavigate();
  // The route is `:id/drawdown`; older links used `:facilityId`.
  const { id, facilityId } = useParams<{ id?: string; facilityId?: string }>();
  const targetId = facilityId || id;
  const { enqueueSnackbar } = useSnackbar();

  const [facility, setFacility] = useState<any>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    drawdownAmount: '',
    requestedFundingDate: todayISO(),
    maturityDate: '',
    interestRate: '',
    priority: 'medium' as Priority,
    purpose: '',
  });

  useEffect(() => {
    if (!targetId) {
      setLoadError('No credit facility was specified.');
      return;
    }
    creditFacilityAPI
      .getById(targetId)
      .then((res) => {
        const f: any = asRecord(res.data);
        setFacility(f);
        setForm((prev) => ({
          ...prev,
          interestRate: prev.interestRate || rateToPercent(f?.interestRate),
          maturityDate: prev.maturityDate || (f?.maturityDate ? String(f.maturityDate).split('T')[0] : ''),
        }));
      })
      .catch((err) => setLoadError(apiErrorMessage(err, 'Failed to load credit facility')));
  }, [targetId]);

  const set = (field: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((prev) => ({ ...prev, [field]: e.target.value }));

  if (loadError) {
    return (
      <Box>
        <Alert severity="error" sx={{ mb: 2 }}>{loadError}</Alert>
        <Button variant="outlined" onClick={() => navigate('/credit-facilities')}>Back to Credit Facilities</Button>
      </Box>
    );
  }
  if (!facility) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
        <CircularProgress />
      </Box>
    );
  }

  const currency = facility.fund?.currency || 'USD';
  const available = toNumber(facility.availableAmount);
  const outstanding = toNumber(facility.outstandingBalance);
  const commitment = toNumber(facility.totalCommitment);
  const amount = toNumber(form.drawdownAmount);

  const errors: string[] = [];
  if (form.drawdownAmount !== '' && amount <= 0) errors.push('Drawdown amount must be greater than 0.');
  if (amount > available) errors.push(`Drawdown exceeds the available amount (${formatMoney(available, currency)}).`);
  if (form.purpose && form.purpose.trim().length < 10) errors.push('Purpose must be at least 10 characters.');
  if (facility.facilityStatus && facility.facilityStatus !== 'active') {
    errors.push(`The facility is ${facility.facilityStatus}; drawdowns need an active facility.`);
  }
  const canSubmit = amount > 0 && form.purpose.trim().length >= 10 && form.requestedFundingDate && errors.length === 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await api.post('/credit-facilities/drawdowns', {
        facilityId: targetId,
        drawdownAmount: String(amount),
        purpose: form.purpose.trim(),
        priority: form.priority,
        requestedFundingDate: form.requestedFundingDate,
        interestRate: form.interestRate !== '' ? percentToRate(form.interestRate) : undefined,
        maturityDate: form.maturityDate || undefined,
      });
      enqueueSnackbar('Drawdown request submitted for approval', { variant: 'success' });
      navigate('/credit-facilities');
    } catch (err) {
      const message = apiErrorMessage(err, 'Failed to submit drawdown request');
      setSubmitError(message);
      enqueueSnackbar(message, { variant: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Box>
      <Typography variant="h4" gutterBottom>Request Drawdown</Typography>
      <Typography variant="subtitle1" color="text.secondary" gutterBottom>
        {facility.facilityName} — {facility.lender}
      </Typography>

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' }, gap: 2 }}>
            <Box>
              <Typography variant="body2" color="text.secondary">Total Commitment</Typography>
              <Typography variant="h6">{formatMoney(commitment, currency)}</Typography>
            </Box>
            <Box>
              <Typography variant="body2" color="text.secondary">Outstanding</Typography>
              <Typography variant="h6">{formatMoney(outstanding, currency)}</Typography>
            </Box>
            <Box>
              <Typography variant="body2" color="text.secondary">Available</Typography>
              <Typography variant="h6" color="success.main">{formatMoney(available, currency)}</Typography>
            </Box>
          </Box>
        </CardContent>
      </Card>

      <form onSubmit={handleSubmit} noValidate>
        <Card>
          <CardContent>
            <Typography variant="h6">Drawdown Details</Typography>
            <Divider sx={{ mb: 2 }} />
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 3 }}>
              <TextField
                label="Drawdown Amount"
                type="number"
                required
                value={form.drawdownAmount}
                onChange={set('drawdownAmount')}
                InputProps={{ startAdornment: <InputAdornment position="start">{currency}</InputAdornment> }}
                helperText={amount > 0 && commitment > 0 ? `Utilization after drawdown: ${(((outstanding + amount) / commitment) * 100).toFixed(1)}%` : ' '}
              />
              <TextField select label="Priority" value={form.priority} onChange={set('priority')}>
                <MenuItem value="low">Low</MenuItem>
                <MenuItem value="medium">Medium</MenuItem>
                <MenuItem value="high">High</MenuItem>
                <MenuItem value="urgent">Urgent</MenuItem>
              </TextField>
              <TextField
                label="Requested Funding Date"
                type="date"
                required
                InputLabelProps={{ shrink: true }}
                value={form.requestedFundingDate}
                onChange={set('requestedFundingDate')}
              />
              <TextField
                label="Maturity Date"
                type="date"
                InputLabelProps={{ shrink: true }}
                value={form.maturityDate}
                onChange={set('maturityDate')}
              />
              <TextField
                label="Interest Rate"
                type="number"
                value={form.interestRate}
                onChange={set('interestRate')}
                InputProps={{ endAdornment: <InputAdornment position="end">%</InputAdornment> }}
                helperText="Defaults to the facility rate"
              />
              <TextField
                label="Purpose"
                required
                multiline
                rows={3}
                value={form.purpose}
                onChange={set('purpose')}
                sx={{ gridColumn: '1 / -1' }}
                helperText="At least 10 characters"
              />
            </Box>

            {errors.length > 0 && (
              <Alert severity="warning" sx={{ mt: 2 }}>
                {errors.map((msg) => <div key={msg}>{msg}</div>)}
              </Alert>
            )}
            {submitError && <Alert severity="error" sx={{ mt: 2 }}>{submitError}</Alert>}

            <Box sx={{ display: 'flex', gap: 2, justifyContent: 'flex-end', mt: 3 }}>
              <Button variant="outlined" onClick={() => navigate('/credit-facilities')} disabled={submitting}>
                Cancel
              </Button>
              <Button type="submit" variant="contained" disabled={submitting || !canSubmit}>
                {submitting ? 'Submitting...' : 'Submit Drawdown Request'}
              </Button>
            </Box>
          </CardContent>
        </Card>
      </form>
    </Box>
  );
};

export default DrawdownForm;
