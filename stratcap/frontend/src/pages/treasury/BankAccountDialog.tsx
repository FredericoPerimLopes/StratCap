import React, { useEffect, useState } from 'react';
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, Grid, InputLabel, MenuItem, Select,
  Switch, FormControlLabel, TextField, Typography,
} from '@mui/material';
import { BankAccount, CsvColumnMapping, errorText, reconciliationAPI } from '../../services/treasuryApi';

const DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD.MM.YYYY', 'DD-MM-YYYY', 'MM-DD-YYYY', 'YYYYMMDD'];
const COLUMN_FIELDS: Array<[keyof CsvColumnMapping['columns'], string]> = [
  ['bookingDate', 'Booking date *'],
  ['valueDate', 'Value date'],
  ['amount', 'Signed amount'],
  ['debit', 'Debit (money out)'],
  ['credit', 'Credit (money in)'],
  ['creditDebitIndicator', 'Credit/debit indicator'],
  ['currency', 'Currency'],
  ['reference', 'Reference'],
  ['description', 'Description / remittance'],
  ['counterparty', 'Counterparty'],
  ['endToEndId', 'End-to-end id'],
  ['bankReference', 'Bank reference'],
];

const emptyMapping = (): CsvColumnMapping => ({ delimiter: ',', hasHeader: true, dateFormat: 'YYYY-MM-DD', decimalSeparator: '.', amountSign: 'credit_positive', columns: {} });

interface Props {
  open: boolean;
  fundId: number;
  account: BankAccount | null;
  onClose: () => void;
  onSaved: (account: BankAccount) => void;
}

/** Create or edit a fund bank account and its saved CSV column mapping. */
const BankAccountDialog: React.FC<Props> = ({ open, fundId, account, onClose, onSaved }) => {
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [bankName, setBankName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [mapping, setMapping] = useState<CsvColumnMapping>(emptyMapping());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(account?.name || '');
    setCurrency(account?.currency || 'USD');
    setBankName(account?.bankName || '');
    setAccountNumber('');
    setMapping(account?.csvMapping ? { ...emptyMapping(), ...account.csvMapping, columns: { ...account.csvMapping.columns } } : emptyMapping());
    setError(null);
  }, [open, account]);

  const setColumn = (field: keyof CsvColumnMapping['columns'], value: string) => {
    const columns = { ...mapping.columns };
    if (value.trim() === '') delete columns[field];
    else columns[field] = /^\d+$/.test(value.trim()) && !mapping.hasHeader ? Number(value) : value;
    setMapping({ ...mapping, columns });
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const hasMapping = Object.keys(mapping.columns).length > 0;
      const csvMapping = hasMapping ? mapping : null;
      const saved = account
        ? await reconciliationAPI.updateBankAccount(account.id, { name, bankName, csvMapping, ...(accountNumber ? { accountNumber } : {}) })
        : await reconciliationAPI.createBankAccount({ fundId, name, currency, bankName: bankName || undefined, accountNumber: accountNumber || undefined, csvMapping });
      onSaved(saved);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>{account ? `Edit ${account.name}` : 'New bank account'}</DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <Grid container spacing={2}>
          <Grid size={{ xs: 12, sm: 6 }}>
            <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} fullWidth required size="small" />
          </Grid>
          <Grid size={{ xs: 6, sm: 2 }}>
            <TextField label="Currency" value={currency} disabled={!!account} inputProps={{ maxLength: 3 }}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())} fullWidth size="small" />
          </Grid>
          <Grid size={{ xs: 6, sm: 4 }}>
            <TextField label="Bank" value={bankName} onChange={(e) => setBankName(e.target.value)} fullWidth size="small" />
          </Grid>
          <Grid size={{ xs: 12 }}>
            <TextField
              label={account?.accountLast4 ? `Account number / IBAN (stored: ••••${account.accountLast4}; leave blank to keep)` : 'Account number / IBAN (optional)'}
              value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} fullWidth size="small"
              helperText="Only the last 4 characters and a keyed hash are stored; camt.053 files for another account are refused."
            />
          </Grid>
          <Grid size={{ xs: 12 }}>
            <Typography variant="subtitle2" sx={{ mt: 1 }}>CSV column mapping</Typography>
            <Typography variant="caption" color="text.secondary">
              Header names (or zero-based column numbers when the file has no header). Use a signed amount column, or debit and credit columns.
            </Typography>
          </Grid>
          <Grid size={{ xs: 6, sm: 3 }}>
            <FormControl fullWidth size="small">
              <InputLabel>Delimiter</InputLabel>
              <Select label="Delimiter" value={mapping.delimiter || ','} onChange={(e) => setMapping({ ...mapping, delimiter: String(e.target.value) })}>
                <MenuItem value=",">Comma</MenuItem>
                <MenuItem value=";">Semicolon</MenuItem>
                <MenuItem value={'\t'}>Tab</MenuItem>
                <MenuItem value="|">Pipe</MenuItem>
              </Select>
            </FormControl>
          </Grid>
          <Grid size={{ xs: 6, sm: 3 }}>
            <FormControl fullWidth size="small">
              <InputLabel>Date format</InputLabel>
              <Select label="Date format" value={mapping.dateFormat || 'YYYY-MM-DD'} onChange={(e) => setMapping({ ...mapping, dateFormat: String(e.target.value) })}>
                {DATE_FORMATS.map((f) => <MenuItem key={f} value={f}>{f}</MenuItem>)}
              </Select>
            </FormControl>
          </Grid>
          <Grid size={{ xs: 6, sm: 3 }}>
            <FormControl fullWidth size="small">
              <InputLabel>Decimal separator</InputLabel>
              <Select label="Decimal separator" value={mapping.decimalSeparator || '.'} onChange={(e) => setMapping({ ...mapping, decimalSeparator: e.target.value as '.' | ',' })}>
                <MenuItem value=".">1,234.56</MenuItem>
                <MenuItem value=",">1.234,56</MenuItem>
              </Select>
            </FormControl>
          </Grid>
          <Grid size={{ xs: 6, sm: 3 }}>
            <FormControl fullWidth size="small">
              <InputLabel>Amount sign</InputLabel>
              <Select label="Amount sign" value={mapping.amountSign || 'credit_positive'} onChange={(e) => setMapping({ ...mapping, amountSign: e.target.value as 'credit_positive' | 'debit_positive' })}>
                <MenuItem value="credit_positive">Money in is positive</MenuItem>
                <MenuItem value="debit_positive">Money out is positive</MenuItem>
              </Select>
            </FormControl>
          </Grid>
          <Grid size={{ xs: 12 }}>
            <FormControlLabel
              control={<Switch checked={mapping.hasHeader !== false} onChange={(e) => setMapping({ ...mapping, hasHeader: e.target.checked })} />}
              label="First row is a header"
            />
          </Grid>
          {COLUMN_FIELDS.map(([field, label]) => (
            <Grid size={{ xs: 6, sm: 4 }} key={field}>
              <TextField label={label} size="small" fullWidth value={mapping.columns[field] ?? ''} onChange={(e) => setColumn(field, e.target.value)} />
            </Grid>
          ))}
        </Grid>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={saving || !name.trim() || !/^[A-Z]{3}$/.test(currency)}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default BankAccountDialog;
