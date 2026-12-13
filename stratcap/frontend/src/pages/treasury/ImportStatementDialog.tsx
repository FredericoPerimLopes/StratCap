import React, { useEffect, useState } from 'react';
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, FormControlLabel, Grid, Radio, RadioGroup,
  TextField, Typography,
} from '@mui/material';
import { BankAccount, ImportResult, errorText, reconciliationAPI } from '../../services/treasuryApi';

interface Props {
  open: boolean;
  account: BankAccount | null;
  onClose: () => void;
  onImported: (result: ImportResult) => void;
}

const ImportStatementDialog: React.FC<Props> = ({ open, account, onClose, onImported }) => {
  const [format, setFormat] = useState<'csv' | 'camt053'>('csv');
  const [file, setFile] = useState<File | null>(null);
  const [opening, setOpening] = useState('');
  const [closing, setClosing] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  useEffect(() => {
    if (open) {
      setFile(null);
      setOpening('');
      setClosing('');
      setError(null);
      setResult(null);
      setFormat(account?.csvMapping ? 'csv' : 'camt053');
    }
  }, [open, account]);

  const submit = async () => {
    if (!account || !file) return;
    setBusy(true);
    setError(null);
    try {
      const r = await reconciliationAPI.importStatement(account.id, file, format, format === 'csv' ? { openingBalance: opening, closingBalance: closing } : {});
      setResult(r);
      onImported(r);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Import statement{account ? ` · ${account.name}` : ''}</DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {result && (
          <Alert severity={result.duplicateFile ? 'warning' : 'success'} sx={{ mb: 2 }}>
            {result.duplicateFile
              ? result.message
              : `${result.linesCreated} new line(s), ${result.linesSkippedAsDuplicate} already imported. ` +
                (result.matching ? `Auto-matched ${result.matching.autoMatched}, suggested ${result.matching.suggested}, unmatched ${result.matching.unmatched}.` : '')}
            {result.statements.filter((s) => s.balanceStatus === 'break').map((s) => (
              <Typography key={s.id} variant="body2" color="error">
                Balance break on {s.statementIdentifier}: closing {s.closingBalance} vs computed {s.computedClosingBalance} (difference {s.balanceDifference})
              </Typography>
            ))}
          </Alert>
        )}
        <FormControl>
          <RadioGroup row value={format} onChange={(e) => setFormat(e.target.value as 'csv' | 'camt053')}>
            <FormControlLabel value="csv" control={<Radio />} label="CSV (saved mapping)" disabled={!account?.csvMapping} />
            <FormControlLabel value="camt053" control={<Radio />} label="ISO 20022 camt.053 XML" />
          </RadioGroup>
        </FormControl>
        {format === 'csv' && !account?.csvMapping && (
          <Alert severity="info" sx={{ my: 1 }}>Save a CSV column mapping on this bank account first.</Alert>
        )}
        <Button variant="outlined" component="label" sx={{ my: 2 }}>
          {file ? file.name : 'Choose file'}
          <input hidden type="file" accept={format === 'csv' ? '.csv,.txt' : '.xml'} onChange={(e) => setFile(e.target.files?.[0] || null)} />
        </Button>
        {format === 'csv' && (
          <Grid container spacing={2}>
            <Grid size={{ xs: 6 }}>
              <TextField label="Opening balance (optional)" size="small" fullWidth value={opening} onChange={(e) => setOpening(e.target.value)} />
            </Grid>
            <Grid size={{ xs: 6 }}>
              <TextField label="Closing balance (optional)" size="small" fullWidth value={closing} onChange={(e) => setClosing(e.target.value)} />
            </Grid>
          </Grid>
        )}
        <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 2 }}>
          Re-importing the same file adds nothing; lines already imported from an overlapping statement are skipped.
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{result ? 'Close' : 'Cancel'}</Button>
        <Button variant="contained" onClick={submit} disabled={busy || !file || (format === 'csv' && !account?.csvMapping)}>
          Import
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default ImportStatementDialog;
