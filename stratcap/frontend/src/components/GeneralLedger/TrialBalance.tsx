// The trial balance of one fund's books (or of every fund together) on a date. Debit balances
// and credit balances must add up to the same figure.
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, FormControlLabel, Paper, Switch, Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  TextField, Typography,
} from '@mui/material';
import { Print as PrintIcon } from '@mui/icons-material';
import { FundPicker, LedgerHeader, errorText, formatDay, ledgerApi, money, today, useLedgerFund } from './ledgerShared';

interface Row {
  accountId: number;
  accountNumber: string;
  accountName: string;
  accountType: string;
  debitBalance: string;
  creditBalance: string;
}

interface Result { asOfDate: string; accounts: Row[]; totalDebits: string; totalCredits: string; balanced: boolean }

const TYPE_LABEL: Record<string, string> = { asset: 'Assets', liability: 'Liabilities', equity: "Partners' capital", revenue: 'Income', expense: 'Expenses' };

const TrialBalance: React.FC = () => {
  const { funds, fundId, setFundId } = useLedgerFund();
  const [asOf, setAsOf] = useState(today());
  const [hideZero, setHideZero] = useState(true);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!asOf) return;
    try {
      setError('');
      setResult(await ledgerApi.trialBalance(fundId, asOf, false));
    } catch (err) {
      setError(errorText(err));
    }
  }, [fundId, asOf]);
  useEffect(() => { load(); }, [load]);

  const rows = (result?.accounts ?? []).filter((row) => !hideZero || Number(row.debitBalance) || Number(row.creditBalance));

  return (
    <Box>
      <LedgerHeader title="Trial balance">
        <Button variant="outlined" startIcon={<PrintIcon />} onClick={() => window.print()}>Print</Button>
      </LedgerHeader>

      <Paper variant="outlined" sx={{ p: 2, mb: 2, display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <FundPicker funds={funds} value={fundId} onChange={setFundId} allLabel="All funds" />
        <TextField size="small" type="date" label="As of" name="asOf" value={asOf} onChange={(e) => setAsOf(e.target.value)} InputLabelProps={{ shrink: true }} />
        <FormControlLabel control={<Switch checked={hideZero} onChange={(e) => setHideZero(e.target.checked)} />} label="Hide zero balances" />
      </Paper>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {result && (
        <>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 1 }}>
            <Typography variant="h6">As of {formatDay(result.asOfDate)}</Typography>
            <Chip size="small" label={result.balanced ? 'Balanced' : 'Out of balance'} color={result.balanced ? 'success' : 'error'} />
          </Box>
          <TableContainer component={Paper} variant="outlined">
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Account</TableCell>
                  <TableCell>Name</TableCell>
                  <TableCell>Type</TableCell>
                  <TableCell align="right">Debit</TableCell>
                  <TableCell align="right">Credit</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.accountId}>
                    <TableCell>{row.accountNumber}</TableCell>
                    <TableCell>{row.accountName}</TableCell>
                    <TableCell>{TYPE_LABEL[row.accountType] ?? row.accountType}</TableCell>
                    <TableCell align="right">{Number(row.debitBalance) ? money(row.debitBalance) : ''}</TableCell>
                    <TableCell align="right">{Number(row.creditBalance) ? money(row.creditBalance) : ''}</TableCell>
                  </TableRow>
                ))}
                {!rows.length && (
                  <TableRow><TableCell colSpan={5} align="center" sx={{ py: 4, color: 'text.secondary' }}>Nothing has been posted on or before this date</TableCell></TableRow>
                )}
                <TableRow>
                  <TableCell colSpan={3}><strong>Total</strong></TableCell>
                  <TableCell align="right" data-testid="tb-total-debits"><strong>{money(result.totalDebits)}</strong></TableCell>
                  <TableCell align="right" data-testid="tb-total-credits"><strong>{money(result.totalCredits)}</strong></TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </TableContainer>
        </>
      )}
    </Box>
  );
};

export default TrialBalance;
