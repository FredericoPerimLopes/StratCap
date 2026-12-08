import React, { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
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
import { Decimal } from 'decimal.js';
import api from '../../services/api';
import { percentToFraction, fractionToPercent } from '../../utils/rates';

type FacilityType = 'subscription_line' | 'revolving' | 'term_loan' | 'bridge';
type SecurityType = 'subscription_commitments' | 'portfolio_assets' | 'hybrid' | 'unsecured';

// Rates are typed in percent and sent to the API as fractions (6.5 -> 0.065).
interface CreditFacilityFormData {
  fundId: string;
  facilityName: string;
  facilityType: FacilityType;
  lender: string;
  totalCommitment: string;
  effectiveDate: string;
  maturityDate: string;
  rateType: 'fixed' | 'floating';
  interestRate: string; // fixed rate, percent
  benchmarkRate: string; // benchmark name, floating only
  benchmarkFixing: string; // current benchmark rate, percent, floating only
  margin: string; // percent, floating only
  commitmentFeeRate: string;
  utilizationFeeRate: string;
  upfrontFeeRate: string;
  securityType: SecurityType;
  covenants: string;
  guarantors: string;
  description: string;
}

const DEFAULT_SECURITY: Record<FacilityType, SecurityType> = {
  subscription_line: 'subscription_commitments',
  revolving: 'portfolio_assets',
  term_loan: 'portfolio_assets',
  bridge: 'subscription_commitments',
};

const percent = (label: string) =>
  Yup.number().typeError(`${label} must be a number`).min(0, `${label} cannot be negative`).max(100, `${label} cannot exceed 100%`);

const validationSchema = Yup.object({
  fundId: Yup.string().required('Fund is required'),
  facilityName: Yup.string().required('Facility name is required'),
  lender: Yup.string().required('Lender is required'),
  totalCommitment: Yup.number().typeError('Commitment must be a number').required('Commitment is required').positive('Commitment must be positive'),
  effectiveDate: Yup.string().required('Effective date is required'),
  maturityDate: Yup.string()
    .required('Maturity date is required')
    .test('after', 'Maturity date must be after the effective date', function (value) {
      return !value || !this.parent.effectiveDate || value > this.parent.effectiveDate;
    }),
  interestRate: percent('Interest rate').when('rateType', { is: 'fixed', then: (s) => s.required('Interest rate is required') }),
  benchmarkRate: Yup.string().when('rateType', { is: 'floating', then: (s) => s.required('Benchmark is required') }),
  benchmarkFixing: percent('Benchmark rate').when('rateType', { is: 'floating', then: (s) => s.required('Current benchmark rate is required') }),
  margin: percent('Margin').when('rateType', { is: 'floating', then: (s) => s.required('Margin is required') }),
  commitmentFeeRate: percent('Commitment fee'),
  utilizationFeeRate: percent('Utilization fee'),
  upfrontFeeRate: percent('Upfront fee'),
});

const sum = (a: string, b: string): string => {
  try {
    return new Decimal(a || 0).plus(b || 0).toFixed();
  } catch {
    return '';
  }
};

const money = (value: string): string => {
  try {
    return new Decimal(value || 0).toNumber().toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  } catch {
    return '';
  }
};

const toPercent = (fraction?: string | null): string => (fraction ? fractionToPercent(fraction) : '');
// Formik stores type="number" inputs as numbers, so convert through String.
const toFraction = (value: string | number): string | undefined =>
  value === '' || value === null || value === undefined ? undefined : percentToFraction(String(value));

const CreditFacilityForm: React.FC = () => {
  const navigate = useNavigate();
  const { id } = useParams<{ id?: string }>();
  const { enqueueSnackbar } = useSnackbar();
  const [loading, setLoading] = useState(false);
  const [funds, setFunds] = useState<any[]>([]);
  // As loaded, for edit: the commitment and the upfront fees already charged.
  const [stored, setStored] = useState<{ commitment: string; charged: string } | null>(null);
  const isEdit = !!id;

  const formik = useFormik<CreditFacilityFormData>({
    initialValues: {
      fundId: '',
      facilityName: '',
      facilityType: 'subscription_line',
      lender: '',
      totalCommitment: '',
      effectiveDate: '',
      maturityDate: '',
      rateType: 'floating',
      interestRate: '',
      benchmarkRate: 'SOFR',
      benchmarkFixing: '',
      margin: '',
      commitmentFeeRate: '',
      utilizationFeeRate: '',
      upfrontFeeRate: '',
      securityType: 'subscription_commitments',
      covenants: '',
      guarantors: '',
      description: '',
    },
    validationSchema,
    onSubmit: async (values) => {
      const floating = values.rateType === 'floating';
      const terms = {
        facilityName: values.facilityName,
        facilityType: values.facilityType,
        lender: values.lender,
        totalCommitment: values.totalCommitment,
        effectiveDate: values.effectiveDate,
        maturityDate: values.maturityDate,
        rateType: values.rateType,
        // A floating facility stores its current all-in rate: benchmark fixing plus margin.
        interestRate: toFraction(floating ? sum(values.benchmarkFixing, values.margin) : values.interestRate),
        benchmarkRate: floating ? values.benchmarkRate : undefined,
        margin: floating ? toFraction(values.margin) : undefined,
        commitmentFeeRate: toFraction(values.commitmentFeeRate),
        utilizationFeeRate: toFraction(values.utilizationFeeRate),
        upfrontFeeRate: toFraction(values.upfrontFeeRate),
        securityInterest: { type: values.securityType },
        covenants: values.covenants ? { notes: values.covenants } : {},
        guarantors: values.guarantors.split(',').map((g) => g.trim()).filter(Boolean),
        keyTerms: values.description ? { description: values.description } : {},
      };

      try {
        setLoading(true);
        if (isEdit) {
          await api.put(`/credit-facilities/${id}`, terms);
          enqueueSnackbar('Credit facility updated', { variant: 'success' });
        } else {
          await api.post('/credit-facilities', { ...terms, fundId: Number(values.fundId) });
          enqueueSnackbar('Credit facility created', { variant: 'success' });
        }
        navigate('/credit-facilities');
      } catch (error) {
        enqueueSnackbar((error as Error).message || 'Failed to save credit facility', { variant: 'error' });
      } finally {
        setLoading(false);
      }
    },
  });

  useEffect(() => {
    const load = async () => {
      try {
        const response = await api.get('/funds');
        setFunds(response.data.data || []);
      } catch {
        enqueueSnackbar('Failed to load funds', { variant: 'error' });
      }
      if (!isEdit) return;
      try {
        setLoading(true);
        const response = await api.get(`/credit-facilities/${id}`);
        const f = response.data.data;
        const floating = f.rateType === 'floating';
        const margin = toPercent(f.margin);
        setStored({
          commitment: f.totalCommitment,
          charged: (f.upfrontFees || []).reduce((total: Decimal, c: any) => total.plus(c.amount), new Decimal(0)).toFixed(2),
        });
        formik.setValues({
          fundId: String(f.fundId),
          facilityName: f.facilityName,
          facilityType: f.facilityType,
          lender: f.lender,
          totalCommitment: new Decimal(f.totalCommitment).toFixed(),
          effectiveDate: String(f.effectiveDate).slice(0, 10),
          maturityDate: String(f.maturityDate).slice(0, 10),
          rateType: f.rateType,
          interestRate: floating ? '' : toPercent(f.interestRate),
          benchmarkRate: f.benchmarkRate || 'SOFR',
          // The fixing is not stored; it is the all-in rate less the margin.
          benchmarkFixing: floating ? sum(toPercent(f.interestRate), margin ? `-${margin}` : '0') : '',
          margin: floating ? margin : '',
          commitmentFeeRate: toPercent(f.commitmentFeeRate),
          utilizationFeeRate: toPercent(f.utilizationFeeRate),
          upfrontFeeRate: toPercent(f.upfrontFeeRate),
          securityType: f.securityInterest?.type || DEFAULT_SECURITY[f.facilityType as FacilityType],
          covenants: f.covenants?.notes || '',
          guarantors: (f.guarantors || []).join(', '),
          description: f.keyTerms?.description || '',
        });
      } catch {
        enqueueSnackbar('Failed to load facility details', { variant: 'error' });
      } finally {
        setLoading(false);
      }
    };
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const field = (name: keyof CreditFacilityFormData) => ({
    id: name,
    name,
    value: formik.values[name],
    onChange: formik.handleChange,
    onBlur: formik.handleBlur,
    error: formik.touched[name] && Boolean(formik.errors[name]),
    helperText: formik.touched[name] && formik.errors[name],
    fullWidth: true,
  });
  const percentAdornment = { endAdornment: <InputAdornment position="end">%</InputAdornment> };
  const floating = formik.values.rateType === 'floating';
  const allIn = sum(formik.values.benchmarkFixing, formik.values.margin);
  // New facility: the fee on the whole commitment. Edit: the fee on an increase, if any.
  const upfrontFeeHint = (() => {
    try {
      const rate = new Decimal(formik.values.upfrontFeeRate || 0).div(100);
      const commitment = new Decimal(formik.values.totalCommitment || 0);
      if (!stored) return `Charged once on the commitment at close: ${money(commitment.times(rate).toFixed(2))}`;
      const increase = commitment.minus(stored.commitment);
      const next = increase.greaterThan(0) ? ` Saving charges ${money(increase.times(rate).toFixed(2))} on the increase.` : '';
      return `Charged so far: ${money(stored.charged)}. An increase in commitment is charged on the increase only.${next}`;
    } catch {
      return '';
    }
  })();

  const section = (title: string) => (
    <Box>
      <Typography variant="h6" gutterBottom sx={{ mt: 2 }}>{title}</Typography>
      <Divider sx={{ mb: 2 }} />
    </Box>
  );

  return (
    <Box>
      <Typography variant="h4" gutterBottom>
        {isEdit ? 'Edit Credit Facility' : 'New Credit Facility'}
      </Typography>

      <form onSubmit={formik.handleSubmit} noValidate>
        <Card>
          <CardContent>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              {section('Basic Information')}

              <TextField {...field('fundId')} select label="Fund" disabled={isEdit}
                helperText={(formik.touched.fundId && formik.errors.fundId) || (isEdit ? 'A facility stays with its fund' : '')}>
                {funds.map((fund) => (
                  <MenuItem key={fund.id} value={String(fund.id)}>{fund.name}</MenuItem>
                ))}
              </TextField>

              <TextField {...field('facilityName')} label="Facility Name" />

              <TextField {...field('facilityType')} select label="Facility Type"
                onChange={(e) => {
                  formik.handleChange(e);
                  formik.setFieldValue('securityType', DEFAULT_SECURITY[e.target.value as FacilityType]);
                }}>
                <MenuItem value="subscription_line">Subscription Line</MenuItem>
                <MenuItem value="revolving">Revolving</MenuItem>
                <MenuItem value="term_loan">Term Loan</MenuItem>
                <MenuItem value="bridge">Bridge</MenuItem>
              </TextField>

              <TextField {...field('lender')} label="Lender" />

              {section('Commitment and Term')}

              <TextField {...field('totalCommitment')} label="Total Commitment" type="number"
                InputProps={{ startAdornment: <InputAdornment position="start">$</InputAdornment> }} />

              <Box sx={{ display: 'flex', gap: 2 }}>
                <TextField {...field('effectiveDate')} label="Effective Date" type="date" InputLabelProps={{ shrink: true }} />
                <TextField {...field('maturityDate')} label="Maturity Date" type="date" InputLabelProps={{ shrink: true }} />
              </Box>

              {section('Interest')}

              <TextField {...field('rateType')} select label="Rate Type">
                <MenuItem value="floating">Floating</MenuItem>
                <MenuItem value="fixed">Fixed</MenuItem>
              </TextField>

              {floating ? (
                <>
                  <TextField {...field('benchmarkRate')} select label="Benchmark">
                    <MenuItem value="SOFR">SOFR</MenuItem>
                    <MenuItem value="EURIBOR">EURIBOR</MenuItem>
                    <MenuItem value="SONIA">SONIA</MenuItem>
                    <MenuItem value="PRIME">Prime</MenuItem>
                  </TextField>
                  <Box sx={{ display: 'flex', gap: 2 }}>
                    <TextField {...field('benchmarkFixing')} label="Current Benchmark Rate" type="number" InputProps={percentAdornment} />
                    <TextField {...field('margin')} label="Margin" type="number" InputProps={percentAdornment} />
                  </Box>
                  <Typography variant="body2" color="text.secondary">
                    All-in rate: {allIn ? `${allIn}%` : '—'}
                  </Typography>
                </>
              ) : (
                <TextField {...field('interestRate')} label="Interest Rate" type="number" InputProps={percentAdornment} />
              )}

              {section('Fees')}

              <TextField {...field('commitmentFeeRate')} label="Commitment Fee (on unused amount)" type="number" InputProps={percentAdornment} />
              <TextField {...field('utilizationFeeRate')} label="Utilization Fee (on drawn amount)" type="number" InputProps={percentAdornment} />
              <TextField {...field('upfrontFeeRate')} label="Upfront Fee" type="number" InputProps={percentAdornment}
                helperText={(formik.touched.upfrontFeeRate && formik.errors.upfrontFeeRate) || upfrontFeeHint} />

              {section('Security and Terms')}

              <TextField {...field('securityType')} select label="Security">
                <MenuItem value="subscription_commitments">Investors&apos; unfunded commitments</MenuItem>
                <MenuItem value="portfolio_assets">Portfolio assets (NAV)</MenuItem>
                <MenuItem value="hybrid">Hybrid</MenuItem>
                <MenuItem value="unsecured">Unsecured</MenuItem>
              </TextField>
              <TextField {...field('guarantors')} label="Guarantors" helperText="Separate names with commas" />
              <TextField {...field('covenants')} label="Covenants" multiline rows={3} />
              <TextField {...field('description')} label="Description" multiline rows={3} />

              <Box sx={{ display: 'flex', gap: 2, justifyContent: 'flex-end', mt: 2 }}>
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
