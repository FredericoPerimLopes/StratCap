// A hand-written journal entry: new, or a draft being edited. Debits must equal credits to the
// cent before it can be saved. Posted entries are not edited here; they are reversed.
import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Alert, Box, Button, Chip, Grid, IconButton, MenuItem, Paper, Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  TextField, Typography,
} from '@mui/material';
import { Add as AddIcon, Delete as DeleteIcon } from '@mui/icons-material';
import { Account, FundPicker, LedgerHeader, errorText, ledgerApi, money, sumCents, today, useLedgerFund } from './ledgerShared';

interface Line { key: number; glAccountId: number | ''; debitAmount: string; creditAmount: string; description: string }

let nextKey = 1;
const blankLine = (): Line => ({ key: nextKey++, glAccountId: '', debitAmount: '', creditAmount: '', description: '' });

const JournalEntryForm: React.FC = () => {
  const navigate = useNavigate();
  const { id } = useParams<{ id?: string }>();
  const { funds, fundId, setFundId } = useLedgerFund();
  const [entryDate, setEntryDate] = useState(today());
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');
  const [lines, setLines] = useState<Line[]>(() => [blankLine(), blankLine()]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [error, setError] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    ledgerApi.entry(id).then((entry) => {
      if (entry.status !== 'draft') {
        navigate(`/general-ledger/journal-entries/${entry.id}`, { replace: true });
        return;
      }
      setFundId(entry.fundId ?? '');
      setEntryDate(entry.entryDate);
      setDescription(entry.description);
      setReference(entry.reference ?? '');
      setLines((entry.lineItems ?? []).map((line) => ({
        key: nextKey++,
        glAccountId: line.glAccountId,
        debitAmount: Number(line.debitAmount) ? Number(line.debitAmount).toFixed(2) : '',
        creditAmount: Number(line.creditAmount) ? Number(line.creditAmount).toFixed(2) : '',
        description: line.description ?? '',
      })));
    }).catch((err) => setError(errorText(err)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    // A fund's entry uses its own accounts and the shared ones; an entry without a fund, the shared ones only.
    ledgerApi.accounts(fundId)
      .then((list) => setAccounts(fundId ? list : list.filter((account) => !account.fundId)))
      .catch((err) => setError(errorText(err)));
  }, [fundId]);

  const setLine = (key: number, change: Partial<Line>) =>
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...change } : line)));
  const debits = sumCents(lines.map((line) => line.debitAmount));
  const credits = sumCents(lines.map((line) => line.creditAmount));
  const balanced = debits === credits && debits > 0;

  const problem = (): string => {
    if (!description.trim()) return 'A description is required';
    if (!entryDate) return 'An entry date is required';
    if (lines.some((line) => !line.glAccountId)) return 'Every line needs a GL account';
    if (lines.some((line) => !Number(line.debitAmount) === !Number(line.creditAmount))) return 'Every line needs a debit or a credit, not both';
    if (!balanced) return `The entry does not balance: debits ${money(debits)}, credits ${money(credits)}`;
    return '';
  };

  const save = async (post: boolean) => {
    setSubmitted(true);
    const refusal = problem();
    setError(refusal);
    if (refusal) return;
    setBusy(true);
    try {
      const body = {
        fundId: fundId || null,
        entryDate,
        description: description.trim(),
        reference: reference.trim() || null,
        lineItems: lines.map((line) => ({
          glAccountId: line.glAccountId,
          debitAmount: line.debitAmount || '0',
          creditAmount: line.creditAmount || '0',
          description: line.description || null,
        })),
      };
      let saved = id ? await ledgerApi.updateEntry(id, body) : await ledgerApi.createEntry({ ...body, post });
      if (id && post) saved = await ledgerApi.postEntry(id);
      navigate(`/general-ledger/journal-entries/${saved.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box>
      <LedgerHeader title={id ? 'Edit draft entry' : 'New journal entry'} />
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Grid container spacing={2}>
          <Grid size={{ xs: 12, md: 4 }}>
            <FundPicker funds={funds} value={fundId} allLabel="No fund (shared accounts only)"
              onChange={(value) => { setFundId(value); setLines((current) => current.map((line) => ({ ...line, glAccountId: '' }))); }} />
          </Grid>
          <Grid size={{ xs: 12, md: 4 }}>
            <TextField fullWidth size="small" type="date" label="Entry date" name="entryDate" value={entryDate}
              onChange={(e) => setEntryDate(e.target.value)} InputLabelProps={{ shrink: true }} />
          </Grid>
          <Grid size={{ xs: 12, md: 4 }}>
            <TextField fullWidth size="small" label="Reference" name="reference" value={reference} onChange={(e) => setReference(e.target.value)}
              placeholder="Invoice or wire number" />
          </Grid>
          <Grid size={12}>
            <TextField fullWidth size="small" label="Description" name="description" value={description} onChange={(e) => setDescription(e.target.value)}
              error={submitted && !description.trim()} />
          </Grid>
        </Grid>
      </Paper>

      {fundId !== '' && !accounts.some((account) => account.fundId === fundId) && (
        <Alert severity="info" sx={{ mb: 2 }}
          action={<Button color="inherit" size="small" onClick={() => ledgerApi.setUpAccounts(fundId).then(setAccounts).catch((err) => setError(errorText(err)))}>Set up accounts</Button>}>
          This fund has no accounts of its own yet.
        </Alert>
      )}

      <TableContainer component={Paper} variant="outlined" sx={{ mb: 2 }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>GL account</TableCell>
              <TableCell align="right">Debit</TableCell>
              <TableCell align="right">Credit</TableCell>
              <TableCell>Line description</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {lines.map((line) => (
              <TableRow key={line.key}>
                <TableCell sx={{ minWidth: 280 }}>
                  <TextField select fullWidth size="small" value={line.glAccountId} error={submitted && !line.glAccountId}
                    onChange={(e) => setLine(line.key, { glAccountId: Number(e.target.value) })}>
                    {accounts.map((account) => (
                      <MenuItem key={account.id} value={account.id}>{account.accountNumber} - {account.accountName}</MenuItem>
                    ))}
                  </TextField>
                </TableCell>
                <TableCell align="right">
                  <TextField size="small" type="number" value={line.debitAmount} sx={{ width: 140 }} inputProps={{ min: 0, step: '0.01' }}
                    onChange={(e) => setLine(line.key, { debitAmount: e.target.value, ...(e.target.value && { creditAmount: '' }) })} />
                </TableCell>
                <TableCell align="right">
                  <TextField size="small" type="number" value={line.creditAmount} sx={{ width: 140 }} inputProps={{ min: 0, step: '0.01' }}
                    onChange={(e) => setLine(line.key, { creditAmount: e.target.value, ...(e.target.value && { debitAmount: '' }) })} />
                </TableCell>
                <TableCell>
                  <TextField size="small" fullWidth value={line.description} onChange={(e) => setLine(line.key, { description: e.target.value })} />
                </TableCell>
                <TableCell align="center">
                  <IconButton size="small" aria-label="Remove line" disabled={lines.length <= 2}
                    onClick={() => setLines((current) => current.filter((row) => row.key !== line.key))}>
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                </TableCell>
              </TableRow>
            ))}
            <TableRow>
              <TableCell><Button size="small" startIcon={<AddIcon />} onClick={() => setLines((current) => [...current, blankLine()])}>Add line</Button></TableCell>
              <TableCell align="right"><strong>{money(debits)}</strong></TableCell>
              <TableCell align="right"><strong>{money(credits)}</strong></TableCell>
              <TableCell colSpan={2}>
                <Chip size="small" label={balanced ? 'Balanced' : `Out of balance by ${money(Math.abs(debits - credits))}`} color={balanced ? 'success' : 'error'} />
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </TableContainer>

      <Box sx={{ display: 'flex', gap: 2, justifyContent: 'flex-end', alignItems: 'center' }}>
        <Typography variant="body2" color="text.secondary" sx={{ mr: 'auto' }}>
          A draft does not count in the trial balance until it is posted. A posted entry cannot be edited, only reversed.
        </Typography>
        <Button disabled={busy} onClick={() => navigate(id ? `/general-ledger/journal-entries/${id}` : '/general-ledger/journal-entries')}>Cancel</Button>
        <Button type="submit" variant="outlined" disabled={busy} onClick={() => save(false)}>{id ? 'Save draft' : 'Save as draft'}</Button>
        <Button variant="contained" color="success" disabled={busy} onClick={() => save(true)}>Save and post</Button>
      </Box>
    </Box>
  );
};

export default JournalEntryForm;
