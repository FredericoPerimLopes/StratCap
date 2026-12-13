import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  List,
  ListItem,
  ListItemText,
  Paper,
  TextField,
  Typography,
} from '@mui/material';
import { apiErrorMessage, formatMoney } from '../../utils/apiData';
import { blobErrorMessage, saveBlob } from '../lp-portal/lpPortalUtils';
import {
  SectionComment,
  SigningPackage,
  SubscriptionSignature,
  SubscriptionStatus,
  subscriptionsApi,
} from '../../services/subscriptionsApi';

type ChipColor = 'default' | 'primary' | 'secondary' | 'success' | 'warning' | 'info' | 'error';

export const STATUS_META: Record<SubscriptionStatus, { label: string; color: ChipColor }> = {
  invited: { label: 'Invited', color: 'default' },
  draft: { label: 'Draft', color: 'info' },
  submitted: { label: 'Submitted', color: 'primary' },
  under_review: { label: 'Under review', color: 'secondary' },
  changes_requested: { label: 'Changes requested', color: 'warning' },
  approved: { label: 'Approved', color: 'success' },
  countersigned: { label: 'Countersigned', color: 'success' },
  rejected: { label: 'Rejected', color: 'error' },
  withdrawn: { label: 'Withdrawn', color: 'default' },
  expired: { label: 'Expired', color: 'default' },
};

export const SECTION_LABELS: Record<string, string> = {
  profile: 'Investor profile',
  investment: 'Amount & share class',
  eligibility: 'Accredited / QP questionnaire',
  tax: 'Tax (W-9 / W-8BEN)',
  beneficial_owners: 'Beneficial owners',
  source_of_funds: 'Source of funds',
  representations: 'Representations',
  documents: 'KYC documents',
  general: 'General',
};

export const humanize = (value: string | null | undefined): string =>
  value ? value.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : '—';

export const StatusChip: React.FC<{ status: SubscriptionStatus }> = ({ status }) => {
  const meta = STATUS_META[status] ?? { label: humanize(status), color: 'default' as ChipColor };
  return <Chip size="small" label={meta.label} color={meta.color} variant={status === 'countersigned' ? 'filled' : 'outlined'} />;
};

export const money = (value: unknown, currency = 'USD') =>
  value === null || value === undefined || value === '' ? '—' : formatMoney(value, currency);

export const formatDateTime = (value?: string | null) => (value ? new Date(value).toLocaleString() : '—');

/** Downloads a PDF fetched through the authenticated API client. */
export const downloadPdf = async (fetcher: () => Promise<Blob>, filename: string): Promise<string | null> => {
  try {
    saveBlob(await fetcher(), filename);
    return null;
  } catch (err) {
    return blobErrorMessage(err, 'Download failed');
  }
};

export const SignatureList: React.FC<{ signatures: SubscriptionSignature[] }> = ({ signatures }) => {
  if (!signatures.length) return <Typography variant="body2" color="text.secondary">No signatures yet.</Typography>;
  return (
    <List dense disablePadding>
      {signatures.map((s) => (
        <ListItem key={s.id} disableGutters>
          <ListItemText
            primary={
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                <strong>{s.role === 'lp' ? 'Investor' : 'General partner'}:</strong> {s.signerName}
                {s.signerTitle ? `, ${s.signerTitle}` : ''}
                <Chip size="small" label={s.status} color={s.status === 'valid' ? 'success' : 'default'} variant="outlined" />
              </Box>
            }
            secondary={
              <>
                {formatDateTime(s.signedAt)} · IP {s.ipAddress || '—'} · document {s.documentSha256.slice(0, 16)}…
                {s.invalidatedReason ? ` · invalidated: ${s.invalidatedReason}` : ''}
              </>
            }
          />
        </ListItem>
      ))}
    </List>
  );
};

export const CommentList: React.FC<{
  comments: SectionComment[];
  onResolve?: (comment: SectionComment) => void;
}> = ({ comments, onResolve }) => {
  if (!comments.length) return <Typography variant="body2" color="text.secondary">No reviewer comments.</Typography>;
  return (
    <List dense disablePadding>
      {comments.map((c) => (
        <ListItem
          key={c.id}
          disableGutters
          secondaryAction={onResolve ? (
            <Button size="small" onClick={() => onResolve(c)}>{c.resolved ? 'Reopen' : 'Resolve'}</Button>
          ) : undefined}
        >
          <ListItemText
            primary={<><strong>{SECTION_LABELS[c.section] ?? humanize(c.section)}:</strong> {c.comment}</>}
            secondary={`${formatDateTime(c.at)}${c.resolved ? ' · resolved' : ''}`}
            sx={{ opacity: c.resolved ? 0.6 : 1, pr: onResolve ? 10 : 0 }}
          />
        </ListItem>
      ))}
    </List>
  );
};

interface CeremonyProps {
  open: boolean;
  applicationId: number;
  mode: 'sign' | 'countersign';
  amountLabel?: string;
  onClose: () => void;
  onDone: () => void;
}

/**
 * ESIGN/UETA ceremony: review the exact PDF, consent to electronic records, type the signatory
 * name, confirm intent and re-enter the account password. The server re-checks every element.
 */
export const SigningCeremonyDialog: React.FC<CeremonyProps> = ({ open, applicationId, mode, amountLabel, onClose, onDone }) => {
  const [pkg, setPkg] = useState<SigningPackage | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [intent, setIntent] = useState(false);
  const [typedName, setTypedName] = useState('');
  const [title, setTitle] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    let url: string | null = null;
    setLoading(true);
    setError(null);
    setConsent(false);
    setIntent(false);
    setTypedName('');
    setPassword('');
    Promise.all([subscriptionsApi.signingPackage(applicationId), subscriptionsApi.agreementPdf(applicationId)])
      .then(([p, pdf]) => {
        if (cancelled) return;
        setPkg(p);
        setTitle(p.signatoryTitle ?? '');
        url = URL.createObjectURL(pdf);
        setPdfUrl(url);
      })
      .catch(async (err) => !cancelled && setError(await blobErrorMessage(err, apiErrorMessage(err, 'Could not prepare the agreement'))))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
      setPdfUrl(null);
    };
  }, [open, applicationId]);

  const ready = !!pkg?.documentSha256 && consent && intent && typedName.trim().length >= 2 && password.length > 0;

  const submit = async () => {
    if (!pkg?.documentSha256) return;
    setBusy(true);
    setError(null);
    try {
      const body = {
        password,
        typedName: typedName.trim(),
        title: title.trim() || undefined,
        consentAccepted: consent,
        consentVersion: pkg.consent.version,
        intentConfirmed: intent,
        documentSha256: pkg.documentSha256,
      };
      if (mode === 'sign') await subscriptionsApi.sign(applicationId, body);
      else await subscriptionsApi.countersign(applicationId, body);
      setPassword('');
      onDone();
    } catch (err) {
      setPassword('');
      setError(apiErrorMessage(err, 'Signature was not accepted'));
    } finally {
      setBusy(false);
    }
  };

  const heading = mode === 'sign' ? 'Sign subscription agreement' : 'Countersign subscription agreement';
  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth="md" fullWidth aria-labelledby="signing-title">
      <DialogTitle id="signing-title">{heading}</DialogTitle>
      <DialogContent dividers>
        {loading && <Box sx={{ textAlign: 'center', py: 4 }}><CircularProgress /></Box>}
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {pkg && !loading && (
          <>
            {amountLabel && <Typography variant="subtitle1" gutterBottom>Commitment: {amountLabel}</Typography>}
            {pdfUrl && (
              <Box component="iframe" src={pdfUrl} title="Subscription agreement" sx={{ width: '100%', height: 360, border: 1, borderColor: 'divider', mb: 1 }} />
            )}
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 2, wordBreak: 'break-all' }}>
              Document SHA-256: {pkg.documentSha256}
            </Typography>
            <Paper variant="outlined" sx={{ p: 1.5, mb: 1, maxHeight: 160, overflow: 'auto' }}>
              <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{pkg.consent.text}</Typography>
            </Paper>
            <FormControlLabel
              control={<Checkbox checked={consent} onChange={(e) => setConsent(e.target.checked)} />}
              label={`I consent to use electronic records and signatures (consent ${pkg.consent.version}).`}
            />
            <TextField
              fullWidth
              margin="dense"
              label="Type your full name"
              helperText={pkg.expectedSignatoryName ? `Must match the signatory: ${pkg.expectedSignatoryName}` : undefined}
              value={typedName}
              onChange={(e) => setTypedName(e.target.value)}
              inputProps={{ autoComplete: 'off' }}
            />
            <TextField fullWidth margin="dense" label="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
            <FormControlLabel
              sx={{ mt: 1 }}
              control={<Checkbox checked={intent} onChange={(e) => setIntent(e.target.checked)} />}
              label="By typing my name and confirming, I intend to sign this agreement and be legally bound by it."
            />
            <TextField
              fullWidth
              margin="dense"
              type="password"
              label="Confirm your account password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              inputProps={{ autoComplete: 'current-password' }}
            />
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="contained" onClick={submit} disabled={!ready || busy}>
          {busy ? 'Signing…' : mode === 'sign' ? 'Sign agreement' : 'Countersign'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
