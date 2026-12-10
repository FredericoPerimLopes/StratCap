// A fund's chart of accounts: the starter accounts automatic postings use, plus any the user adds.
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Paper, Switch, Table,
  TableBody, TableCell, TableContainer, TableHead, TableRow, TextField,
} from '@mui/material';
import { Add as AddIcon } from '@mui/icons-material';
import { Account, FundPicker, LedgerHeader, errorText, ledgerApi, useCanWrite, useLedgerFund } from './ledgerShared';

const TYPES: Account['accountType'][] = ['asset', 'liability', 'equity', 'revenue', 'expense'];
const blank = { accountNumber: '', accountName: '', accountType: 'expense' as Account['accountType'], description: '' };

const ChartOfAccounts: React.FC = () => {
  const canWrite = useCanWrite();
  const { funds, fundId, setFundId } = useLedgerFund(false);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [showInactive, setShowInactive] = useState(false);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(blank);
  const [formError, setFormError] = useState('');

  const load = useCallback(async () => {
    if (!fundId) return;
    try {
      setError('');
      setAccounts(await ledgerApi.accounts(fundId, showInactive));
    } catch (err) {
      setError(errorText(err));
    }
  }, [fundId, showInactive]);
  useEffect(() => { load(); }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    try {
      setError('');
      await work();
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  };

  const add = async () => {
    try {
      setFormError('');
      await ledgerApi.createAccount({ fundId, ...form, accountNumber: form.accountNumber.trim(), accountName: form.accountName.trim() });
      setAdding(false);
      setForm(blank);
      await load();
    } catch (err) {
      setFormError(errorText(err));
    }
  };

  const own = accounts.filter((account) => account.fundId === fundId);

  return (
    <Box>
      <LedgerHeader title="Chart of accounts">
        {canWrite && fundId !== '' && (
          <>
            <Button variant="outlined" onClick={() => act(() => ledgerApi.setUpAccounts(fundId))}>Set up accounts</Button>
            <Button variant="contained" startIcon={<AddIcon />} onClick={() => setAdding(true)}>Add account</Button>
          </>
        )}
      </LedgerHeader>

      <Paper variant="outlined" sx={{ p: 2, mb: 2, display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <FundPicker funds={funds} value={fundId} onChange={setFundId} />
        <FormControlLabel control={<Switch checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />} label="Show inactive" />
      </Paper>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {fundId !== '' && !own.length && (
        <Alert severity="info" sx={{ mb: 2 }}>
          This fund has no accounts of its own yet. They are created when the fund's first transaction is posted, or now with "Set up accounts".
        </Alert>
      )}

      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Number</TableCell>
              <TableCell>Name</TableCell>
              <TableCell>Type</TableCell>
              <TableCell>Normal balance</TableCell>
              <TableCell>Kind</TableCell>
              <TableCell>Status</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {accounts.map((account) => (
              <TableRow key={account.id} sx={{ opacity: account.isActive ? 1 : 0.6 }}>
                <TableCell>{account.accountNumber}</TableCell>
                <TableCell>{account.accountName}</TableCell>
                <TableCell sx={{ textTransform: 'capitalize' }}>{account.accountType}</TableCell>
                <TableCell sx={{ textTransform: 'capitalize' }}>{account.normalBalance}</TableCell>
                <TableCell>{account.systemKey ? 'Starter' : account.fundId ? 'Added' : 'Shared by all funds'}</TableCell>
                <TableCell><Chip size="small" label={account.isActive ? 'Active' : 'Inactive'} color={account.isActive ? 'success' : 'default'} /></TableCell>
                <TableCell align="right">
                  {canWrite && !account.systemKey && (
                    <Button size="small" onClick={() => act(() => ledgerApi.setAccountActive(account.id, !account.isActive))}>
                      {account.isActive ? 'Deactivate' : 'Activate'}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {!accounts.length && (
              <TableRow><TableCell colSpan={7} align="center" sx={{ py: 4, color: 'text.secondary' }}>No accounts</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </TableContainer>

      <Dialog open={adding} onClose={() => setAdding(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Add account</DialogTitle>
        <DialogContent>
          {formError && <Alert severity="error" sx={{ mb: 2 }}>{formError}</Alert>}
          <TextField fullWidth label="Account number" name="accountNumber" value={form.accountNumber} sx={{ mt: 1, mb: 2 }}
            onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} />
          <TextField fullWidth label="Account name" name="accountName" value={form.accountName} sx={{ mb: 2 }}
            onChange={(e) => setForm({ ...form, accountName: e.target.value })} />
          <TextField select fullWidth label="Type" name="accountType" value={form.accountType} sx={{ mb: 2 }}
            onChange={(e) => setForm({ ...form, accountType: e.target.value as Account['accountType'] })}>
            {TYPES.map((type) => <MenuItem key={type} value={type} sx={{ textTransform: 'capitalize' }}>{type}</MenuItem>)}
          </TextField>
          <TextField fullWidth label="Description" name="description" value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAdding(false)}>Cancel</Button>
          <Button variant="contained" disabled={!form.accountNumber.trim() || !form.accountName.trim()} onClick={add}>Add account</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default ChartOfAccounts;
