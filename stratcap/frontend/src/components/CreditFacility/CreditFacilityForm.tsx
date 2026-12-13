import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Card,
  CardContent,
  Typography,
  TextField,
  Button,
  MenuItem,
  InputAdornment,
  Divider,
} from '@mui/material';
import { useFormik } from 'formik';
import * as Yup from 'yup';
import { useSnackbar } from 'notistack';
import { creditFacilityAPI, fundAPI } from '../../services/api';
import { apiErrorMessage, asList, asRecord, percentToRate, rateToPercent, todayISO, toNumber } from '../../utils/apiData';

type FacilityType = 'revolving' | 'term_loan' | 'bridge' | 'subscription_line';
type SecurityType = 'subscription_commitments' | 'portfolio_assets' | 'hybrid' | 'unsecured';

interface CreditFacilityFormData {
  fundId: string;
  facilityName: string;
  facilityType: FacilityType;
  lender: string;
  totalCommitment: string;
  rateType: 'fixed' | 'floating';
  interestRate: string; // percent in the form, fraction in the API
  benchmarkRate: string;
  margin: string; // percent in the form, fraction in the API
  commitmentFeeRate: string;
  utilizationFeeRate: string;
  upfrontFeeRate: string;
  effectiveDate: string;
  maturityDate: string;
  borrowingBaseRequired: boolean;
  securityType: SecurityType;
  covenants: string;
  guarantors: string;
}

const FACILITY_TYPES: Array<{ value: FacilityType; label: string }> = [
  { value: 'subscription_line', label: 'Subscription Line' },
  { value: 'revolving', label: 'Revolving' },
  { value: 'term_loan', label: 'Term Loan' },
  { value: 'bridge', label: 'Bridge Loan' },
];

const SECURITY_TYPES: Array<{ value: SecurityType; label: string }> = [
  { value: 'subscription_commitments', label: 'Subscription commitments' },
  { value: 'portfolio_assets', label: 'Portfolio assets' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'unsecured', label: 'Unsecured' },
];

/** Security type defaults from the facility type (subscription lines are secured by commitments). */
const defaultSecurityFor = (type: FacilityType): SecurityType =>
  type === 'subscription_line' ? 'subscription_commitments' : type === 'revolving' ? 'hybrid' : 'portfolio_assets';

const percentField = (label: string, max = 100) =>
  Yup.string()
    .test('pct', `${label} must be between 0% and ${max}%`, (v) => {
      if (v === undefined || v === '') return true;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 && n <= max;
    });

const validationSchema = Yup.object({
  fundId: Yup.string().required('Fund is required'),
  facilityName: Yup.string().trim().required('Facility name is required'),
  facilityType: Yup.string().required('Facility type is required'),
  lender: Yup.string().trim().required('Lender is required'),
  totalCommitment: Yup.string()
    .required('Total commitment is required')
    .test('positive', 'Total commitment must be greater than 0', (v) => toNumber(v) > 0),
  rateType: Yup.string().required('Rate type is required'),
  interestRate: percentField('Interest rate', 50).required('Interest rate is required'),
  benchmarkRate: Yup.string().when('rateType', ([rateType], schema) =>
    rateType === 'floating' ? schema.required('Benchmark is required for a floating rate') : schema
  ),
  margin: percentField('Margin', 20),
  commitmentFeeRate: percentField('Commitment fee', 10),
  utilizationFeeRate: percentField('Utilization fee', 10),
  upfrontFeeRate: percentField('Upfront fee', 10),
  effectiveDate: Yup.string().required('Effective date is required'),
  maturityDate: Yup.string()
    .required('Maturity date is required')
    .test('after', 'Maturity must be after the effective date', function (value) {
      const { effectiveDate } = this.parent;
      return !value || !effectiveDate || new Date(value) > new Date(effectiveDate);
    }),
});

const dateOnly = (v: any) => (v ? String(v).split('T')[0] : '');

const CreditFacilityForm: React.FC = () => {
  const navigate = useNavigate();
  const { id } = useParams<{ id?: string }>();
  const { enqueueSnackbar } = useSnackbar();
  const [loading, setLoading] = useState(false);
  const [funds, setFunds] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const isEdit = Boolean(id);

  const formik = useFormik<CreditFacilityFormData>({
    initialValues: {
      fundId: '',
      facilityName: '',
      facilityType: 'subscription_line',
      lender: '',
      totalCommitment: '',
      rateType: 'floating',
      interestRate: '',
      benchmarkRate: 'SOFR',
      margin: '',
      commitmentFeeRate: '',
      utilizationFeeRate: '',
      upfrontFeeRate: '',
      effectiveDate: todayISO(),
      maturityDate: '',
      borrowingBaseRequired: true,
      securityType: 'subscription_commitments',
      covenants: '',
      guarantors: '',
    },
    validationSchema,
    onSubmit: async (values) => {
      setLoading(true);
      setError(null);
      // Rates are entered as percentages and stored as fractions, like fund rates.
      const optionalRate = (v: string) => (v === '' ? undefined : percentToRate(v));
      const payload: Record<string, any> = {
        fundId: Number(values.fundId),
        facilityName: values.facilityName.trim(),
        lender: values.lender.trim(),
        facilityType: values.facilityType,
        totalCommitment: String(toNumber(values.totalCommitment)),
        rateType: values.rateType,
        interestRate: percentToRate(values.interestRate),
        benchmarkRate: values.rateType === 'floating' ? values.benchmarkRate : undefined,
        margin: values.rateType === 'floating' ? optionalRate(values.margin) : undefined,
        commitmentFeeRate: optionalRate(values.commitmentFeeRate),
        utilizationFeeRate: optionalRate(values.utilizationFeeRate),
        effectiveDate: values.effectiveDate,
        maturityDate: values.maturityDate,
        borrowingBaseRequired: values.borrowingBaseRequired,
        securityInterest: { securityType: values.securityType },
        covenants: values.covenants.trim() ? { description: values.covenants.trim() } : {},
        guarantors: values.guarantors
          .split(',')
          .map((g) => g.trim())
          .filter(Boolean),
        keyTerms: values.upfrontFeeRate !== '' ? { upfrontFeeRate: percentToRate(values.upfrontFeeRate) } : {},
      };
      Object.keys(payload).forEach((k) => payload[k] === undefined && delete payload[k]);

      try {
        if (isEdit && id) {
          await creditFacilityAPI.update(Number(id), payload);
          enqueueSnackbar('Credit facility updated', { variant: 'success' });
        } else {
          await creditFacilityAPI.create(payload);
          enqueueSnackbar('Credit facility created', { variant: 'success' });
        }
        navigate('/credit-facilities');
      } catch (err) {
        const message = apiErrorMessage(err, 'Failed to save credit facility');
        setError(message);
        enqueueSnackbar(message, { variant: 'error' });
      } finally {
        setLoading(false);
      }
    },
  });

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((res) => setFunds(asList(res.data)))
      .catch((err) => setError(apiErrorMessage(err, 'Failed to load funds')));
  }, []);

  useEffect(() => {
    if (!isEdit || !id) return;
    setLoading(true);
    creditFacilityAPI
      .getById(Number(id))
      .then((res) => {
        const f: any = asRecord(res.data) || {};
        formik.setValues({
          fundId: f.fundId ? String(f.fundId) : '',
          facilityName: f.facilityName || '',
          facilityType: f.facilityType || 'subscription_line',
          lender: f.lender || '',
          totalCommitment: f.totalCommitment ? String(toNumber(f.totalCommitment)) : '',
          rateType: f.rateType || 'fixed',
          interestRate: rateToPercent(f.interestRate),
          benchmarkRate: f.benchmarkRate || 'SOFR',
          margin: rateToPercent(f.margin),
          commitmentFeeRate: rateToPercent(f.commitmentFeeRate),
          utilizationFeeRate: rateToPercent(f.utilizationFeeRate),
          upfrontFeeRate: rateToPercent(f.keyTerms?.upfrontFeeRate),
          effectiveDate: dateOnly(f.effectiveDate),
          maturityDate: dateOnly(f.maturityDate),
          borrowingBaseRequired: Boolean(f.borrowingBaseRequired),
          securityType: f.securityInterest?.securityType || defaultSecurityFor(f.facilityType || 'subscription_line'),
          covenants: f.covenants?.description || '',
          guarantors: Array.isArray(f.guarantors) ? f.guarantors.join(', ') : '',
        });
      })
      .catch((err) => setError(apiErrorMessage(err, 'Failed to load facility')))
      .finally(() => setLoading(false));
    // formik.setValues is stable for our purposes; reload only when the id changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, isEdit]);

  const fieldProps = (name: keyof CreditFacilityFormData) => ({
    name,
    value: formik.values[name] as any,
    onChange: formik.handleChange,
    onBlur: formik.handleBlur,
    error: Boolean(formik.touched[name] && formik.errors[name]),
    helperText: (formik.touched[name] && (formik.errors[name] as string)) || undefined,
    fullWidth: true,
  });

  const pct = { InputProps: { endAdornment: <InputAdornment position="end">%</InputAdornment> } };
  const currency = funds.find((f) => String(f.id) === formik.values.fundId)?.currency || 'USD';

  return (
    <Box>
      <Typography variant="h4" gutterBottom>
        {isEdit ? 'Edit Credit Facility' : 'New Credit Facility'}
      </Typography>
      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}

      <form onSubmit={formik.handleSubmit} noValidate>
        <Card>
          <CardContent>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 3 }}>
              <Box sx={{ gridColumn: '1 / -1' }}>
                <Typography variant="h6">Basic Information</Typography>
                <Divider />
              </Box>
              <TextField label="Facility Name" {...fieldProps('facilityName')} />
              <TextField label="Lender" {...fieldProps('lender')} />
              <TextField select label="Fund" {...fieldProps('fundId')}>
                {funds.length === 0 && <MenuItem value="" disabled>No funds available</MenuItem>}
                {funds.map((fund) => (
                  <MenuItem key={fund.id} value={String(fund.id)}>
                    {fund.name}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                select
                label="Facility Type"
                {...fieldProps('facilityType')}
                onChange={(e) => {
                  const type = e.target.value as FacilityType;
                  formik.setFieldValue('facilityType', type);
                  formik.setFieldValue('securityType', defaultSecurityFor(type));
                }}
              >
                {FACILITY_TYPES.map((t) => (
                  <MenuItem key={t.value} value={t.value}>{t.label}</MenuItem>
                ))}
              </TextField>
              <TextField select label="Security Type" {...fieldProps('securityType')}>
                {SECURITY_TYPES.map((t) => (
                  <MenuItem key={t.value} value={t.value}>{t.label}</MenuItem>
                ))}
              </TextField>
              <TextField
                select
                label="Borrowing Base Required"
                name="borrowingBaseRequired"
                value={formik.values.borrowingBaseRequired ? 'yes' : 'no'}
                onChange={(e) => formik.setFieldValue('borrowingBaseRequired', e.target.value === 'yes')}
                fullWidth
              >
                <MenuItem value="yes">Yes</MenuItem>
                <MenuItem value="no">No</MenuItem>
              </TextField>

              <Box sx={{ gridColumn: '1 / -1', mt: 2 }}>
                <Typography variant="h6">Financial Terms</Typography>
                <Divider />
              </Box>
              <TextField
                label="Total Commitment"
                type="number"
                {...fieldProps('totalCommitment')}
                InputProps={{ startAdornment: <InputAdornment position="start">{currency}</InputAdornment> }}
              />
              <TextField select label="Rate Type" {...fieldProps('rateType')}>
                <MenuItem value="fixed">Fixed</MenuItem>
                <MenuItem value="floating">Floating</MenuItem>
              </TextField>
              <TextField
                label={formik.values.rateType === 'floating' ? 'All-in Interest Rate (current)' : 'Interest Rate'}
                type="number"
                {...fieldProps('interestRate')}
                {...pct}
              />
              {formik.values.rateType === 'floating' && (
                <>
                  <TextField select label="Benchmark" {...fieldProps('benchmarkRate')}>
                    <MenuItem value="SOFR">SOFR</MenuItem>
                    <MenuItem value="EURIBOR">EURIBOR</MenuItem>
                    <MenuItem value="SONIA">SONIA</MenuItem>
                    <MenuItem value="PRIME">Prime</MenuItem>
                  </TextField>
                  <TextField label="Margin" type="number" {...fieldProps('margin')} {...pct} />
                </>
              )}
              <TextField label="Effective Date" type="date" InputLabelProps={{ shrink: true }} {...fieldProps('effectiveDate')} />
              <TextField label="Maturity Date" type="date" InputLabelProps={{ shrink: true }} {...fieldProps('maturityDate')} />

              <Box sx={{ gridColumn: '1 / -1', mt: 2 }}>
                <Typography variant="h6">Fees</Typography>
                <Divider />
              </Box>
              <TextField label="Commitment Fee (on unused)" type="number" {...fieldProps('commitmentFeeRate')} {...pct} />
              <TextField label="Utilization Fee" type="number" {...fieldProps('utilizationFeeRate')} {...pct} />
              <TextField
                label="Upfront Fee (once, on total commitment)"
                type="number"
                {...fieldProps('upfrontFeeRate')}
                {...pct}
              />

              <Box sx={{ gridColumn: '1 / -1', mt: 2 }}>
                <Typography variant="h6">Additional Information</Typography>
                <Divider />
              </Box>
              <TextField
                multiline
                rows={3}
                label="Covenants"
                placeholder="Financial or operational covenants…"
                {...fieldProps('covenants')}
                sx={{ gridColumn: '1 / -1' }}
              />
              <TextField
                label="Guarantors"
                placeholder="Comma-separated"
                {...fieldProps('guarantors')}
                sx={{ gridColumn: '1 / -1' }}
              />

              <Box sx={{ gridColumn: '1 / -1', display: 'flex', gap: 2, justifyContent: 'flex-end', mt: 2 }}>
                <Button variant="outlined" onClick={() => navigate('/credit-facilities')} disabled={loading}>
                  Cancel
                </Button>
                <Button type="submit" variant="contained" color="primary" disabled={loading}>
                  {loading ? 'Saving...' : isEdit ? 'Update Facility' : 'Create Facility'}
                </Button>
              </Box>
            </Box>
          </CardContent>
        </Card>
      </form>
    </Box>
  );
};

export default CreditFacilityForm;
