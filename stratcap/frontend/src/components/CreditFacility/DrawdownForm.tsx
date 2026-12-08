import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Alert, Box, Button, Card, CardContent, InputAdornment, LinearProgress, TextField, Typography } from '@mui/material';
import { useFormik } from 'formik';
import { useSnackbar } from 'notistack';
import api from '../../services/api';
import { errorText, Figures, money, useFacility } from './creditShared';

const DrawdownForm: React.FC = () => {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const { enqueueSnackbar } = useSnackbar();
  const { facility, position, error } = useFacility(id);
  const back = () => navigate(`/credit-facilities/${id}`);

  const formik = useFormik({
    initialValues: { drawdownAmount: '', purpose: '', notes: '' },
    validate: (values) => {
      const errors: Partial<typeof values> = {};
      const amount = Number(values.drawdownAmount);
      if (!(amount > 0)) errors.drawdownAmount = 'Enter an amount above zero';
      else if (position && amount > Number(position.availableAmount)) {
        errors.drawdownAmount = `Only ${money(position.availableAmount)} is available`;
      }
      if (!values.purpose.trim()) errors.purpose = 'Purpose is required';
      return errors;
    },
    onSubmit: async (values, helpers) => {
      try {
        await api.post('/credit-facilities/drawdowns', {
          ...values,
          drawdownAmount: String(values.drawdownAmount),
          facilityId: Number(id),
        });
        enqueueSnackbar('Drawdown requested. It needs approval before it can be funded.', { variant: 'success' });
        back();
      } catch (e) {
        enqueueSnackbar(errorText(e), { variant: 'error' });
        helpers.setSubmitting(false);
      }
    },
  });

  if (error) return <Alert severity="error">{error}</Alert>;
  if (!facility || !position) return <LinearProgress />;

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
        Request Drawdown
      </Typography>
      <Typography color="textSecondary" sx={{ mb: 3 }}>
        {facility.facilityName} · {facility.lender}
      </Typography>

      <Figures
        items={[
          ['Commitment', money(position.totalCommitment)],
          ['Outstanding', money(position.outstandingBalance)],
          ['Available', money(position.availableAmount)],
        ]}
      />

      {facility.facilityStatus !== 'active' && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          This facility is {facility.facilityStatus}, so nothing can be drawn.
        </Alert>
      )}

      <Card>
        <CardContent>
          <Box component="form" onSubmit={formik.handleSubmit} noValidate display="flex" flexDirection="column" gap={2}>
            <TextField
              {...field('drawdownAmount', 'Amount')}
              type="number"
              required
              InputProps={{ startAdornment: <InputAdornment position="start">$</InputAdornment> }}
            />
            <TextField {...field('purpose', 'Purpose')} required />
            <TextField {...field('notes', 'Notes')} multiline rows={3} />
            <Box display="flex" justifyContent="flex-end" gap={2}>
              <Button onClick={back}>Cancel</Button>
              <Button type="submit" variant="contained" disabled={formik.isSubmitting || facility.facilityStatus !== 'active'}>
                Request Drawdown
              </Button>
            </Box>
          </Box>
        </CardContent>
      </Card>
    </Box>
  );
};

export default DrawdownForm;
