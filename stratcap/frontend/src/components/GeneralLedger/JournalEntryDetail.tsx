// One journal entry: its lines, where it came from, and what can still be done with it.
// A draft can be edited, posted or deleted. A posted entry can only be reversed, which adds a
// mirror entry and keeps the original.
import React, { useCallback, useEffect, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Grid, Link, Paper, Table, TableBody, TableCell,
  TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import {
  Entry, LedgerHeader, StatusChip, errorText, formatDay, ledgerApi, money, sourceLabel, sourcePath, today, useCanWrite, useLedgerFund,
} from './ledgerShared';

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <Grid size={{ xs: 12, sm: 6, md: 3 }}>
    <Typography variant="caption" color="text.secondary" display="block">{label}</Typography>
    <Typography variant="body1" component="div">{children}</Typography>
  </Grid>
);

const JournalEntryDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const canWrite = useCanWrite();
  const { funds } = useLedgerFund();
  const [entry, setEntry] = useState<Entry>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(today());

  const load = useCallback(async () => {
    try {
      setError('');
      setEntry(await ledgerApi.entry(id!));
    } catch (err) {
      setError(errorText(err));
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (!entry) {
    return <Box><LedgerHeader title="Journal entry" />{error && <Alert severity="error">{error}</Alert>}</Box>;
  }

  const fund = funds.find((row) => row.id === entry.fundId);
  const link = sourcePath(entry);
  const automatic = Boolean(entry.sourceEvent);
  const isReversal = Boolean(entry.metadata?.reversalOf);

  return (
    <Box>
      <LedgerHeader title={`Entry ${entry.entryNumber}`}>
        <Button onClick={() => navigate('/general-ledger/journal-entries')}>Back to journal</Button>
        {canWrite && entry.status === 'draft' && (
          <>
            <Button variant="outlined" disabled={busy} onClick={() => navigate(`/general-ledger/journal-entries/${entry.id}/edit`)}>Edit</Button>
            <Button variant="outlined" color="error" disabled={busy}
              onClick={() => run(async () => { await ledgerApi.deleteEntry(entry.id); navigate('/general-ledger/journal-entries'); })}>
              Delete draft
            </Button>
            <Button variant="contained" color="success" disabled={busy} onClick={() => run(async () => setEntry(await ledgerApi.postEntry(entry.id)))}>Post</Button>
          </>
        )}
        {canWrite && entry.status === 'posted' && !isReversal && (
          <Button variant="contained" color="warning" disabled={busy} onClick={() => setReversing(true)}>Reverse</Button>
        )}
      </LedgerHeader>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {entry.status === 'reversed' && entry.reversalEntry && (
        <Alert severity="info" sx={{ mb: 2 }}>
          Reversed by{' '}
          <Link component={RouterLink} to={`/general-ledger/journal-entries/${entry.reversalEntry.id}`}>{entry.reversalEntry.entryNumber}</Link>
          {entry.reversalReason ? `: ${entry.reversalReason}` : ''}
        </Alert>
      )}
      {isReversal && (
        <Alert severity="info" sx={{ mb: 2 }}>
          This entry reverses{' '}
          <Link component={RouterLink} to={`/general-ledger/journal-entries/${entry.metadata!.reversalOf}`}>
            {entry.metadata!.reversalOfNumber ?? `entry ${entry.metadata!.reversalOf}`}
          </Link>.
        </Alert>
      )}

      <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Grid container spacing={2}>
          <Field label="Date">{formatDay(entry.entryDate)}</Field>
          <Field label="Status"><StatusChip status={entry.status} /></Field>
          <Field label="Fund">{fund ? `${fund.name} (${fund.code})` : entry.fundId ? `Fund ${entry.fundId}` : 'Shared (no fund)'}</Field>
          <Field label="Source">
            {link ? <Link component={RouterLink} to={link}>{sourceLabel(entry)}</Link> : sourceLabel(entry)}
            {automatic && !isReversal && <Typography variant="caption" color="text.secondary" display="block">Posted automatically</Typography>}
          </Field>
          <Grid size={{ xs: 12, md: 9 }}>
            <Typography variant="caption" color="text.secondary" display="block">Description</Typography>
            <Typography variant="body1">{entry.description}</Typography>
          </Grid>
          <Field label="Reference">{entry.reference || '-'}</Field>
        </Grid>
      </Paper>

      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Account</TableCell>
              <TableCell>Investor</TableCell>
              <TableCell>Line description</TableCell>
              <TableCell align="right">Debit</TableCell>
              <TableCell align="right">Credit</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {(entry.lineItems ?? []).map((line) => (
              <TableRow key={line.id}>
                <TableCell>{line.glAccount?.accountNumber} {line.glAccount?.accountName}</TableCell>
                <TableCell>{line.investorName ?? ''}</TableCell>
                <TableCell>{line.description ?? ''}</TableCell>
                <TableCell align="right">{Number(line.debitAmount) ? money(line.debitAmount) : ''}</TableCell>
                <TableCell align="right">{Number(line.creditAmount) ? money(line.creditAmount) : ''}</TableCell>
              </TableRow>
            ))}
            <TableRow>
              <TableCell colSpan={3}><strong>Total</strong></TableCell>
              <TableCell align="right"><strong>{money(entry.totalDebitAmount)}</strong></TableCell>
              <TableCell align="right"><strong>{money(entry.totalDebitAmount)}</strong></TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </TableContainer>

      <Dialog open={reversing} onClose={() => setReversing(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Reverse {entry.entryNumber}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 2 }}>
            A mirror entry is posted with the debits and credits swapped. This entry stays in the ledger, marked reversed.
          </Typography>
          {automatic && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              This entry was posted automatically. Reversing it here changes the ledger only; it does not undo the {sourceLabel(entry).toLowerCase()} it came from.
            </Alert>
          )}
          <TextField fullWidth label="Reason" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} sx={{ mb: 2, mt: 1 }} />
          <TextField fullWidth type="date" label="Reversal date" name="reversalDate" value={date} onChange={(e) => setDate(e.target.value)} InputLabelProps={{ shrink: true }} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setReversing(false)}>Cancel</Button>
          <Button variant="contained" color="warning" disabled={busy || !reason.trim() || !date}
            onClick={() => run(async () => {
              const mirror = await ledgerApi.reverseEntry(entry.id, { reason: reason.trim(), date });
              setReversing(false);
              navigate(`/general-ledger/journal-entries/${mirror.id}`);
            }).finally(() => setReversing(false))}>
            Post reversal
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default JournalEntryDetail;
