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
import { apiErrorMessage, asRecord, formatMoney, todayISO, toNumber } from '../../utils/apiData';

type PaydownType = 'scheduled' | 'voluntary' | 'mandatory' | 'prepayment';
type PaymentMethod = 'wire' | 'ach' | 'check' | 'internal_transfer';

const PaydownForm: React.FC = () => {
  const navigate = useNavigate();
  // The route is `:id/paydown`; older links used `:facilityId`.
  const { id, facilityId } = useParams<{ id?: string; facilityId?: string }>();
  const targetId = facilityId || id;
  const { enqueueSnackbar } = useSnackbar();

  const [facility, setFacility] = useState<any>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    paydownAmount: '',
    paymentDate: todayISO(),
    paydownType: 'voluntary' as PaydownType,
    paymentMethod: 'wire' as PaymentMethod,
    principalAmount: '',
    interestAmount: '',
    feesAmount: '',
    purpose: '',
  });

  useEffect(() => {
    if (!targetId) {
      setLoadError('No credit facility was specified.');
      return;
    }
    creditFacilityAPI
      .getById(targetId)
      .then((res) => setFacility(asRecord(res.data)))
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
  const outstanding = toNumber(facility.outstandingBalance);
  const amount = toNumber(form.paydownAmount);
  const hasSplit = form.principalAmount !== '' || form.interestAmount !== '' || form.feesAmount !== '';
  const splitTotal = toNumber(form.principalAmount) + toNumber(form.interestAmount) + toNumber(form.feesAmount);
  const principal = hasSplit ? toNumber(form.principalAmount) : amount;

  const errors: string[] = [];
  if (form.paydownAmount !== '' && amount <= 0) errors.push('Paydown amount must be greater than 0.');
  if (outstanding <= 0) errors.push('This facility has no outstanding balance to repay.');
  else if (principal > outstanding) errors.push(`Principal exceeds the outstanding balance (${formatMoney(outstanding, currency)}).`);
  if (hasSplit && Math.abs(splitTotal - amount) > 0.005) {
    errors.push(`Principal + interest + fees (${formatMoney(splitTotal, currency)}) must equal the paydown amount.`);
  }
  const canSubmit = amount > 0 && form.paymentDate && errors.length === 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    const money = (v: string) => (v === '' ? undefined : String(toNumber(v)));
    try {
      await api.post('/credit-facilities/paydowns', {
        facilityId: targetId,
        paydownAmount: String(amount),
        paymentDate: form.paymentDate,
        paydownType: form.paydownType,
        paymentMethod: form.paymentMethod,
        purpose: form.purpose.trim() || undefined,
        // Left empty, the backend allocates the payment between interest, fees and principal.
        principalAmount: hasSplit ? money(form.principalAmount) : undefined,
        interestAmount: hasSplit ? money(form.interestAmount) : undefined,
        feesAmount: hasSplit ? money(form.feesAmount) : undefined,
      });
      enqueueSnackbar('Paydown initiated', { variant: 'success' });
      navigate('/credit-facilities');
    } catch (err) {
      const message = apiErrorMessage(err, 'Failed to initiate paydown');
      setSubmitError(message);
      enqueueSnackbar(message, { variant: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  const moneyAdornment = { startAdornment: <InputAdornment position="start">{currency}</InputAdornment> };

  return (
    <Box>
      <Typography variant="h4" gutterBottom>Make Paydown</Typography>
      <Typography variant="subtitle1" color="text.secondary" gutterBottom>
        {facility.facilityName} — {facility.lender}
      </Typography>

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' }, gap: 2 }}>
            <Box>
              <Typography variant="body2" color="text.secondary">Outstanding Balance</Typography>
              <Typography variant="h6">{formatMoney(outstanding, currency)}</Typography>
            </Box>
            <Box>
              <Typography variant="body2" color="text.secondary">Available</Typography>
              <Typography variant="h6">{formatMoney(facility.availableAmount, currency)}</Typography>
            </Box>
            <Box>
              <Typography variant="body2" color="text.secondary">Balance after Paydown</Typography>
              <Typography variant="h6">{formatMoney(Math.max(outstanding - principal, 0), currency)}</Typography>
            </Box>
          </Box>
        </CardContent>
      </Card>

      <form onSubmit={handleSubmit} noValidate>
        <Card>
          <CardContent>
            <Typography variant="h6">Paydown Details</Typography>
            <Divider sx={{ mb: 2 }} />
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 3 }}>
              <TextField
                label="Paydown Amount"
                type="number"
                required
                value={form.paydownAmount}
                onChange={set('paydownAmount')}
                InputProps={moneyAdornment}
              />
              <TextField
                label="Payment Date"
                type="date"
                required
                InputLabelProps={{ shrink: true }}
                value={form.paymentDate}
                onChange={set('paymentDate')}
              />
              <TextField select label="Paydown Type" value={form.paydownType} onChange={set('paydownType')}>
                <MenuItem value="voluntary">Voluntary</MenuItem>
                <MenuItem value="scheduled">Scheduled</MenuItem>
                <MenuItem value="mandatory">Mandatory</MenuItem>
                <MenuItem value="prepayment">Prepayment</MenuItem>
              </TextField>
              <TextField select label="Payment Method" value={form.paymentMethod} onChange={set('paymentMethod')}>
                <MenuItem value="wire">Wire</MenuItem>
                <MenuItem value="ach">ACH</MenuItem>
                <MenuItem value="check">Check</MenuItem>
                <MenuItem value="internal_transfer">Internal Transfer</MenuItem>
              </TextField>

              <Box sx={{ gridColumn: '1 / -1' }}>
                <Typography variant="subtitle2">Allocation (optional)</Typography>
                <Typography variant="body2" color="text.secondary">
                  Leave blank to let the system allocate the payment to interest, fees and principal.
                </Typography>
              </Box>
              <TextField label="Principal" type="number" value={form.principalAmount} onChange={set('principalAmount')} InputProps={moneyAdornment} />
              <TextField label="Interest" type="number" value={form.interestAmount} onChange={set('interestAmount')} InputProps={moneyAdornment} />
              <TextField label="Fees" type="number" value={form.feesAmount} onChange={set('feesAmount')} InputProps={moneyAdornment} />
              <TextField
                label="Purpose / Notes"
                multiline
                rows={3}
                value={form.purpose}
                onChange={set('purpose')}
                sx={{ gridColumn: '1 / -1' }}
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
                {submitting ? 'Processing...' : 'Submit Paydown'}
              </Button>
            </Box>
          </CardContent>
        </Card>
      </form>
    </Box>
  );
};

export default PaydownForm;
