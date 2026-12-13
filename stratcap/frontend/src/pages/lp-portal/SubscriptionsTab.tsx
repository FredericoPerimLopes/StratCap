import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  IconButton,
  MenuItem,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Delete as DeleteIcon, Download as DownloadIcon, UploadFile as UploadIcon } from '@mui/icons-material';
import { apiErrorMessage } from '../../utils/apiData';
import {
  SubscriptionCatalogue,
  SubscriptionDetail,
  SubscriptionSummary,
  subscriptionsApi,
} from '../../services/subscriptionsApi';
import {
  CommentList,
  SignatureList,
  SigningCeremonyDialog,
  StatusChip,
  downloadPdf,
  formatDateTime,
  humanize,
  money,
} from '../subscriptions/subscriptionUi';
import SubscriptionApplicationForm from './SubscriptionApplicationForm';

const KycDocuments: React.FC<{ app: SubscriptionDetail; canUpload: boolean; types: string[]; onChange: (a: SubscriptionDetail) => void; onError: (m: string | null) => void }> = ({
  app, canUpload, types, onChange, onError,
}) => {
  const [docType, setDocType] = useState(app.requiredDocuments[0] ?? types[0] ?? 'other');
  const [busy, setBusy] = useState(false);
  const have = new Set(app.documents.map((d) => d.docType));

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    onError(null);
    try {
      onChange(await subscriptionsApi.uploadDocument(app.id, file, docType));
    } catch (err) {
      onError(apiErrorMessage(err, 'Upload failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box>
      <Typography variant="subtitle1" fontWeight={600} gutterBottom>KYC documents</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Required: {app.requiredDocuments.map((t) => `${humanize(t)}${have.has(t) ? ' ✓' : ''}`).join(', ') || 'none'}
      </Typography>
      <TableContainer component={Paper} variant="outlined" sx={{ mb: 1 }}>
        <Table size="small" aria-label="KYC documents">
          <TableHead><TableRow><TableCell>Type</TableCell><TableCell>File</TableCell><TableCell>Uploaded</TableCell><TableCell align="right" /></TableRow></TableHead>
          <TableBody>
            {app.documents.length === 0 ? (
              <TableRow><TableCell colSpan={4}><Typography variant="body2" color="text.secondary">No documents uploaded.</Typography></TableCell></TableRow>
            ) : app.documents.map((d) => (
              <TableRow key={d.documentId}>
                <TableCell>{humanize(d.docType)}</TableCell>
                <TableCell>{d.filename}</TableCell>
                <TableCell>{formatDateTime(d.uploadedAt)}</TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                  <Tooltip title="Download">
                    <IconButton size="small" aria-label={`Download ${d.filename}`} onClick={async () => onError(await downloadPdf(() => subscriptionsApi.downloadDocument(app.id, d.documentId), d.filename))}>
                      <DownloadIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  {canUpload && (
                    <Tooltip title="Remove">
                      <IconButton size="small" aria-label={`Remove ${d.filename}`} onClick={async () => {
                        try { onChange(await subscriptionsApi.removeDocument(app.id, d.documentId)); } catch (err) { onError(apiErrorMessage(err, 'Could not remove the document')); }
                      }}>
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {canUpload && (
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
          <TextField size="small" select label="Document type" value={docType} onChange={(e) => setDocType(e.target.value)} sx={{ minWidth: 220 }}>
            {types.map((t) => <MenuItem key={t} value={t}>{humanize(t)}</MenuItem>)}
          </TextField>
          <Button component="label" variant="outlined" startIcon={busy ? <CircularProgress size={16} /> : <UploadIcon />} disabled={busy}>
            Upload PDF or image
            <input hidden type="file" accept="application/pdf,image/png,image/jpeg" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
          </Button>
        </Box>
      )}
    </Box>
  );
};

const ApplicationDetail: React.FC<{ id: number; catalogue: SubscriptionCatalogue; onBack: () => void; onChanged: () => void }> = ({ id, catalogue, onBack, onChanged }) => {
  const [app, setApp] = useState<SubscriptionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setApp(await subscriptionsApi.get(id));
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load the application'));
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const update = (next: SubscriptionDetail) => { setApp(next); onChanged(); };
  const act = async (fn: () => Promise<SubscriptionDetail>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      update(await fn());
      setNotice(done);
    } catch (err) {
      const body = (err as { response?: { data?: { errors?: string[] } } })?.response?.data;
      setError([apiErrorMessage(err, 'Action failed'), ...(body?.errors ?? [])].join(' · '));
    } finally {
      setBusy(false);
    }
  };

  if (!app) return error ? <Alert severity="error">{error}</Alert> : <Box sx={{ textAlign: 'center', py: 4 }}><CircularProgress /></Box>;
  const can = (a: string) => app.allowedActions.includes(a as never);
  const editable = can('edit');

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 2 }}>
        <Box>
          <Button size="small" onClick={onBack}>← All subscriptions</Button>
          <Typography variant="h6">{app.fund?.name} <StatusChip status={app.status} /></Typography>
          <Typography variant="body2" color="text.secondary">
            {app.requestedAmount ? `${money(app.requestedAmount, app.currency)} · ` : ''}expires {formatDateTime(app.expiresAt)}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1 }}>
          {can('submit') && <Button variant="contained" disabled={busy} onClick={() => act(() => subscriptionsApi.submit(app.id), 'Application submitted for review.')}>Submit application</Button>}
          {can('sign') && <Button variant="contained" color="success" onClick={() => setSigning(true)}>Review and sign</Button>}
          {app.status === 'countersigned' && (
            <Button variant="contained" startIcon={<DownloadIcon />} onClick={async () => setError(await downloadPdf(() => subscriptionsApi.executedPdf(app.id), `subscription-agreement-${app.id}-executed.pdf`))}>
              Executed agreement
            </Button>
          )}
          {can('withdraw') && <Button color="error" disabled={busy} onClick={() => window.confirm('Withdraw this subscription?') && act(() => subscriptionsApi.withdraw(app.id), 'Application withdrawn.')}>Withdraw</Button>}
        </Box>
      </Box>
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice(null)}>{notice}</Alert>}
      {app.status === 'approved' && !app.lpSigned && <Alert severity="info" sx={{ mb: 2 }}>Your application was approved. Review and sign the subscription agreement.</Alert>}
      {app.status === 'approved' && app.lpSigned && <Alert severity="info" sx={{ mb: 2 }}>Signed. Waiting for the general partner to countersign.</Alert>}
      {app.status === 'rejected' && <Alert severity="error" sx={{ mb: 2 }}>Rejected: {app.rejectionReason}</Alert>}

      <SubscriptionApplicationForm app={app} catalogue={catalogue} editable={editable} onSaved={update} />
      <Box sx={{ mt: 3 }}>
        <KycDocuments app={app} canUpload={can('upload')} types={catalogue.documentTypes} onChange={update} onError={setError} />
      </Box>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 3, mt: 3 }}>
        <Box>
          <Typography variant="subtitle1" fontWeight={600}>Reviewer comments</Typography>
          <CommentList comments={app.sectionComments} />
        </Box>
        <Box>
          <Typography variant="subtitle1" fontWeight={600}>Signatures</Typography>
          <SignatureList signatures={app.signatures} />
        </Box>
      </Box>
      <SigningCeremonyDialog
        open={signing}
        applicationId={app.id}
        mode="sign"
        amountLabel={money(app.requestedAmount, app.currency)}
        onClose={() => setSigning(false)}
        onDone={() => { setSigning(false); setNotice('Signature recorded.'); load(); onChanged(); }}
      />
    </Box>
  );
};

/** LP view: the investor's own subscriptions (GP preview shows the selected LP's, read-only). */
const SubscriptionsTab: React.FC<{ investorEntityId?: number }> = ({ investorEntityId }) => {
  const [rows, setRows] = useState<SubscriptionSummary[]>([]);
  const [catalogue, setCatalogue] = useState<SubscriptionCatalogue | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, cat] = await Promise.all([subscriptionsApi.list(), catalogue ? Promise.resolve(catalogue) : subscriptionsApi.catalogue()]);
      setRows(investorEntityId ? list.filter((r) => r.investorEntityId === investorEntityId) : list);
      setCatalogue(cat);
      setError(null);
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load subscriptions'));
    } finally {
      setLoading(false);
    }
  }, [investorEntityId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  if (selected && catalogue) {
    return <ApplicationDetail id={selected} catalogue={catalogue} onBack={() => { setSelected(null); load(); }} onChanged={() => undefined} />;
  }
  return (
    <Box>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      <TableContainer component={Paper} variant="outlined">
        <Table size="small" aria-label="Subscriptions">
          <TableHead>
            <TableRow>
              <TableCell>Fund</TableCell>
              <TableCell align="right">Amount</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Updated</TableCell>
              <TableCell align="right" />
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow><TableCell colSpan={5} align="center" sx={{ py: 4 }}><CircularProgress size={28} /></TableCell></TableRow>
            ) : rows.length === 0 ? (
              <TableRow><TableCell colSpan={5} align="center" sx={{ py: 4 }}><Typography color="text.secondary">No subscriptions yet. Your fund manager will invite you when an offering opens.</Typography></TableCell></TableRow>
            ) : rows.map((r) => (
              <TableRow key={r.id} hover>
                <TableCell>{r.fund?.name ?? `Fund ${r.fundId}`}</TableCell>
                <TableCell align="right">{money(r.requestedAmount, r.currency)}</TableCell>
                <TableCell><StatusChip status={r.status} />{r.openComments > 0 && ['draft', 'changes_requested'].includes(r.status) ? ` ${r.openComments} comment(s)` : ''}</TableCell>
                <TableCell>{formatDateTime(r.updatedAt)}</TableCell>
                <TableCell align="right">
                  <Button size="small" onClick={() => setSelected(r.id)}>
                    {r.allowedActions.includes('edit') ? 'Continue' : r.allowedActions.includes('sign') ? 'Sign' : 'Open'}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  );
};

export default SubscriptionsTab;
