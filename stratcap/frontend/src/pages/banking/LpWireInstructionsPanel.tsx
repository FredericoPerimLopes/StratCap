import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Card, CardContent, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Stack,
  Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { apiErrorMessage } from '../../utils/apiData';
import bankingAPI, { BankDetailsInput, MaskedBankAccount, WireChangeStatus, WireChangeView } from '../../services/bankingApi';
import BankDetailsFields, { bankDetailsPayload, emptyBankDetails, RAIL_LABELS } from './BankDetailsFields';

const STATUS_TEXT: Record<WireChangeStatus, string> = {
  pending_callback: 'Received - we will call you on a number we already hold',
  pending_approval: 'Verified by phone - awaiting internal approval',
  approval_failed: 'Under internal review',
  activated: 'Active',
  rejected: 'Declined',
  cancelled: 'Cancelled',
};

/** Self-contained LP view: masked instructions on file, change request form, request status. */
const LpWireInstructionsPanel: React.FC = () => {
  const [accounts, setAccounts] = useState<MaskedBankAccount[]>([]);
  const [requests, setRequests] = useState<WireChangeView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<BankDetailsInput>(emptyBankDetails());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [a, r] = await Promise.all([bankingAPI.lpAccounts(), bankingAPI.lpWireChanges()]);
      setAccounts(a);
      setRequests(r);
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not load your payment instructions'));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await bankingAPI.lpRequestWireChange({ ...bankDetailsPayload(details), reason });
      setNotice(res.message ?? 'Request received.');
      setOpen(false);
      setDetails(emptyBankDetails());
      setReason('');
      await load();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const active = accounts.filter((a) => a.status === 'active');

  return (
    <Card>
      <CardContent>
        <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
          <Typography variant="h6">Payment instructions</Typography>
          <Button variant="outlined" onClick={() => setOpen(true)}>Request a change</Button>
        </Stack>
        {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
        {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice(null)}>{notice}</Alert>}
        <Alert severity="info" sx={{ mb: 2 }}>
          For your protection we confirm every change by calling you on a phone number already on file, and no payment goes to a new account for a short period after it is activated. We will never ask you to confirm bank details by email.
        </Alert>
        {active.length === 0 ? (
          <Typography variant="body2" sx={{ mb: 2 }}>No payment instructions on file.</Typography>
        ) : (
          <Table size="small" sx={{ mb: 2 }}>
            <TableHead><TableRow><TableCell>Currency</TableCell><TableCell>Method</TableCell><TableCell>Bank</TableCell><TableCell>Account</TableCell><TableCell>Status</TableCell></TableRow></TableHead>
            <TableBody>
              {active.map((a) => (
                <TableRow key={a.id}>
                  <TableCell>{a.currency}</TableCell>
                  <TableCell>{RAIL_LABELS[a.paymentRail]}</TableCell>
                  <TableCell>{a.bankName}</TableCell>
                  <TableCell>{a.accountNumberMasked ?? a.ibanMasked}</TableCell>
                  <TableCell>{a.inCoolingOff ? `Active - payments from ${new Date(a.coolingOffUntil!).toLocaleString()}` : 'Active'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {requests.length > 0 && (
          <Box>
            <Typography variant="subtitle2" gutterBottom>Your change requests</Typography>
            <Table size="small">
              <TableHead><TableRow><TableCell>Submitted</TableCell><TableCell>New account</TableCell><TableCell>Status</TableCell></TableRow></TableHead>
              <TableBody>
                {requests.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>{new Date(r.createdAt).toLocaleDateString()}</TableCell>
                    <TableCell>{r.newAccount ? `${r.newAccount.bankName} ${r.newAccount.accountNumberMasked ?? r.newAccount.ibanMasked ?? ''} (${r.currency})` : r.currency}</TableCell>
                    <TableCell><Chip size="small" label={STATUS_TEXT[r.status]} color={r.status === 'activated' ? 'success' : r.status === 'rejected' ? 'error' : 'default'} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        )}
      </CardContent>
      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>Request new payment instructions</DialogTitle>
        <DialogContent>
          <Box sx={{ mt: 1 }}>
            <BankDetailsFields value={details} onChange={setDetails} />
            <TextField fullWidth sx={{ mt: 2 }} label="Reason for the change" value={reason} onChange={(e) => setReason(e.target.value)} multiline minRows={2} required />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="contained" disabled={busy || reason.trim().length < 3} onClick={submit}>Submit</Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
};

export default LpWireInstructionsPanel;
