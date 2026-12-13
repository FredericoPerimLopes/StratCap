import React, { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Box,
  Container,
  Paper,
  Typography,
  TextField,
  Select,
  MenuItem,
  Button,
  FormControl,
  FormLabel,
  FormHelperText,
  Grid,
  Checkbox,
  FormControlLabel,
  Alert,
  CircularProgress,
  Divider
} from '@mui/material';
import { investorAPI } from '../../services/api';
import { Investor } from '../../store/slices/investorSlice';
import { InvestorFormData } from '../../types/api';
import { apiErrorMessage, asRecord, stripEmpty } from '../../utils/apiData';

interface InvestorFormProps {
  investor?: Investor;
  onSubmit?: (investor: Investor) => void;
  onCancel?: () => void;
}

const EMPTY_INVESTOR: InvestorFormData = {
  name: '',
  legalName: '',
  type: 'institution',
  entityType: '',
  taxId: '',
  registrationNumber: '',
  domicile: 'US',
  taxResidence: '',
  accreditedInvestor: false,
  qualifiedPurchaser: false,
  address: '',
  city: '',
  state: '',
  postalCode: '',
  country: '',
  primaryContact: '',
  primaryEmail: '',
  primaryPhone: '',
  // Display-only defaults; KYC/AML are changed through their own endpoints, never this form.
  kycStatus: 'pending',
  amlStatus: 'pending',
  notes: '',
  metadata: {}
};

// Fields the create/update API accepts; KYC/AML have their own endpoints.
const EDITABLE_TEXT_FIELDS = [
  'name', 'legalName', 'entityType', 'taxId', 'registrationNumber', 'domicile', 'taxResidence',
  'address', 'city', 'state', 'postalCode', 'country', 'primaryContact', 'primaryEmail', 'primaryPhone', 'notes'
] as const;

const toFormData = (investor: any): InvestorFormData => {
  const next: any = { ...EMPTY_INVESTOR };
  EDITABLE_TEXT_FIELDS.forEach((key) => {
    next[key] = investor?.[key] ?? '';
  });
  next.type = investor?.type || 'institution';
  next.accreditedInvestor = Boolean(investor?.accreditedInvestor);
  next.qualifiedPurchaser = Boolean(investor?.qualifiedPurchaser);
  next.metadata = investor?.metadata && typeof investor.metadata === 'object' ? investor.metadata : {};
  return next;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const InvestorForm: React.FC<InvestorFormProps> = ({ investor, onSubmit, onCancel }) => {
  const navigate = useNavigate();
  const { id: routeId } = useParams<{ id: string }>();
  const investorId = investor?.id ?? (routeId ? Number(routeId) : undefined);
  const isEdit = Boolean(investorId);

  const [formData, setFormData] = useState<InvestorFormData>(investor ? toFormData(investor) : EMPTY_INVESTOR);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isLoading, setIsLoading] = useState(false);
  const [loadingInvestor, setLoadingInvestor] = useState(Boolean(!investor && routeId));
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (investor) {
      setFormData(toFormData(investor));
      return;
    }
    if (!routeId) return;
    setLoadingInvestor(true);
    investorAPI
      .getById(Number(routeId))
      .then((res) => {
        const record = asRecord(res.data);
        if (record) setFormData(toFormData(record));
      })
      .catch((err) => setErrors({ general: apiErrorMessage(err, 'Failed to load investor') }))
      .finally(() => setLoadingInvestor(false));
  }, [investor, routeId]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement> | { target: { name: string; value: string } }) => {
    const { name, value } = e.target;
    const type = 'type' in e.target ? (e.target as HTMLInputElement).type : undefined;
    setFormData(prev => ({
      ...prev,
      [name]: type === 'checkbox' ? (e.target as HTMLInputElement).checked : value
    }));
    if (errors[name]) {
      setErrors(prev => ({ ...prev, [name]: '' }));
    }
  };

  const validate = (): Record<string, string> => {
    const next: Record<string, string> = {};
    if (!formData.name?.trim()) next.name = 'Name is required';
    if (!formData.legalName?.trim()) next.legalName = 'Legal name is required';
    if (!/^[A-Za-z]{2}$/.test((formData.domicile || '').trim())) next.domicile = 'Domicile must be a 2-letter country code';
    // Tax residence is optional: only validate it when the user entered something.
    const taxResidence = (formData.taxResidence || '').trim();
    if (taxResidence && !/^[A-Za-z]{2}$/.test(taxResidence)) next.taxResidence = 'Tax residence must be a 2-letter country code';
    const email = (formData.primaryEmail || '').trim();
    if (email && !EMAIL_PATTERN.test(email)) next.primaryEmail = 'Invalid email format';
    return next;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSuccess(null);

    const validationErrors = validate();
    if (Object.keys(validationErrors).length) {
      setErrors(validationErrors);
      return;
    }
    setErrors({});
    setIsLoading(true);

    const text: Record<string, any> = {};
    EDITABLE_TEXT_FIELDS.forEach((key) => {
      text[key] = (formData as any)[key];
    });
    text.domicile = String(text.domicile || '').trim().toUpperCase();
    if (text.taxResidence) text.taxResidence = String(text.taxResidence).trim().toUpperCase();

    // The API rejects empty strings for optional fields, so drop them entirely.
    const payload: Record<string, any> = {
      ...stripEmpty(text),
      type: formData.type || 'institution',
      accreditedInvestor: Boolean(formData.accreditedInvestor),
      qualifiedPurchaser: Boolean(formData.qualifiedPurchaser),
    };
    if (formData.metadata && Object.keys(formData.metadata).length) payload.metadata = formData.metadata;

    try {
      const res = isEdit && investorId
        ? await investorAPI.update(investorId, payload)
        : await investorAPI.create(payload);
      const saved = asRecord<Investor>(res.data);
      setSuccess(isEdit ? 'Investor updated.' : 'Investor created.');
      if (onSubmit && saved) {
        onSubmit(saved);
      } else {
        setTimeout(() => navigate(isEdit && investorId ? `/investors/${investorId}` : '/investors'), 800);
      }
    } catch (error) {
      setErrors({ general: apiErrorMessage(error, 'Failed to save investor') });
    } finally {
      setIsLoading(false);
    }
  };

  const handleCancel = () => (onCancel ? onCancel() : navigate('/investors'));

  if (loadingInvestor) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 300 }}>
        <CircularProgress />
      </Box>
    );
  }

  return (
    <Container maxWidth="lg">
      <Paper elevation={3} sx={{ p: 4, mt: 2 }}>
        <Typography variant="h4" component="h2" gutterBottom sx={{ mb: 3, fontWeight: 'bold' }}>
          {isEdit ? 'Edit Investor' : 'Create New Investor'}
        </Typography>

        {errors.general && (
          <Alert severity="error" sx={{ mb: 3 }}>
            {errors.general}
          </Alert>
        )}
        {success && (
          <Alert severity="success" sx={{ mb: 3 }}>
            {success}
          </Alert>
        )}

        <Box component="form" onSubmit={handleSubmit} noValidate sx={{ mt: 2 }}>
          {/* Basic Information */}
          <Paper elevation={1} sx={{ p: 3, mb: 3, bgcolor: 'grey.50' }}>
            <Typography variant="h6" component="h3" gutterBottom sx={{ mb: 3, fontWeight: 'medium' }}>
              Basic Information
            </Typography>
            <Grid container spacing={3}>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="name"
                  label="Name"
                  value={formData.name || ''}
                  onChange={handleChange}
                  fullWidth
                  required
                  error={!!errors.name}
                  helperText={errors.name}
                  variant="outlined"
                />
              </Grid>
              
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="legalName"
                  label="Legal Name"
                  value={formData.legalName || ''}
                  onChange={handleChange}
                  fullWidth
                  required
                  error={!!errors.legalName}
                  helperText={errors.legalName}
                  variant="outlined"
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <FormControl fullWidth required error={!!errors.type}>
                  <FormLabel component="label">Type</FormLabel>
                  <Select
                    name="type"
                    value={formData.type || 'institution'}
                    onChange={handleChange}
                    variant="outlined"
                  >
                    <MenuItem value="individual">Individual</MenuItem>
                    <MenuItem value="institution">Institution</MenuItem>
                    <MenuItem value="fund">Fund</MenuItem>
                    <MenuItem value="trust">Trust</MenuItem>
                    <MenuItem value="other">Other</MenuItem>
                  </Select>
                  {errors.type && <FormHelperText>{errors.type}</FormHelperText>}
                </FormControl>
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="entityType"
                  label="Entity Type"
                  value={formData.entityType || ''}
                  onChange={handleChange}
                  fullWidth
                  placeholder="e.g., Pension Fund, Endowment"
                  variant="outlined"
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="taxId"
                  label="Tax ID"
                  value={formData.taxId || ''}
                  onChange={handleChange}
                  fullWidth
                  variant="outlined"
                  helperText={
                    String(formData.taxId || '').includes('*')
                      ? 'Stored encrypted and shown masked. Type a full value to replace it.'
                      : undefined
                  }
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="registrationNumber"
                  label="Registration Number"
                  value={formData.registrationNumber || ''}
                  onChange={handleChange}
                  fullWidth
                  variant="outlined"
                />
              </Grid>
            </Grid>
          </Paper>

          {/* Location Information */}
          <Paper elevation={1} sx={{ p: 3, mb: 3, bgcolor: 'grey.50' }}>
            <Typography variant="h6" component="h3" gutterBottom sx={{ mb: 3, fontWeight: 'medium' }}>
              Location Information
            </Typography>
            <Grid container spacing={3}>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="domicile"
                  label="Domicile (Country Code)"
                  value={formData.domicile || ''}
                  onChange={handleChange}
                  fullWidth
                  required
                  inputProps={{ maxLength: 2 }}
                  placeholder="US"
                  error={!!errors.domicile}
                  helperText={errors.domicile}
                  variant="outlined"
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="taxResidence"
                  label="Tax Residence (optional)"
                  value={formData.taxResidence || ''}
                  onChange={handleChange}
                  fullWidth
                  inputProps={{ maxLength: 2 }}
                  placeholder="US"
                  error={!!errors.taxResidence}
                  helperText={errors.taxResidence || 'Leave blank if same as domicile'}
                  variant="outlined"
                />
              </Grid>

              <Grid size={{ xs: 12 }}>
                <TextField
                  name="address"
                  label="Address"
                  value={formData.address || ''}
                  onChange={handleChange}
                  fullWidth
                  variant="outlined"
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="city"
                  label="City"
                  value={formData.city || ''}
                  onChange={handleChange}
                  fullWidth
                  variant="outlined"
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="state"
                  label="State"
                  value={formData.state || ''}
                  onChange={handleChange}
                  fullWidth
                  variant="outlined"
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="postalCode"
                  label="Postal Code"
                  value={formData.postalCode || ''}
                  onChange={handleChange}
                  fullWidth
                  variant="outlined"
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="country"
                  label="Country"
                  value={formData.country || ''}
                  onChange={handleChange}
                  fullWidth
                  variant="outlined"
                />
              </Grid>
            </Grid>
          </Paper>

          {/* Contact Information */}
          <Paper elevation={1} sx={{ p: 3, mb: 3, bgcolor: 'grey.50' }}>
            <Typography variant="h6" component="h3" gutterBottom sx={{ mb: 3, fontWeight: 'medium' }}>
              Contact Information
            </Typography>
            <Grid container spacing={3}>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="primaryContact"
                  label="Primary Contact"
                  value={formData.primaryContact || ''}
                  onChange={handleChange}
                  fullWidth
                  variant="outlined"
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="primaryEmail"
                  label="Primary Email"
                  type="email"
                  value={formData.primaryEmail || ''}
                  onChange={handleChange}
                  fullWidth
                  error={!!errors.primaryEmail}
                  helperText={errors.primaryEmail}
                  variant="outlined"
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  name="primaryPhone"
                  label="Primary Phone"
                  type="tel"
                  value={formData.primaryPhone || ''}
                  onChange={handleChange}
                  fullWidth
                  variant="outlined"
                />
              </Grid>
            </Grid>
          </Paper>

          {/* Qualification Status */}
          <Paper elevation={1} sx={{ p: 3, mb: 3, bgcolor: 'grey.50' }}>
            <Typography variant="h6" component="h3" gutterBottom sx={{ mb: 3, fontWeight: 'medium' }}>
              Qualification Status
            </Typography>
            <Grid container spacing={3}>
              <Grid size={{ xs: 12, md: 6 }}>
                <FormControlLabel
                  control={
                    <Checkbox
                      name="accreditedInvestor"
                      checked={formData.accreditedInvestor || false}
                      onChange={handleChange}
                      color="primary"
                    />
                  }
                  label="Accredited Investor"
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <FormControlLabel
                  control={
                    <Checkbox
                      name="qualifiedPurchaser"
                      checked={formData.qualifiedPurchaser || false}
                      onChange={handleChange}
                      color="primary"
                    />
                  }
                  label="Qualified Purchaser"
                />
              </Grid>
            </Grid>
          </Paper>

          {isEdit && (
            <Alert severity="info" sx={{ mb: 3 }}>
              KYC and AML statuses are reviewed and approved from the investor detail page.
            </Alert>
          )}

          {/* Notes */}
          <Box sx={{ mb: 3 }}>
            <TextField
              name="notes"
              label="Notes"
              value={formData.notes || ''}
              onChange={handleChange}
              fullWidth
              multiline
              rows={4}
              placeholder="Additional notes or comments..."
              variant="outlined"
            />
          </Box>

          {/* Form Actions */}
          <Divider sx={{ mb: 3 }} />
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 2, pt: 2 }}>
            <Button
              type="button"
              variant="outlined"
              onClick={handleCancel}
              size="large"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="contained"
              disabled={isLoading}
              size="large"
              color="primary"
            >
              {isLoading ? 'Saving...' : isEdit ? 'Update Investor' : 'Create Investor'}
            </Button>
          </Box>
        </Box>
      </Paper>
    </Container>
  );
};

export default InvestorForm;
