import React, { useCallback, useEffect, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Link, MenuItem, Stack,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { Add as AddIcon, Refresh as RefreshIcon } from '@mui/icons-material';
import { capitalActivityAPI, fundAPI } from '../../services/api';
import { apiErrorMessage, asList, formatMoney } from '../../utils/apiData';
import bankingAPI, { BatchPreview, PaymentBatchStatus, PaymentBatchView, PaymentException, PaymentFileFormat, PaymentSourceType } from '../../services/bankingApi';

const STATUS_COLOR: Record<PaymentBatchStatus, 'default' | 'warning' | 'info' | 'success' | 'error' | 'primary'> = {
  draft: 'default',
  pending_approval: 'warning',
  released: 'info',
  sent: 'primary',
  partially_settled: 'info',
  settled: 'success',
  closed_with_returns: 'error',
  cancelled: 'error',
};

const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

const ExceptionsTable: React.FC<{ exceptions: PaymentException[] }> = ({ exceptions }) => (
  exceptions.length === 0 ? <Typography variant="body2">No exceptions.</Typography> : (
    <Table size="small">
      <TableHead><TableRow><TableCell>Investor</TableCell><TableCell align="right">Amount</TableCell><TableCell>Reason</TableCell><TableCell>Detail</TableCell></TableRow></TableHead>
      <TableBody>
        {exceptions.map((e) => (
          <TableRow key={`${e.investorEntityId}-${e.reason}`}>
            <TableCell>{e.investorName ?? e.investorEntityId}</TableCell>
            <TableCell align="right">{formatMoney(e.amount, e.currency)}</TableCell>
            <TableCell><Chip size="small" color="warning" label={e.reason.replace(/_/g, ' ')} /></TableCell>
            <TableCell>{e.detail}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
);

const PaymentBatchesTab: React.FC<{ canRelease: boolean }> = ({ canRelease }) => {
  const [funds, setFunds] = useState<any[]>([]);
  const [batches, setBatches] = useState<PaymentBatchView[]>([]);
  const [selected, setSelected] = useState<PaymentBatchView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({ fundId: '' as number | '', sourceType: 'capital_activity' as PaymentSourceType, sourceId: '' as number | '', format: 'nacha' as PaymentFileFormat, requestedExecutionDate: tomorrow() });
  const [distributions, setDistributions] = useState<any[]>([]);
  const [preview, setPreview] = useState<BatchPreview | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const load = useCallback(async () => {
    try {
      const [f, b] = await Promise.all([fundAPI.getAll({ limit: 100 } as any).then((r) => asList(r.data)), bankingAPI.listBatches()]);
      setFunds(f);
      setBatches(b);
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not load payment batches'));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    setDistributions([]);
    if (!form.fundId || form.sourceType !== 'capital_activity') return;
    capitalActivityAPI.getAll({ fundId: Number(form.fundId), eventType: 'distribution', limit: 100 })
      .then((r) => setDistributions(asList(r.data).filter((a: any) => ['approved', 'completed'].includes(a.status))))
      .catch(() => setDistributions([]));
  }, [form.fundId, form.sourceType]);

  const openBatch = async (id: number) => {
    try {
      setSelected(await bankingAPI.getBatch(id));
    } catch (e) {
      setError(apiErrorMessage(e));
    }
  };

  const run = async (fn: () => Promise<unknown>, success: string, refreshId?: number) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setNotice(success);
      await load();
      if (refreshId) await openBatch(refreshId);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const request = () => ({ sourceType: form.sourceType, sourceId: Number(form.sourceId), format: form.format, requestedExecutionDate: form.requestedExecutionDate });

  const doPreview = async () => {
    setError(null);
    try {
      setPreview(await bankingAPI.previewBatch(request()));
    } catch (e) {
      setError(apiErrorMessage(e));
    }
  };

  const doCreate = async () => {
    setBusy(true);
    setError(null);
    try {
      const batch = await bankingAPI.createBatch(request());
      setCreateOpen(false);
      setPreview(null);
      setNotice(`Draft batch ${batch.reference} created with ${batch.instructionCount} payments.`);
      await load();
      setSelected(await bankingAPI.getBatch(batch.id));
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const download = async (id: number) => {
    try {
      const link = await bankingAPI.fileUrl(id);
      window.open(link.url, '_blank', 'noopener');
      setNotice(`Download link issued (expires ${new Date(link.expiresAt).toLocaleTimeString()}). SHA-256 ${link.fileSha256}`);
    } catch (e) {
      setError(apiErrorMessage(e));
    }
  };

  const fundName = (id: number) => funds.find((f) => Number(f.id) === id)?.name ?? `Fund ${id}`;

  return (
    <Box>
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice(null)}>{notice}</Alert>}
      <Stack direction="row" spacing={1} sx={{ mb: 2 }}>
        {canRelease && <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>New batch from distribution</Button>}
        <Button startIcon={<RefreshIcon />} onClick={load}>Refresh</Button>
      </Stack>
      <TableContainer>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Reference</TableCell><TableCell>Fund</TableCell><TableCell>Format</TableCell><TableCell align="right">Total</TableCell>
              <TableCell align="right">Payments</TableCell><TableCell align="right">Exceptions</TableCell><TableCell>Execution date</TableCell><TableCell>Status</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {batches.length === 0 && <TableRow><TableCell colSpan={8}>No payment batches yet.</TableCell></TableRow>}
            {batches.map((b) => (
              <TableRow key={b.id} hover sx={{ cursor: 'pointer' }} onClick={() => openBatch(b.id)}>
                <TableCell>{b.reference}</TableCell>
                <TableCell>{fundName(b.fundId)}</TableCell>
                <TableCell>{b.format === 'nacha' ? 'NACHA' : 'pain.001'}</TableCell>
                <TableCell align="right">{formatMoney(b.totalAmount, b.currency)}</TableCell>
                <TableCell align="right">{b.instructionCount}</TableCell>
                <TableCell align="right">{b.exceptions?.length ?? 0}</TableCell>
                <TableCell>{b.requestedExecutionDate}</TableCell>
                <TableCell><Chip size="small" label={b.status.replace(/_/g, ' ')} color={STATUS_COLOR[b.status]} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>New payment batch</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField select label="Fund" value={form.fundId} onChange={(e) => setForm({ ...form, fundId: Number(e.target.value), sourceId: '' })}>
              {funds.map((f) => <MenuItem key={f.id} value={f.id}>{f.name}</MenuItem>)}
            </TextField>
            <TextField select label="Pay" value={form.sourceType} onChange={(e) => setForm({ ...form, sourceType: e.target.value as PaymentSourceType, sourceId: '' })}>
              <MenuItem value="capital_activity">An approved distribution (PE / real estate)</MenuItem>
              <MenuItem value="waterfall_calculation">An approved waterfall calculation</MenuItem>
            </TextField>
            {form.sourceType === 'capital_activity' ? (
              <TextField select label="Distribution" value={form.sourceId} onChange={(e) => setForm({ ...form, sourceId: Number(e.target.value) })} helperText={form.fundId && distributions.length === 0 ? 'No approved distributions for this fund' : ' '}>
                {distributions.map((d) => <MenuItem key={d.id} value={d.id}>{d.eventNumber} - {formatMoney(d.totalAmount, d.currency)} ({d.status})</MenuItem>)}
              </TextField>
            ) : (
              <TextField label="Waterfall calculation id" type="number" value={form.sourceId} onChange={(e) => setForm({ ...form, sourceId: Number(e.target.value) })} />
            )}
            <TextField select label="Bank file format" value={form.format} onChange={(e) => setForm({ ...form, format: e.target.value as PaymentFileFormat })}>
              <MenuItem value="nacha">NACHA ACH (USD; PPD/CCD credits)</MenuItem>
              <MenuItem value="pain001">ISO 20022 pain.001.001.03 (SEPA, SWIFT, Fedwire)</MenuItem>
            </TextField>
            <TextField type="date" label="Requested execution date" InputLabelProps={{ shrink: true }} value={form.requestedExecutionDate} onChange={(e) => setForm({ ...form, requestedExecutionDate: e.target.value })} />
            {preview && (
              <Box>
                <Typography variant="subtitle2">{preview.label}: {preview.included.length} payable, total {formatMoney(preview.totalAmount, preview.currency)}</Typography>
                <ExceptionsTable exceptions={preview.exceptions} />
              </Box>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setCreateOpen(false); setPreview(null); }}>Close</Button>
          <Button disabled={!form.sourceId} onClick={doPreview}>Preview</Button>
          <Button variant="contained" disabled={busy || !form.sourceId} onClick={doCreate}>Create draft</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(selected)} onClose={() => setSelected(null)} maxWidth="lg" fullWidth>
        {selected && (
          <>
            <DialogTitle>
              Batch {selected.reference} <Chip size="small" sx={{ ml: 1 }} label={selected.status.replace(/_/g, ' ')} color={STATUS_COLOR[selected.status]} />
            </DialogTitle>
            <DialogContent>
              <Typography variant="body2" gutterBottom>
                {selected.description} · {selected.format === 'nacha' ? 'NACHA' : 'pain.001.001.03'} · {formatMoney(selected.totalAmount, selected.currency)} · execution {selected.requestedExecutionDate}
              </Typography>
              {selected.lastApprovalError && <Alert severity="error" sx={{ mb: 1 }}>Last release attempt failed: {selected.lastApprovalError}</Alert>}
              {selected.approvalRequestId && selected.status === 'pending_approval' && (
                <Alert severity="info" sx={{ mb: 1 }}>Awaiting a second approver: <Link component={RouterLink} to="/governance">approval request #{selected.approvalRequestId}</Link></Alert>
              )}
              {selected.fileSha256 && <Typography variant="body2" sx={{ mb: 1 }}>File {selected.fileName} · SHA-256 <code>{selected.fileSha256}</code></Typography>}
              <Typography variant="subtitle1" sx={{ mt: 2 }}>Payments</Typography>
              <Table size="small">
                <TableHead><TableRow><TableCell>Investor</TableCell><TableCell>Account</TableCell><TableCell>Method</TableCell><TableCell align="right">Amount</TableCell><TableCell>End-to-end id / trace</TableCell><TableCell>Status</TableCell></TableRow></TableHead>
                <TableBody>
                  {(selected.instructions ?? []).map((i) => (
                    <TableRow key={i.id}>
                      <TableCell>{i.metadata?.investorName ?? i.creditorName}</TableCell>
                      <TableCell>{i.accountMasked ?? '—'}</TableCell>
                      <TableCell>{i.paymentRail.toUpperCase()}</TableCell>
                      <TableCell align="right">{formatMoney(i.amount, i.currency)}</TableCell>
                      <TableCell><code>{i.traceNumber ?? i.endToEndId}</code></TableCell>
                      <TableCell>{i.status}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <Typography variant="subtitle1" sx={{ mt: 2 }}>Exceptions (not paid by this batch)</Typography>
              <ExceptionsTable exceptions={selected.exceptions ?? []} />
              {canRelease && ['draft', 'pending_approval', 'released'].includes(selected.status) && (
                <TextField fullWidth size="small" sx={{ mt: 2 }} label="Cancellation reason" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
              )}
            </DialogContent>
            <DialogActions>
              {canRelease && selected.status === 'draft' && (
                <Button variant="contained" disabled={busy} onClick={() => run(() => bankingAPI.submitBatch(selected.id), 'Submitted for release; a second authorised user must approve it in Governance.', selected.id)}>Submit for release</Button>
              )}
              {canRelease && selected.hasFile && selected.status !== 'cancelled' && <Button onClick={() => download(selected.id)}>Download bank file</Button>}
              {canRelease && selected.status === 'released' && (
                <Button disabled={busy} onClick={() => run(() => bankingAPI.markSent(selected.id), 'Marked as sent to the bank.', selected.id)}>Mark sent to bank</Button>
              )}
              {canRelease && ['draft', 'pending_approval', 'released'].includes(selected.status) && (
                <Button color="error" disabled={busy || cancelReason.trim().length < 3} onClick={() => run(() => bankingAPI.cancelBatch(selected.id, cancelReason), 'Batch cancelled; its payables can go into a new batch.', selected.id)}>Cancel batch</Button>
              )}
              <Button onClick={() => setSelected(null)}>Close</Button>
            </DialogActions>
          </>
        )}
      </Dialog>
    </Box>
  );
};

export default PaymentBatchesTab;
