import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  MenuItem,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { Download as DownloadIcon, VerifiedUser as VerifyIcon } from '@mui/icons-material';
import { apiErrorMessage } from '../../utils/apiData';
import {
  SubscriptionCatalogue,
  SubscriptionDetail,
  VerificationResult,
  subscriptionsApi,
} from '../../services/subscriptionsApi';
import {
  CommentList,
  SECTION_LABELS,
  SignatureList,
  SigningCeremonyDialog,
  StatusChip,
  downloadPdf,
  formatDateTime,
  humanize,
  money,
} from './subscriptionUi';

type Prompt = { kind: 'request_changes' | 'reject' | 'approve' | 'allocate' } | null;

const label = (key: string) => humanize(key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase());

const flatten = (value: unknown, prefix = ''): [string, string][] => {
  if (value === null || value === undefined || value === '') return [];
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v !== 'object')) return [[prefix, value.join(', ') || '—']];
    return value.flatMap((v, i) => flatten(v, `${prefix} #${i + 1}`));
  }
  if (typeof value === 'object') return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => flatten(v, prefix ? `${prefix} › ${label(k)}` : label(k)));
  return [[prefix, typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)]];
};

const KycRow: React.FC<{ app: SubscriptionDetail; item: string; screeningResults: string[]; onSave: (body: { item: string; done: boolean; result?: string; reference?: string }) => void; disabled: boolean }> = ({
  app, item, screeningResults, onSave, disabled,
}) => {
  const meta = app.kycItems?.[item];
  const entry = app.kycChecklist?.[item];
  const [result, setResult] = useState(entry?.result ?? 'clear');
  const [reference, setReference] = useState(entry?.reference ?? '');
  if (!meta) return null;
  return (
    <TableRow>
      <TableCell padding="checkbox">
        <Checkbox
          checked={!!entry?.done}
          disabled={disabled}
          onChange={(e) => onSave({ item, done: e.target.checked, ...(meta.screening && e.target.checked ? { result, reference } : {}) })}
          inputProps={{ 'aria-label': meta.label }}
        />
      </TableCell>
      <TableCell>
        <Typography variant="body2">{meta.label}</Typography>
        {entry?.done && <Typography variant="caption" color="text.secondary">Done by {entry.byName ?? `user ${entry.by}`} on {formatDateTime(entry.at)}{entry.result ? ` · ${humanize(entry.result)}` : ''}{entry.reference ? ` · ref ${entry.reference}` : ''}</Typography>}
      </TableCell>
      <TableCell>
        {meta.screening && !entry?.done && (
          <Box sx={{ display: 'flex', gap: 1 }}>
            <TextField size="small" select label="Result" value={result} onChange={(e) => setResult(e.target.value)} sx={{ minWidth: 150 }}>
              {screeningResults.map((r) => <MenuItem key={r} value={r}>{humanize(r)}</MenuItem>)}
            </TextField>
            <TextField size="small" label="Screening reference" value={reference} onChange={(e) => setReference(e.target.value)} />
          </Box>
        )}
      </TableCell>
    </TableRow>
  );
};

/** GP review of one application: data, documents, comments, KYC, decisions and countersignature. */
const SubscriptionReviewPanel: React.FC<{ id: number; catalogue: SubscriptionCatalogue; onChanged: () => void }> = ({ id, catalogue, onChanged }) => {
  const [app, setApp] = useState<SubscriptionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState<Prompt>(null);
  const [promptText, setPromptText] = useState('');
  const [amount, setAmount] = useState('');
  const [commentSection, setCommentSection] = useState('general');
  const [commentText, setCommentText] = useState('');
  const [countersigning, setCountersigning] = useState(false);
  const [verification, setVerification] = useState<VerificationResult | null>(null);

  const load = useCallback(async () => {
    try {
      setApp(await subscriptionsApi.get(id));
      setVerification(null);
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load the application'));
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const act = async (fn: () => Promise<SubscriptionDetail>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      setApp(await fn());
      setNotice(done);
      onChanged();
      return true;
    } catch (err) {
      const body = (err as { response?: { data?: { errors?: string[] } } })?.response?.data;
      setError([apiErrorMessage(err, 'Action failed'), ...(body?.errors ?? [])].join(' · '));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!app) return error ? <Alert severity="error">{error}</Alert> : <Box sx={{ textAlign: 'center', py: 4 }}><CircularProgress /></Box>;
  const can = (a: string) => app.allowedActions.includes(a as never);

  const runPrompt = async () => {
    if (!prompt) return;
    const ok = await (prompt.kind === 'request_changes' ? act(() => subscriptionsApi.requestChanges(app.id, promptText), 'Changes requested; the investor was notified.')
      : prompt.kind === 'reject' ? act(() => subscriptionsApi.reject(app.id, promptText), 'Application rejected.')
        : prompt.kind === 'approve' ? act(() => subscriptionsApi.approve(app.id, promptText || undefined), 'Application approved; the investor can now sign.')
          : act(() => subscriptionsApi.setAllocation(app.id, { amount, comment: promptText || undefined }), 'Allocation updated. Any existing investor signature was invalidated.'));
    if (ok) setPrompt(null);
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 1, flexWrap: 'wrap', mb: 2 }}>
        <Box>
          <Typography variant="h6">{app.investor?.name ?? app.invitedEmail} <StatusChip status={app.status} /></Typography>
          <Typography variant="body2" color="text.secondary">
            {app.fund?.name} · {money(app.requestedAmount, app.currency)} · {humanize(app.investorType)} · KYC {app.investor?.kycStatus ?? '—'}
            {app.commitmentId ? ` · commitment #${app.commitmentId}` : ''}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          {can('start_review') && <Button variant="contained" disabled={busy} onClick={() => act(() => subscriptionsApi.startReview(app.id), 'Review started.')}>Start review</Button>}
          {can('allocate') && <Button disabled={busy} onClick={() => { setAmount(app.requestedAmount ?? ''); setPromptText(''); setPrompt({ kind: 'allocate' }); }}>Change allocation</Button>}
          {can('request_changes') && <Button color="warning" disabled={busy} onClick={() => { setPromptText(''); setPrompt({ kind: 'request_changes' }); }}>Request changes</Button>}
          {can('approve') && <Button variant="contained" color="success" disabled={busy} onClick={() => { setPromptText(''); setPrompt({ kind: 'approve' }); }}>Approve</Button>}
          {can('reject') && <Button color="error" disabled={busy} onClick={() => { setPromptText(''); setPrompt({ kind: 'reject' }); }}>Reject</Button>}
          {can('countersign') && <Button variant="contained" color="success" onClick={() => setCountersigning(true)}>Countersign</Button>}
          {app.status === 'countersigned' && (
            <>
              <Button startIcon={<DownloadIcon />} onClick={async () => setError(await downloadPdf(() => subscriptionsApi.executedPdf(app.id), `subscription-agreement-${app.id}-executed.pdf`))}>Executed PDF</Button>
              <Button startIcon={<VerifyIcon />} onClick={async () => {
                try { setVerification(await subscriptionsApi.verify(app.id)); } catch (err) { setError(apiErrorMessage(err, 'Verification failed')); }
              }}>Verify</Button>
            </>
          )}
        </Box>
      </Box>
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice(null)}>{notice}</Alert>}
      {verification && (
        <Alert severity={verification.match && verification.agreementPrefixMatches && verification.signaturesCoverAgreement ? 'success' : 'error'} sx={{ mb: 2, wordBreak: 'break-all' }}>
          {verification.match ? 'Stored executed document matches its recorded hash.' : 'MISMATCH: the stored executed document differs from its recorded hash.'}
          {' '}Agreement prefix {verification.agreementPrefixMatches ? 'matches' : 'does not match'}; signatures {verification.signaturesCoverAgreement ? 'cover' : 'do not cover'} the agreement; PDF structure {verification.pdfStructureOk ? 'ok' : 'invalid'}.
          <br />Recorded {verification.storedSha256} · computed {verification.computedSha256}
        </Alert>
      )}

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '3fr 2fr' }, gap: 3 }}>
        <Box>
          {catalogue.sections.map((s) => {
            const rows = flatten(app.data?.[s]);
            const missing = app.missing?.[s] ?? [];
            if (!rows.length && !missing.length) return null;
            return (
              <Paper key={s} variant="outlined" sx={{ p: 1.5, mb: 1.5 }}>
                <Typography variant="subtitle2">{SECTION_LABELS[s]}</Typography>
                {missing.length > 0 && <Typography variant="caption" color="warning.main">{missing.join(' · ')}</Typography>}
                <Table size="small"><TableBody>
                  {rows.map(([k, v]) => <TableRow key={k}><TableCell sx={{ width: '45%', color: 'text.secondary' }}>{k}</TableCell><TableCell>{v}</TableCell></TableRow>)}
                </TableBody></Table>
              </Paper>
            );
          })}
          <Paper variant="outlined" sx={{ p: 1.5 }}>
            <Typography variant="subtitle2" gutterBottom>KYC documents</Typography>
            {app.documents.length === 0 && <Typography variant="body2" color="text.secondary">None uploaded.</Typography>}
            {app.documents.map((d) => (
              <Box key={d.documentId} sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <Typography variant="body2">{humanize(d.docType)}: {d.filename}</Typography>
                <Button size="small" onClick={async () => setError(await downloadPdf(() => subscriptionsApi.downloadDocument(app.id, d.documentId), d.filename))}>Download</Button>
              </Box>
            ))}
          </Paper>
        </Box>

        <Box>
          {app.kycItems && (
            <Paper variant="outlined" sx={{ p: 1.5, mb: 2 }}>
              <Typography variant="subtitle2">KYC / AML checklist</Typography>
              <Typography variant="caption" color="text.secondary">Record screenings performed in your screening tool; StratCap does not call a vendor.</Typography>
              <Table size="small"><TableBody>
                {Object.keys(app.kycItems).filter((k) => !app.kycItems![k].entityOnly || catalogue.investorTypes.find((t) => t.key === app.investorType)?.isEntity).map((k) => (
                  <KycRow key={k} app={app} item={k} screeningResults={catalogue.screeningResults} disabled={busy || !can('kyc')}
                    onSave={(body) => act(() => subscriptionsApi.updateKyc(app.id, body), 'KYC checklist updated.')} />
                ))}
              </TableBody></Table>
              {app.kycOutstanding && app.kycOutstanding.length > 0 && <Typography variant="caption" color="warning.main">Outstanding: {app.kycOutstanding.join('; ')}</Typography>}
            </Paper>
          )}
          <Paper variant="outlined" sx={{ p: 1.5, mb: 2 }}>
            <Typography variant="subtitle2">Section comments</Typography>
            <CommentList comments={app.sectionComments} onResolve={can('comment') ? (c) => act(() => subscriptionsApi.resolveComment(app.id, c.id, !c.resolved), 'Comment updated.') : undefined} />
            {can('comment') && (
              <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
                <TextField size="small" select value={commentSection} onChange={(e) => setCommentSection(e.target.value)} sx={{ minWidth: 150 }} inputProps={{ 'aria-label': 'Comment section' }}>
                  {[...catalogue.sections, 'documents', 'general'].map((s) => <MenuItem key={s} value={s}>{SECTION_LABELS[s] ?? humanize(s)}</MenuItem>)}
                </TextField>
                <TextField size="small" fullWidth placeholder="Comment for the investor" value={commentText} onChange={(e) => setCommentText(e.target.value)} />
                <Button disabled={busy || !commentText.trim()} onClick={async () => { if (await act(() => subscriptionsApi.addComment(app.id, commentSection, commentText.trim()), 'Comment added.')) setCommentText(''); }}>Add</Button>
              </Box>
            )}
          </Paper>
          <Paper variant="outlined" sx={{ p: 1.5, mb: 2 }}>
            <Typography variant="subtitle2">Signatures</Typography>
            <SignatureList signatures={app.signatures} />
          </Paper>
          <Paper variant="outlined" sx={{ p: 1.5 }}>
            <Typography variant="subtitle2">History</Typography>
            {app.statusHistory.slice().reverse().map((h, i) => (
              <Box key={i} sx={{ py: 0.5 }}>
                <Typography variant="body2">{humanize(h.from) } → {humanize(h.to)} <Typography component="span" variant="caption" color="text.secondary">{formatDateTime(h.at)}</Typography></Typography>
                {h.comment && <Typography variant="caption" color="text.secondary">{h.comment}</Typography>}
                {i < app.statusHistory.length - 1 && <Divider sx={{ mt: 0.5 }} />}
              </Box>
            ))}
          </Paper>
        </Box>
      </Box>

      <Dialog open={!!prompt} onClose={() => setPrompt(null)} fullWidth maxWidth="sm">
        <DialogTitle>{prompt ? { request_changes: 'Request changes', reject: 'Reject application', approve: 'Approve application', allocate: 'Change allocation' }[prompt.kind] : ''}</DialogTitle>
        <DialogContent>
          {prompt?.kind === 'allocate' && (
            <TextField fullWidth margin="dense" label={`Allocated amount (${app.currency})`} value={amount} onChange={(e) => setAmount(e.target.value)} helperText="Changing the amount invalidates any investor signature." />
          )}
          <TextField
            fullWidth
            multiline
            minRows={3}
            margin="dense"
            label={prompt?.kind === 'reject' ? 'Reason (sent to the investor)' : prompt?.kind === 'request_changes' ? 'What needs to change' : 'Comment (optional)'}
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPrompt(null)}>Cancel</Button>
          <Button variant="contained" disabled={busy || ((prompt?.kind === 'reject' || prompt?.kind === 'request_changes') && !promptText.trim()) || (prompt?.kind === 'allocate' && !amount.trim())} onClick={runPrompt}>
            Confirm
          </Button>
        </DialogActions>
      </Dialog>
      <SigningCeremonyDialog
        open={countersigning}
        applicationId={app.id}
        mode="countersign"
        amountLabel={money(app.requestedAmount, app.currency)}
        onClose={() => setCountersigning(false)}
        onDone={() => { setCountersigning(false); setNotice('Countersigned. The commitment was created and the executed agreement filed.'); load(); onChanged(); }}
      />
    </Box>
  );
};

export default SubscriptionReviewPanel;
