import React, { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Box,
  Card,
  CardContent,
  Typography,
  TextField,
  Button,
  Grid,
  MenuItem,
  InputAdornment,
  Alert,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  IconButton,
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
} from '@mui/material';
import {
  Add as AddIcon,
  Delete as DeleteIcon,
  Save as SaveIcon,
  Check as PostIcon,
  Visibility as PreviewIcon,
} from '@mui/icons-material';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns';
import { useFormik } from 'formik';
import * as Yup from 'yup';
import { useSnackbar } from 'notistack';
import api from '../../services/api';
import { approvalPendingMessage } from '../../services/governanceApi';
import { apiErrorMessage, asList, asRecord } from '../../utils/apiData';
import { formatCurrency } from '../../utils/formatters';
import GeneralLedgerTabs from './GeneralLedgerTabs';

interface JournalEntryLineItem {
  id: string;
  glAccountId: string; // String in form, converted to number on submit
  glAccountName?: string;
  debitAmount: string;
  creditAmount: string;
  description?: string;
  reference?: string;
}

interface JournalEntryFormData {
  entryDate: Date | null;
  description: string;
  reference?: string;
  sourceType: 'manual' | 'automated' | 'import' | 'closing' | 'adjustment';
  fundId?: string;
  lineItems: JournalEntryLineItem[];
}

const validationSchema = Yup.object({
  entryDate: Yup.date().required('Entry date is required'),
  description: Yup.string().required('Description is required'),
  sourceType: Yup.string().required('Source type is required'),
  lineItems: Yup.array()
    .min(2, 'At least two line items are required')
    .test('accounts', 'Every line needs a GL account', (lineItems) =>
      Boolean(lineItems && lineItems.every((item: any) => item.glAccountId)))
    .test('amounts', 'Every line needs a debit or a credit amount', (lineItems) =>
      Boolean(lineItems && lineItems.every((item: any) =>
        parseFloat(item.debitAmount || '0') > 0 || parseFloat(item.creditAmount || '0') > 0)))
    .test('balanced', 'Journal entry must be balanced', function(lineItems) {
      if (!lineItems || lineItems.length < 2) return false;
      
      const totalDebits = lineItems.reduce((sum: number, item: any) => 
        sum + parseFloat(item.debitAmount || '0'), 0
      );
      const totalCredits = lineItems.reduce((sum: number, item: any) => 
        sum + parseFloat(item.creditAmount || '0'), 0
      );
      
      return Math.abs(totalDebits - totalCredits) < 0.01;
    }),
});

const JournalEntryForm: React.FC = () => {
  const navigate = useNavigate();
  const { id } = useParams<{ id?: string }>();
  const { enqueueSnackbar } = useSnackbar();
  
  const [loading, setLoading] = useState(false);
  const [glAccounts, setGLAccounts] = useState<any[]>([]);
  const [funds, setFunds] = useState<any[]>([]);
  const [validationResult, setValidationResult] = useState<any>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [entryStatus, setEntryStatus] = useState<string | null>(null);
  const isEdit = !!id;
  // The API has no update endpoint: saved entries are read-only and drafts can only be posted.
  const readOnly = isEdit;

  useEffect(() => {
    fetchGLAccounts();
    fetchFunds();
    if (isEdit) {
      fetchJournalEntry();
    }
  }, [id]);

  const fetchGLAccounts = async () => {
    try {
      const response = await api.get('/general-ledger/accounts');
      setGLAccounts(asList(response.data));
      setAccountsError(null);
    } catch (error) {
      setGLAccounts([]);
      setAccountsError(apiErrorMessage(error, 'Failed to load GL accounts'));
    }
  };

  const fetchFunds = async () => {
    try {
      const response = await api.get('/funds', { params: { limit: 100 } });
      setFunds(asList(response.data));
    } catch {
      setFunds([]);
    }
  };

  const fetchJournalEntry = async () => {
    try {
      setLoading(true);
      const response = await api.get(`/general-ledger/journal-entries/${id}`);
      const entry: any = asRecord(response.data) || {};
      setEntryStatus(entry.status || null);

      formik.setValues({
        entryDate: entry.entryDate ? new Date(entry.entryDate) : new Date(),
        description: entry.description || '',
        reference: entry.reference || '',
        sourceType: entry.sourceType || 'manual',
        fundId: entry.fundId ? String(entry.fundId) : '',
        lineItems: (entry.lineItems || []).map((item: any) => ({
          id: String(item.id),
          glAccountId: String(item.glAccountId ?? ''),
          glAccountName: item.glAccount?.accountName,
          debitAmount: item.debitAmount,
          creditAmount: item.creditAmount,
          description: item.description,
          reference: item.reference,
        })),
      });
    } catch (error) {
      enqueueSnackbar(apiErrorMessage(error, 'Failed to load journal entry'), { variant: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const formik = useFormik<JournalEntryFormData>({
    initialValues: {
      entryDate: new Date(),
      description: '',
      reference: '',
      sourceType: 'manual',
      fundId: '',
      lineItems: [
        { id: '1', glAccountId: '', debitAmount: '', creditAmount: '', description: '', reference: '' },
        { id: '2', glAccountId: '', debitAmount: '', creditAmount: '', description: '', reference: '' },
      ],
    },
    validationSchema,
    onSubmit: async (values) => {
      try {
        setLoading(true);
        
        const payload = {
          entryDate: values.entryDate?.toISOString().split('T')[0],
          description: values.description.trim(),
          reference: values.reference?.trim() || undefined,
          sourceType: values.sourceType,
          fundId: values.fundId ? parseInt(values.fundId, 10) : undefined,
          lineItems: values.lineItems.map(item => ({
            glAccountId: parseInt(item.glAccountId, 10),
            debitAmount: item.debitAmount || '0',
            creditAmount: item.creditAmount || '0',
            description: item.description || undefined,
            reference: item.reference || undefined,
          })),
        };

        const response = await api.post('/general-ledger/journal-entries', payload);
        const created: any = asRecord(response.data);
        enqueueSnackbar('Journal entry saved as draft', { variant: 'success' });
        // Open the saved draft so it can be reviewed and posted.
        navigate(created?.id ? `/general-ledger/journal-entries/${created.id}/edit` : '/general-ledger/journal-entries');
      } catch (error: any) {
        enqueueSnackbar(apiErrorMessage(error, 'Failed to save journal entry'), { variant: 'error' });
      } finally {
        setLoading(false);
      }
    },
  });

  const addLineItem = () => {
    const newId = (formik.values.lineItems.length + 1).toString();
    formik.setFieldValue('lineItems', [
      ...formik.values.lineItems,
      { id: newId, glAccountId: '', debitAmount: '', creditAmount: '', description: '', reference: '' },
    ]);
  };

  const removeLineItem = (index: number) => {
    if (formik.values.lineItems.length > 2) {
      const newLineItems = formik.values.lineItems.filter((_, i) => i !== index);
      formik.setFieldValue('lineItems', newLineItems);
    }
  };

  const updateLineItem = (index: number, field: string, value: string) => {
    const updatedLineItems = [...formik.values.lineItems];
    
    if (field === 'glAccountId') {
      const account = glAccounts.find(acc => String(acc.id) === value);
      updatedLineItems[index] = {
        ...updatedLineItems[index],
        glAccountId: value,
        glAccountName: account?.accountName || '',
      };
    } else if (field === 'debitAmount' && value) {
      updatedLineItems[index] = {
        ...updatedLineItems[index],
        debitAmount: value,
        creditAmount: '', // Clear credit when entering debit
      };
    } else if (field === 'creditAmount' && value) {
      updatedLineItems[index] = {
        ...updatedLineItems[index],
        creditAmount: value,
        debitAmount: '', // Clear debit when entering credit
      };
    } else {
      updatedLineItems[index] = {
        ...updatedLineItems[index],
        [field]: value,
      };
    }
    
    formik.setFieldValue('lineItems', updatedLineItems);
  };

  const validateEntry = async () => {
    try {
      const response = await api.post('/general-ledger/journal-entries/validate', {
        lineItems: formik.values.lineItems.map((item) => ({
          ...item,
          glAccountId: item.glAccountId ? parseInt(item.glAccountId, 10) : undefined,
        })),
      });
      setValidationResult(response.data.data);
      setPreviewOpen(true);
    } catch (error: any) {
      enqueueSnackbar(apiErrorMessage(error, 'Validation failed'), { variant: 'error' });
    }
  };

  const postEntry = async () => {
    try {
      setLoading(true);
      const pending = approvalPendingMessage(await api.post(`/general-ledger/journal-entries/${id}/post`));
      enqueueSnackbar(pending ?? 'Journal entry posted successfully', { variant: pending ? 'info' : 'success' });
      navigate('/general-ledger/journal-entries');
    } catch (error: any) {
      enqueueSnackbar(apiErrorMessage(error, 'Failed to post journal entry'), { variant: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const calculateTotals = () => {
    const totalDebits = formik.values.lineItems.reduce((sum, item) => 
      sum + parseFloat(item.debitAmount || '0'), 0
    );
    const totalCredits = formik.values.lineItems.reduce((sum, item) => 
      sum + parseFloat(item.creditAmount || '0'), 0
    );
    const difference = totalDebits - totalCredits;
    
    return { totalDebits, totalCredits, difference };
  };

  const { totalDebits, totalCredits, difference } = calculateTotals();
  const isBalanced = Math.abs(difference) < 0.01;

  return (
    <LocalizationProvider dateAdapter={AdapterDateFns}>
      <Box>
        <Typography variant="h4" gutterBottom>
          {isEdit ? 'Journal Entry' : 'New Journal Entry'}
          {entryStatus && <Chip label={entryStatus.toUpperCase()} size="small" sx={{ ml: 2, verticalAlign: 'middle' }} />}
        </Typography>

        <GeneralLedgerTabs />

        {accountsError && (
          <Alert severity="error" sx={{ mb: 2 }}>{accountsError}</Alert>
        )}
        {!accountsError && glAccounts.length === 0 && !readOnly && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            No GL accounts exist yet. Create the chart of accounts before entering journal entries.
          </Alert>
        )}
        {readOnly && (
          <Alert severity="info" sx={{ mb: 2 }}>
            Saved journal entries can&apos;t be edited.{' '}
            {entryStatus === 'draft' ? 'Review the entry and post it to the ledger.' : 'Reverse it and create a new entry to correct it.'}
          </Alert>
        )}
        {formik.submitCount > 0 && typeof formik.errors.lineItems === 'string' && (
          <Alert severity="error" sx={{ mb: 2 }}>{formik.errors.lineItems}</Alert>
        )}

        <form onSubmit={formik.handleSubmit}>
          <Grid container spacing={3}>
            {/* Header Information */}
            <Grid size={12}>
              <Card>
                <CardContent>
                  <Typography variant="h6" gutterBottom>
                    Entry Details
                  </Typography>
                  <Grid container spacing={3}>
                    <Grid size={{ xs: 12, md: 3 }}>
                      <DatePicker
                        label="Entry Date"
                        value={formik.values.entryDate}
                        onChange={(value) => formik.setFieldValue('entryDate', value)}
                        slotProps={{
                          textField: {
                            fullWidth: true,
                            error: formik.touched.entryDate && Boolean(formik.errors.entryDate),
                            helperText: formik.touched.entryDate && formik.errors.entryDate,
                          },
                        }}
                      />
                    </Grid>

                    <Grid size={{ xs: 12, md: 3 }}>
                      <TextField
                        fullWidth
                        select
                        label="Source Type"
                        name="sourceType"
                        value={formik.values.sourceType}
                        onChange={formik.handleChange}
                        error={formik.touched.sourceType && Boolean(formik.errors.sourceType)}
                        helperText={formik.touched.sourceType && formik.errors.sourceType}
                      >
                        <MenuItem value="manual">Manual</MenuItem>
                        <MenuItem value="automated">Automated</MenuItem>
                        <MenuItem value="import">Import</MenuItem>
                        <MenuItem value="closing">Closing</MenuItem>
                        <MenuItem value="adjustment">Adjustment</MenuItem>
                      </TextField>
                    </Grid>

                    <Grid size={{ xs: 12, md: 3 }}>
                      <TextField
                        fullWidth
                        select
                        label="Fund (Optional)"
                        name="fundId"
                        value={formik.values.fundId}
                        onChange={formik.handleChange}
                      >
                        <MenuItem value="">All Funds</MenuItem>
                        {funds.map((fund) => (
                          <MenuItem key={fund.id} value={fund.id}>
                            {fund.name}
                          </MenuItem>
                        ))}
                      </TextField>
                    </Grid>

                    <Grid size={{ xs: 12, md: 3 }}>
                      <TextField
                        fullWidth
                        label="Reference"
                        name="reference"
                        value={formik.values.reference}
                        onChange={formik.handleChange}
                        placeholder="Invoice #, check #, etc."
                      />
                    </Grid>

                    <Grid size={12}>
                      <TextField
                        fullWidth
                        label="Description"
                        name="description"
                        value={formik.values.description}
                        onChange={formik.handleChange}
                        error={formik.touched.description && Boolean(formik.errors.description)}
                        helperText={formik.touched.description && formik.errors.description}
                        multiline
                        rows={2}
                      />
                    </Grid>
                  </Grid>
                </CardContent>
              </Card>
            </Grid>

            {/* Line Items */}
            <Grid size={12}>
              <Card>
                <CardContent>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                    <Typography variant="h6">
                      Line Items
                    </Typography>
                    <Button
                      startIcon={<AddIcon />}
                      onClick={addLineItem}
                      variant="outlined"
                      size="small"
                    >
                      Add Line
                    </Button>
                  </Box>

                  <TableContainer component={Paper} variant="outlined">
                    <Table>
                      <TableHead>
                        <TableRow>
                          <TableCell>GL Account</TableCell>
                          <TableCell align="right">Debit</TableCell>
                          <TableCell align="right">Credit</TableCell>
                          <TableCell>Description</TableCell>
                          <TableCell>Reference</TableCell>
                          <TableCell align="center">Actions</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {formik.values.lineItems.map((lineItem, index) => (
                          <TableRow key={lineItem.id}>
                            <TableCell>
                              <TextField
                                select
                                fullWidth
                                size="small"
                                value={lineItem.glAccountId}
                                onChange={(e) => updateLineItem(index, 'glAccountId', e.target.value)}
                                error={!lineItem.glAccountId && formik.submitCount > 0}
                              >
                                {glAccounts.map((account) => (
                                  <MenuItem key={account.id} value={String(account.id)}>
                                    {account.accountNumber} - {account.accountName}
                                  </MenuItem>
                                ))}
                              </TextField>
                            </TableCell>
                            <TableCell>
                              <TextField
                                type="number"
                                size="small"
                                value={lineItem.debitAmount}
                                onChange={(e) => updateLineItem(index, 'debitAmount', e.target.value)}
                                InputProps={{
                                  startAdornment: <InputAdornment position="start">$</InputAdornment>,
                                }}
                                sx={{ width: 120 }}
                              />
                            </TableCell>
                            <TableCell>
                              <TextField
                                type="number"
                                size="small"
                                value={lineItem.creditAmount}
                                onChange={(e) => updateLineItem(index, 'creditAmount', e.target.value)}
                                InputProps={{
                                  startAdornment: <InputAdornment position="start">$</InputAdornment>,
                                }}
                                sx={{ width: 120 }}
                              />
                            </TableCell>
                            <TableCell>
                              <TextField
                                size="small"
                                value={lineItem.description}
                                onChange={(e) => updateLineItem(index, 'description', e.target.value)}
                                placeholder="Line description"
                                sx={{ width: 200 }}
                              />
                            </TableCell>
                            <TableCell>
                              <TextField
                                size="small"
                                value={lineItem.reference}
                                onChange={(e) => updateLineItem(index, 'reference', e.target.value)}
                                placeholder="Reference"
                                sx={{ width: 120 }}
                              />
                            </TableCell>
                            <TableCell align="center">
                              <IconButton
                                size="small"
                                onClick={() => removeLineItem(index)}
                                disabled={formik.values.lineItems.length <= 2}
                                color="error"
                              >
                                <DeleteIcon fontSize="small" />
                              </IconButton>
                            </TableCell>
                          </TableRow>
                        ))}
                        
                        {/* Totals Row */}
                        <TableRow>
                          <TableCell><strong>Totals</strong></TableCell>
                          <TableCell align="right">
                            <strong>{formatCurrency(totalDebits)}</strong>
                          </TableCell>
                          <TableCell align="right">
                            <strong>{formatCurrency(totalCredits)}</strong>
                          </TableCell>
                          <TableCell colSpan={3}>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                              <Typography variant="body2">
                                Difference: {formatCurrency(Math.abs(difference))}
                              </Typography>
                              <Chip
                                label={isBalanced ? 'Balanced' : 'Out of Balance'}
                                color={isBalanced ? 'success' : 'error'}
                                size="small"
                              />
                            </Box>
                          </TableCell>
                        </TableRow>
                      </TableBody>
                    </Table>
                  </TableContainer>

                  {!isBalanced && (
                    <Alert severity="error" sx={{ mt: 2 }}>
                      Journal entry is not balanced. Total debits must equal total credits.
                    </Alert>
                  )}
                </CardContent>
              </Card>
            </Grid>

            {/* Actions */}
            <Grid size={12}>
              <Box sx={{ display: 'flex', gap: 2, justifyContent: 'flex-end' }}>
                <Button
                  variant="outlined"
                  onClick={() => navigate(isEdit ? '/general-ledger/journal-entries' : '/general-ledger/trial-balance')}
                  disabled={loading}
                >
                  {isEdit ? 'New Entry' : 'Cancel'}
                </Button>
                
                <Button
                  variant="outlined"
                  startIcon={<PreviewIcon />}
                  onClick={validateEntry}
                  disabled={loading || !isBalanced || formik.values.lineItems.some((item) => !item.glAccountId)}
                >
                  Validate
                </Button>

                {!readOnly && (
                  <Button
                    type="submit"
                    variant="contained"
                    startIcon={<SaveIcon />}
                    disabled={loading || !isBalanced || glAccounts.length === 0}
                  >
                    {loading ? 'Saving...' : 'Save as Draft'}
                  </Button>
                )}

                {isEdit && entryStatus === 'draft' && (
                  <Button
                    variant="contained"
                    color="success"
                    startIcon={<PostIcon />}
                    onClick={postEntry}
                    disabled={loading || !isBalanced}
                  >
                    Post Entry
                  </Button>
                )}
              </Box>
            </Grid>
          </Grid>
        </form>

        {/* Validation Dialog */}
        <Dialog open={previewOpen} onClose={() => setPreviewOpen(false)} maxWidth="md" fullWidth>
          <DialogTitle>Entry Validation Results</DialogTitle>
          <DialogContent>
            {validationResult && (
              <Box>
                <Alert 
                  severity={validationResult.isValid ? 'success' : 'error'}
                  sx={{ mb: 2 }}
                >
                  {validationResult.isValid 
                    ? 'Journal entry is valid and ready to post'
                    : 'Journal entry has validation errors'
                  }
                </Alert>

                <Grid container spacing={2} sx={{ mb: 2 }}>
                  <Grid size={4}>
                    <Typography variant="body2" color="textSecondary">Total Debits</Typography>
                    <Typography variant="h6">{validationResult.totals?.debits}</Typography>
                  </Grid>
                  <Grid size={4}>
                    <Typography variant="body2" color="textSecondary">Total Credits</Typography>
                    <Typography variant="h6">{validationResult.totals?.credits}</Typography>
                  </Grid>
                  <Grid size={4}>
                    <Typography variant="body2" color="textSecondary">Difference</Typography>
                    <Typography variant="h6">{validationResult.totals?.difference}</Typography>
                  </Grid>
                </Grid>

                {validationResult.errors && validationResult.errors.length > 0 && (
                  <Box sx={{ mb: 2 }}>
                    <Typography variant="subtitle2" color="error" gutterBottom>
                      Errors:
                    </Typography>
                    {validationResult.errors.map((error: string, index: number) => (
                      <Typography key={index} variant="body2" color="error">
                        • {error}
                      </Typography>
                    ))}
                  </Box>
                )}

                {validationResult.warnings && validationResult.warnings.length > 0 && (
                  <Box>
                    <Typography variant="subtitle2" color="warning.main" gutterBottom>
                      Warnings:
                    </Typography>
                    {validationResult.warnings.map((warning: string, index: number) => (
                      <Typography key={index} variant="body2" color="warning.main">
                        • {warning}
                      </Typography>
                    ))}
                  </Box>
                )}
              </Box>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setPreviewOpen(false)}>Close</Button>
          </DialogActions>
        </Dialog>
      </Box>
    </LocalizationProvider>
  );
};

export default JournalEntryForm;