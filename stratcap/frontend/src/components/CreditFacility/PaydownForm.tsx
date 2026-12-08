import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Alert, Box, Button, Card, CardContent, InputAdornment, LinearProgress, MenuItem, TextField, Typography,
} from '@mui/material';
import { useFormik } from 'formik';
import { useSnackbar } from 'notistack';
import api from '../../services/api';
import { errorText, Figures, formatDay, money, Position, today, useFacility } from './creditShared';

const METHODS = [['wire', 'Wire'], ['ach', 'ACH'], ['check', 'Check'], ['internal_transfer', 'Internal transfer']];
const TYPES = [['voluntary', 'Voluntary'], ['scheduled', 'Scheduled'], ['mandatory', 'Mandatory']];

const PaydownForm: React.FC = () => {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const { enqueueSnackbar } = useSnackbar();
  const { facility, error } = useFacility(id);
  const [owed, setOwed] = useState<Position>();
  const [preview, setPreview] = useState<Position>();
  const [previewError, setPreviewError] = useState('');
  const back = () => navigate(`/credit-facilities/${id}`);

  const formik = useFormik({
    initialValues: { paydownAmount: '', paymentDate: today(), paymentMethod: 'wire', paydownType: 'voluntary', purpose: '' },
    validate: (values) => {
      const errors: Partial<typeof values> = {};
      if (!(Number(values.paydownAmount) > 0)) errors.paydownAmount = 'Enter an amount above zero';
      if (!values.paymentDate) errors.paymentDate = 'Payment date is required';
      return errors;
    },
    onSubmit: async (values, helpers) => {
      try {
        await api.post('/credit-facilities/paydowns', {
          ...values,
          paydownAmount: String(values.paydownAmount),
          facilityId: Number(id),
        });
        enqueueSnackbar('Paydown recorded. Process it once the money has moved.', { variant: 'success' });
        back();
      } catch (e) {
        enqueueSnackbar(errorText(e), { variant: 'error' });
        helpers.setSubmitting(false);
      }
    },
  });

  const { paymentDate, paydownAmount } = formik.values;

  // The server works out what is owed on the payment date and how an amount would be applied.
  useEffect(() => {
    if (!paymentDate) return undefined;
    let stale = false;
    const timer = setTimeout(async () => {
      const url = `/credit-facilities/${id}/position`;
      try {
        const base = await api.get(url, { params: { asOf: paymentDate } });
        if (stale) return;
        setOwed(base.data.data);
        setPreview(undefined);
        setPreviewError('');
        if (Number(paydownAmount) > 0) {
          const split = await api.get(url, { params: { asOf: paymentDate, amount: String(paydownAmount) } });
          if (!stale) setPreview(split.data.data);
        }
      } catch (e) {
        if (!stale) setPreviewError(errorText(e));
      }
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [id, paymentDate, paydownAmount]);

  if (error) return <Alert severity="error">{error}</Alert>;
  if (!facility || !owed) return previewError ? <Alert severity="error">{previewError}</Alert> : <LinearProgress />;

  const field = (name: keyof typeof formik.values, label: string) => ({
    id: name,
    label,
    fullWidth: true,
    ...formik.getFieldProps(name),
    error: Boolean(formik.touched[name] && formik.errors[name]),
    helperText: formik.touched[name] ? formik.errors[name] : undefined,
  });

  return (
    <Box>
      <Typography variant="h4" component="h1" sx={{ mb: 1 }}>
        Make a Payment
      </Typography>
      <Typography color="textSecondary" sx={{ mb: 3 }}>
        {facility.facilityName} · {facility.lender} · owed as of {formatDay(owed.asOf)}
      </Typography>

      <Figures
        items={[
          ['Fees due', money(owed.feesDue)],
          ['Interest due', money(owed.interestDue)],
          ['Principal', money(owed.outstandingBalance)],
          ['Total owed', money(owed.totalOwed)],
        ]}
      />

      <Card>
        <CardContent>
          <Box component="form" onSubmit={formik.handleSubmit} noValidate display="flex" flexDirection="column" gap={2}>
            <TextField
              {...field('paymentDate', 'Payment date')}
              type="date"
              required
              InputLabelProps={{ shrink: true }}
              inputProps={{ min: (owed.lastActivityDate || facility.effectiveDate).slice(0, 10) }}
            />
            <Box display="flex" gap={2} alignItems="flex-start">
              <TextField
                {...field('paydownAmount', 'Amount')}
                type="number"
                required
                InputProps={{ startAdornment: <InputAdornment position="start">$</InputAdornment> }}
              />
              <Button
                sx={{ whiteSpace: 'nowrap', mt: 1 }}
                onClick={() => formik.setFieldValue('paydownAmount', owed.totalOwed)}
              >
                Pay in full
              </Button>
            </Box>

            {previewError && <Alert severity="error">{previewError}</Alert>}
            {preview?.allocation && (
              <Alert severity="info">
                Applied as fees {money(preview.allocation.fees)}, interest {money(preview.allocation.interest)}, principal{' '}
                {money(preview.allocation.principal)}.
              </Alert>
            )}

            <TextField {...field('paymentMethod', 'Payment method')} select>
              {METHODS.map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
            </TextField>
            <TextField {...field('paydownType', 'Payment type')} select>
              {TYPES.map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
            </TextField>
            <TextField {...field('purpose', 'Purpose')} />

            <Box display="flex" justifyContent="flex-end" gap={2}>
              <Button onClick={back}>Cancel</Button>
              <Button type="submit" variant="contained" disabled={formik.isSubmitting || Boolean(previewError)}>
                Record Payment
              </Button>
            </Box>
          </Box>
        </CardContent>
      </Card>
    </Box>
  );
};

export default PaydownForm;
