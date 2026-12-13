import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Drawer,
  IconButton,
  MenuItem,
  Paper,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Add as AddIcon, Close as CloseIcon, Refresh as RefreshIcon } from '@mui/icons-material';
import api from '../../services/api';
import { RootState } from '../../store/store';
import { apiErrorMessage } from '../../utils/apiData';
import { listFrom } from '../lp-portal/lpPortalUtils';
import {
  OpenSubscriptionInput,
  SubscriptionCatalogue,
  SubscriptionStatus,
  SubscriptionSummary,
  subscriptionsApi,
} from '../../services/subscriptionsApi';
import { StatusChip, formatDateTime, money } from './subscriptionUi';
import SubscriptionReviewPanel from './SubscriptionReviewPanel';

const PIPELINE: { key: string; label: string; statuses: SubscriptionStatus[] }[] = [
  { key: 'all', label: 'All', statuses: [] },
  { key: 'onboarding', label: 'Onboarding', statuses: ['invited', 'draft', 'changes_requested'] },
  { key: 'review', label: 'Needs review', statuses: ['submitted', 'under_review'] },
  { key: 'signing', label: 'Signing', statuses: ['approved'] },
  { key: 'closed', label: 'Countersigned', statuses: ['countersigned'] },
  { key: 'inactive', label: 'Rejected / withdrawn / expired', statuses: ['rejected', 'withdrawn', 'expired'] },
];

type Option = { id: number; name: string };

const OpenSubscriptionDialog: React.FC<{ open: boolean; catalogue: SubscriptionCatalogue | null; onClose: () => void; onOpened: (id: number) => void }> = ({
  open, catalogue, onClose, onOpened,
}) => {
  const [funds, setFunds] = useState<Option[]>([]);
  const [investors, setInvestors] = useState<Option[]>([]);
  const [mode, setMode] = useState<'existing' | 'prospect'>('prospect');
  const [fundId, setFundId] = useState('');
  const [investorId, setInvestorId] = useState('');
  const [prospect, setProspect] = useState({ legalName: '', investorType: 'individual', domicile: 'US', email: '', firstName: '', lastName: '' });
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    // Both list endpoints cap limit at 100.
    Promise.all([api.get('/funds', { params: { limit: 100 } }), api.get('/investors', { params: { limit: 100 } })])
      .then(([f, i]) => {
        setFunds(listFrom(f.data, 'funds').map((r) => ({ id: Number(r.id), name: String(r.name) })));
        setInvestors(listFrom(i.data, 'investors').map((r) => ({ id: Number(r.id), name: String(r.name) })));
      })
      .catch((err) => setError(apiErrorMessage(err, 'Could not load funds and investors')));
  }, [open]);

  const set = (k: keyof typeof prospect) => (e: React.ChangeEvent<HTMLInputElement>) => setProspect((p) => ({ ...p, [k]: e.target.value }));
  const submit = async () => {
    setBusy(true);
    setError(null);
    const body: OpenSubscriptionInput = { fundId: Number(fundId), message: message || undefined };
    if (mode === 'existing') body.investorEntityId = Number(investorId);
    else body.prospect = { ...prospect, domicile: prospect.domicile.toUpperCase() };
    try {
      const app = await subscriptionsApi.open(body);
      onOpened(app.id);
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not open the subscription'));
    } finally {
      setBusy(false);
    }
  };
  const valid = !!fundId && (mode === 'existing' ? !!investorId : !!(prospect.legalName && prospect.email && prospect.firstName && prospect.lastName && prospect.domicile));

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Open a subscription</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <TextField select fullWidth margin="dense" label="Fund" value={fundId} onChange={(e) => setFundId(e.target.value)}>
          {funds.map((f) => <MenuItem key={f.id} value={String(f.id)}>{f.name}</MenuItem>)}
        </TextField>
        <Tabs value={mode} onChange={(_, v) => setMode(v)} sx={{ my: 1 }}>
          <Tab value="prospect" label="Invite a new prospect" />
          <Tab value="existing" label="Existing investor" />
        </Tabs>
        {mode === 'existing' ? (
          <TextField select fullWidth margin="dense" label="Investor" value={investorId} onChange={(e) => setInvestorId(e.target.value)} helperText="The investor's linked portal users are notified.">
            {investors.map((i) => <MenuItem key={i.id} value={String(i.id)}>{i.name}</MenuItem>)}
          </TextField>
        ) : (
          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1.5, mt: 1 }}>
            <TextField size="small" label="Legal name" value={prospect.legalName} onChange={set('legalName')} sx={{ gridColumn: '1 / -1' }} />
            <TextField size="small" select label="Investor type" value={prospect.investorType} onChange={set('investorType')}>
              {(catalogue?.investorTypes ?? []).map((t) => <MenuItem key={t.key} value={t.key}>{t.label}</MenuItem>)}
            </TextField>
            <TextField size="small" label="Domicile (2-letter)" value={prospect.domicile} onChange={set('domicile')} />
            <TextField size="small" label="Contact first name" value={prospect.firstName} onChange={set('firstName')} />
            <TextField size="small" label="Contact last name" value={prospect.lastName} onChange={set('lastName')} />
            <TextField size="small" type="email" label="Contact email (receives the invitation)" value={prospect.email} onChange={set('email')} sx={{ gridColumn: '1 / -1' }} />
          </Box>
        )}
        <TextField fullWidth multiline minRows={2} margin="dense" label="Message to the investor (optional)" value={message} onChange={(e) => setMessage(e.target.value)} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={submit} disabled={!valid || busy}>{busy ? 'Opening…' : mode === 'prospect' ? 'Create and invite' : 'Open subscription'}</Button>
      </DialogActions>
    </Dialog>
  );
};

const SubscriptionsPage: React.FC = () => {
  const role = useSelector((state: RootState) => state.auth.user?.role);
  const canAct = role === 'admin' || role === 'manager';
  const [rows, setRows] = useState<SubscriptionSummary[]>([]);
  const [catalogue, setCatalogue] = useState<SubscriptionCatalogue | null>(null);
  const [stage, setStage] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, cat] = await Promise.all([subscriptionsApi.list(), subscriptionsApi.catalogue()]);
      setRows(list);
      setCatalogue(cat);
      setError(null);
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load subscriptions'));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => Object.fromEntries(PIPELINE.map((p) => [p.key, p.statuses.length ? rows.filter((r) => p.statuses.includes(r.status)).length : rows.length])), [rows]);
  const current = PIPELINE.find((p) => p.key === stage)!;
  const visible = current.statuses.length ? rows.filter((r) => current.statuses.includes(r.status)) : rows;

  return (
    <Box sx={{ p: 2 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 2, gap: 2, flexWrap: 'wrap' }}>
        <Box>
          <Typography variant="h4" component="h1" sx={{ fontWeight: 'bold' }}>Subscriptions</Typography>
          <Typography variant="body2" color="text.secondary">
            Investor onboarding: invitations, subscription documents, KYC review, e-signature and countersignature.
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Tooltip title="Refresh"><span><IconButton onClick={load} disabled={loading} aria-label="Refresh subscriptions"><RefreshIcon /></IconButton></span></Tooltip>
          {canAct && <Button variant="contained" startIcon={<AddIcon />} onClick={() => setOpening(true)}>Open subscription</Button>}
        </Box>
      </Box>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      <Card>
        <Tabs value={stage} onChange={(_, v) => setStage(v)} variant="scrollable" aria-label="Subscription pipeline" sx={{ borderBottom: 1, borderColor: 'divider' }}>
          {PIPELINE.map((p) => <Tab key={p.key} value={p.key} label={<Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>{p.label}<Chip size="small" label={counts[p.key] ?? 0} /></Box>} />)}
        </Tabs>
        <TableContainer component={Paper} elevation={0}>
          <Table size="small" aria-label="Subscriptions">
            <TableHead>
              <TableRow>
                <TableCell>Investor</TableCell>
                <TableCell>Fund</TableCell>
                <TableCell align="right">Amount</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Signatures</TableCell>
                <TableCell>Commitment</TableCell>
                <TableCell>Updated</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {loading ? (
                <TableRow><TableCell colSpan={7} align="center" sx={{ py: 4 }}><CircularProgress size={28} /></TableCell></TableRow>
              ) : visible.length === 0 ? (
                <TableRow><TableCell colSpan={7} align="center" sx={{ py: 4 }}><Typography color="text.secondary">No subscriptions in this stage.</Typography></TableCell></TableRow>
              ) : visible.map((r) => (
                <TableRow key={r.id} hover sx={{ cursor: 'pointer' }} onClick={() => setSelected(r.id)}>
                  <TableCell>{r.investor?.name ?? r.invitedEmail}<Typography variant="caption" color="text.secondary" component="div">{r.invitedEmail}</Typography></TableCell>
                  <TableCell>{r.fund?.name}</TableCell>
                  <TableCell align="right">{money(r.requestedAmount, r.currency)}</TableCell>
                  <TableCell><StatusChip status={r.status} /></TableCell>
                  <TableCell>{r.lpSigned ? 'LP ✓' : 'LP –'} / {r.gpSigned ? 'GP ✓' : 'GP –'}</TableCell>
                  <TableCell>{r.commitmentId ? `#${r.commitmentId}` : '—'}</TableCell>
                  <TableCell>{formatDateTime(r.updatedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </Card>

      <Drawer anchor="right" open={selected !== null} onClose={() => setSelected(null)} PaperProps={{ sx: { width: { xs: '100%', lg: '75%' }, p: 2 } }}>
        <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
          <IconButton aria-label="Close" onClick={() => setSelected(null)}><CloseIcon /></IconButton>
        </Box>
        {selected !== null && catalogue && <SubscriptionReviewPanel id={selected} catalogue={catalogue} onChanged={load} />}
      </Drawer>
      <OpenSubscriptionDialog open={opening} catalogue={catalogue} onClose={() => setOpening(false)} onOpened={(id) => { setOpening(false); load(); setSelected(id); }} />
    </Box>
  );
};

export default SubscriptionsPage;
