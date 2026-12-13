import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Link, MenuItem, Stack,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { Add as AddIcon, Refresh as RefreshIcon } from '@mui/icons-material';
import { investorAPI } from '../../services/api';
import { apiErrorMessage, asList } from '../../utils/apiData';
import bankingAPI, { BankDetailsInput, MaskedBankAccount, WireChangeStatus, WireChangeView } from '../../services/bankingApi';
import BankDetailsFields, { bankDetailsPayload, emptyBankDetails, RAIL_LABELS } from './BankDetailsFields';

const STATUS_COLOR: Record<WireChangeStatus, 'default' | 'warning' | 'info' | 'success' | 'error'> = {
  pending_callback: 'warning',
  pending_approval: 'info',
  approval_failed: 'error',
  activated: 'success',
  rejected: 'error',
  cancelled: 'default',
};

const accountLabel = (a: MaskedBankAccount | null) =>
  a ? `${a.bankName} ${a.accountNumberMasked ?? a.ibanMasked ?? ''} (${a.paymentRail.toUpperCase()} ${a.currency})` : '—';

interface Props {
  canDecide: boolean;
}

const WireInstructionsTab: React.FC<Props> = ({ canDecide }) => {
  const [investors, setInvestors] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<MaskedBankAccount[]>([]);
  const [requests, setRequests] = useState<WireChangeView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [newInvestor, setNewInvestor] = useState<number | ''>('');
  const [newReason, setNewReason] = useState('');
  const [details, setDetails] = useState<BankDetailsInput>(emptyBankDetails());
  const [callbackFor, setCallbackFor] = useState<WireChangeView | null>(null);
  const [callback, setCallback] = useState({ contactId: '', contactName: '', calledAt: '', outcome: 'confirmed', notes: '' });
  const [rejectFor, setRejectFor] = useState<WireChangeView | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [busy, setBusy] = useState(false);

  const investorName = useMemo(() => {
    const map = new Map(investors.map((i) => [Number(i.id), i.name as string]));
    return (id: number) => map.get(id) ?? `Investor ${id}`;
  }, [investors]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [inv, accts, reqs] = await Promise.all([
        investorAPI.getAll({ limit: 500 }).then((r) => asList(r.data)),
        bankingAPI.listAccounts(),
        bankingAPI.listWireChanges(),
      ]);
      setInvestors(inv);
      setAccounts(accts);
      setRequests(reqs);
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not load wire instructions'));
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const run = async (fn: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setNotice(success);
      await load();
      return true;
    } catch (e) {
      setError(apiErrorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submitNew = async () => {
    if (!newInvestor) return;
    const ok = await run(() => bankingAPI.requestWireChange({ ...bankDetailsPayload(details), investorEntityId: Number(newInvestor), reason: newReason }),
      'Change requested. Another GP user must now call the investor back on a number already on file.');
    if (ok) { setNewOpen(false); setDetails(emptyBankDetails()); setNewReason(''); }
  };

  const submitCallback = async () => {
    if (!callbackFor) return;
    const ok = await run(() => bankingAPI.recordCallback(callbackFor.id, {
      contactId: callback.contactId,
      contactName: callback.contactName,
      calledAt: callback.calledAt ? new Date(callback.calledAt).toISOString() : undefined,
      outcome: callback.outcome as 'confirmed' | 'denied' | 'no_answer',
      notes: callback.notes || undefined,
    }), callback.outcome === 'confirmed' ? 'Callback recorded and submitted for approval. A different user must approve it in Governance.' : 'Callback recorded.');
    if (ok) setCallbackFor(null);
  };

  const submitReject = async () => {
    if (!rejectFor) return;
    const ok = await run(() => bankingAPI.rejectWireChange(rejectFor.id, rejectReason), 'Request rejected; the investor contacts on file were notified.');
    if (ok) { setRejectFor(null); setRejectReason(''); }
  };

  const phones = (callbackFor?.contactsOnFile ?? []).filter((c) => c.kind === 'phone');
  const visibleAccounts = accounts.filter((a) => a.status === 'active' || a.status === 'pending_verification');

  return (
    <Box>
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice(null)}>{notice}</Alert>}
      <Stack direction="row" spacing={1} sx={{ mb: 2 }}>
        <Button variant="contained" startIcon={<AddIcon />} onClick={() => setNewOpen(true)}>Request change for an investor</Button>
        <Button startIcon={<RefreshIcon />} onClick={load}>Refresh</Button>
      </Stack>

      <Typography variant="h6" gutterBottom>Change requests</Typography>
      <TableContainer sx={{ mb: 4 }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>#</TableCell><TableCell>Investor</TableCell><TableCell>New instructions</TableCell><TableCell>Replaces</TableCell>
              <TableCell>Source</TableCell><TableCell>Status</TableCell><TableCell>Approval</TableCell><TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {requests.length === 0 && <TableRow><TableCell colSpan={8}>No change requests.</TableCell></TableRow>}
            {requests.map((r) => (
              <TableRow key={r.id}>
                <TableCell>{r.id}</TableCell>
                <TableCell>{investorName(r.investorEntityId)}</TableCell>
                <TableCell>{accountLabel(r.newAccount)}</TableCell>
                <TableCell>{accountLabel(r.previousAccount)}</TableCell>
                <TableCell>{r.requestSource === 'lp' ? 'LP portal' : 'GP staff'}</TableCell>
                <TableCell>
                  <Chip size="small" label={r.status.replace(/_/g, ' ')} color={STATUS_COLOR[r.status]} />
                  {r.approvalError && <Typography variant="caption" color="error" display="block">{r.approvalError}</Typography>}
                </TableCell>
                <TableCell>
                  {r.approvalRequestId ? <Link component={RouterLink} to="/governance">Request #{r.approvalRequestId}</Link> : '—'}
                </TableCell>
                <TableCell align="right">
                  <Stack direction="row" spacing={1} justifyContent="flex-end">
                    {r.status === 'pending_callback' && (
                      <Button size="small" onClick={() => { setCallbackFor(r); setCallback({ contactId: '', contactName: '', calledAt: '', outcome: 'confirmed', notes: '' }); }}>Record callback</Button>
                    )}
                    {r.status === 'approval_failed' && (
                      <Button size="small" disabled={busy} onClick={() => run(() => bankingAPI.resubmitWireChange(r.id), 'Resubmitted for approval.')}>Resubmit</Button>
                    )}
                    {canDecide && ['pending_callback', 'pending_approval', 'approval_failed'].includes(r.status) && (
                      <Button size="small" color="error" onClick={() => setRejectFor(r)}>Reject</Button>
                    )}
                  </Stack>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <Typography variant="h6" gutterBottom>Bank accounts on file (masked)</Typography>
      <TableContainer>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Investor</TableCell><TableCell>Currency</TableCell><TableCell>Method</TableCell><TableCell>Bank</TableCell>
              <TableCell>Account</TableCell><TableCell>Routing / BIC</TableCell><TableCell>Status</TableCell><TableCell>Payable from</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {visibleAccounts.length === 0 && <TableRow><TableCell colSpan={8}>No bank accounts on file.</TableCell></TableRow>}
            {visibleAccounts.map((a) => (
              <TableRow key={a.id}>
                <TableCell>{investorName(a.investorEntityId)}</TableCell>
                <TableCell>{a.currency}</TableCell>
                <TableCell>{RAIL_LABELS[a.paymentRail]}</TableCell>
                <TableCell>{a.bankName} ({a.bankCountry})</TableCell>
                <TableCell>{a.accountNumberMasked ?? a.ibanMasked ?? '—'}</TableCell>
                <TableCell>{a.routingNumberMasked ?? a.swiftBic ?? '—'}</TableCell>
                <TableCell><Chip size="small" label={a.status.replace(/_/g, ' ')} color={a.status === 'active' ? 'success' : 'warning'} /></TableCell>
                <TableCell>{a.status !== 'active' ? '—' : a.inCoolingOff ? `Cooling-off until ${new Date(a.coolingOffUntil!).toLocaleString()}` : 'Now'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <Dialog open={newOpen} onClose={() => setNewOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>Request new wire instructions on behalf of an investor</DialogTitle>
        <DialogContent>
          <Alert severity="info" sx={{ my: 1 }}>
            You cannot verify or approve a change you request: a second GP user calls the investor back on a phone number already on file, and a third approves.
          </Alert>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField select label="Investor" value={newInvestor} onChange={(e) => setNewInvestor(Number(e.target.value))}>
              {investors.map((i) => <MenuItem key={i.id} value={i.id}>{i.name}</MenuItem>)}
            </TextField>
            <BankDetailsFields value={details} onChange={setDetails} />
            <TextField label="Reason for the change" value={newReason} onChange={(e) => setNewReason(e.target.value)} multiline minRows={2} required />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setNewOpen(false)}>Cancel</Button>
          <Button variant="contained" disabled={busy || !newInvestor || newReason.trim().length < 3} onClick={submitNew}>Submit request</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(callbackFor)} onClose={() => setCallbackFor(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Record callback verification</DialogTitle>
        <DialogContent>
          <Alert severity="warning" sx={{ my: 1 }}>
            Call only a number that was on file before this request. Never use contact details supplied with the change request or in an email.
          </Alert>
          {callbackFor && <Typography variant="body2" sx={{ mb: 2 }}>New instructions: {accountLabel(callbackFor.newAccount)}. Reason given: {callbackFor.reason}</Typography>}
          {phones.length === 0 && <Alert severity="error">No phone number was on file when this request was made. Reject it and ask for the contact record to be updated first.</Alert>}
          <Stack spacing={2}>
            <TextField select label="Number called (on file)" value={callback.contactId} onChange={(e) => setCallback({ ...callback, contactId: e.target.value })}>
              {phones.map((p) => <MenuItem key={p.id} value={p.id}>{p.label}: {p.value} ({p.source})</MenuItem>)}
            </TextField>
            <TextField label="Person spoken to" value={callback.contactName} onChange={(e) => setCallback({ ...callback, contactName: e.target.value })} />
            <TextField type="datetime-local" label="Called at" InputLabelProps={{ shrink: true }} value={callback.calledAt} onChange={(e) => setCallback({ ...callback, calledAt: e.target.value })} helperText="Leave empty for now" />
            <TextField select label="Outcome" value={callback.outcome} onChange={(e) => setCallback({ ...callback, outcome: e.target.value })}>
              <MenuItem value="confirmed">Investor confirmed the change</MenuItem>
              <MenuItem value="denied">Investor denied making this request</MenuItem>
              <MenuItem value="no_answer">No answer / could not verify</MenuItem>
            </TextField>
            <TextField label="Notes" value={callback.notes} onChange={(e) => setCallback({ ...callback, notes: e.target.value })} multiline minRows={2} />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCallbackFor(null)}>Cancel</Button>
          <Button variant="contained" disabled={busy || !callback.contactId || callback.contactName.trim().length < 2} onClick={submitCallback}>Record</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(rejectFor)} onClose={() => setRejectFor(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Reject wire change #{rejectFor?.id}</DialogTitle>
        <DialogContent>
          <TextField fullWidth sx={{ mt: 1 }} label="Reason" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} multiline minRows={2} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRejectFor(null)}>Cancel</Button>
          <Button color="error" variant="contained" disabled={busy || rejectReason.trim().length < 3} onClick={submitReject}>Reject</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default WireInstructionsTab;
