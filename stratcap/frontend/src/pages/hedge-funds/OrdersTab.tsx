import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Paper,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { Add as AddIcon, Gavel as GateIcon } from '@mui/icons-material';
import { HedgeOrderType, RedemptionBatchOrderResult, RedemptionBatchResult, hedgeFundAPI } from '../../services/api';
import BatchRedemptionDialog from './BatchRedemptionDialog';
import { apiErrorMessage, asList, asRecord, formatDateShort, formatMoney, toNumber, todayISO } from '../../utils/apiData';
import { pct } from '../../utils/strategy';

const ORDER_TYPES: { value: HedgeOrderType; label: string }[] = [
  { value: 'subscription', label: 'Subscription' },
  { value: 'redemption', label: 'Redemption' },
  { value: 'side_pocket_transfer', label: 'Side Pocket Transfer' },
];
const typeLabel = (v: string) => ORDER_TYPES.find((t) => t.value === v)?.label ?? v;

const STATUS_COLORS: Record<string, 'success' | 'warning' | 'info' | 'primary' | 'error' | 'default'> = {
  settled: 'success',
  gated: 'warning',
  pending: 'info',
  approved: 'primary',
  rejected: 'error',
  cancelled: 'default',
};

const addDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Investor display name: the association the API embeds, else the investor list. */
export const investorName = (record: any, investorsById: Map<number, any>) =>
  record?.investorEntity?.name ||
  record?.investor?.name ||
  investorsById.get(Number(record?.investorEntityId))?.name ||
  (record?.investorEntityId ? `Investor #${record.investorEntityId}` : '—');

interface Props {
  fundId: number;
  currency: string;
  shareClasses: any[];
  investors: any[];
  onChanged: () => void;
}

const OrdersTab: React.FC<Props> = ({ fundId, currency, shareClasses, investors, onChanged }) => {
  const [orders, setOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    shareClassId: '',
    investorEntityId: '',
    orderType: 'subscription' as HedgeOrderType,
    requestedAmount: '',
    requestDate: todayISO(),
    settlementDate: todayISO(),
    seriesCode: '',
    waiveLockUp: false,
    waiveNotice: false,
    notes: '',
  });
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [lastResult, setLastResult] = useState<any | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchResult, setBatchResult] = useState<RedemptionBatchResult | null>(null);

  const classById = useMemo(() => new Map(shareClasses.map((c) => [c.id, c])), [shareClasses]);
  const investorsById = useMemo(() => new Map(investors.map((i) => [i.id, i])), [investors]);
  const money = (v: unknown) => formatMoney(v, currency);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await hedgeFundAPI.getOrders(fundId);
      setOrders(asList(res.data));
    } catch (err) {
      setOrders([]);
      setError(apiErrorMessage(err, 'Failed to load orders'));
    } finally {
      setLoading(false);
    }
  }, [fundId]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const shareClass = classById.get(Number(form.shareClassId));

  const openDialog = () => {
    const first = shareClasses[0];
    const today = todayISO();
    setForm({
      shareClassId: first ? String(first.id) : '',
      investorEntityId: '',
      orderType: 'subscription',
      requestedAmount: '',
      requestDate: today,
      settlementDate: today,
      seriesCode: '',
      waiveLockUp: false,
      waiveNotice: false,
      notes: '',
    });
    setSubmitError(null);
    setOpen(true);
  };

  // Default a redemption's settlement to the end of the class notice period.
  const changeType = (orderType: HedgeOrderType) =>
    setForm((prev) => ({
      ...prev,
      orderType,
      settlementDate:
        orderType === 'redemption' && shareClass?.noticePeriodDays
          ? addDays(prev.requestDate, Number(shareClass.noticePeriodDays))
          : prev.settlementDate,
    }));

  const submit = async () => {
    if (!form.shareClassId) return setSubmitError('Choose a share class');
    if (!form.investorEntityId) return setSubmitError('Choose an investor');
    if (!(toNumber(form.requestedAmount) > 0)) return setSubmitError('Requested amount must be greater than zero');
    if (form.settlementDate < form.requestDate) return setSubmitError('Settlement date cannot be before the request date');
    const payload: Record<string, unknown> = {
      shareClassId: Number(form.shareClassId),
      investorEntityId: Number(form.investorEntityId),
      orderType: form.orderType,
      requestedAmount: form.requestedAmount.trim(),
      requestDate: form.requestDate,
      settlementDate: form.settlementDate,
    };
    if (form.seriesCode.trim()) payload.seriesCode = form.seriesCode.trim();
    if (form.notes.trim()) payload.notes = form.notes.trim();
    if (form.orderType === 'redemption') {
      payload.waiveLockUp = form.waiveLockUp;
      payload.waiveNotice = form.waiveNotice;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await hedgeFundAPI.submitOrder(fundId, payload);
      const result = asRecord(res.data);
      setLastResult(result?.order ?? result);
      setOpen(false);
      await loadOrders();
      onChanged();
    } catch (err) {
      // Lock-up, notice-period and gate violations come back as 400s with the reason; keep the dialog open.
      setSubmitError(apiErrorMessage(err, 'Order was rejected'));
    } finally {
      setSubmitting(false);
    }
  };

  const filtered = orders
    .filter((o) => !typeFilter || o.orderType === typeFilter)
    .filter((o) => !statusFilter || o.status === statusFilter)
    .sort((x, y) => String(y.requestDate).localeCompare(String(x.requestDate)) || (y.id ?? 0) - (x.id ?? 0));
  const batchRows: RedemptionBatchOrderResult[] = batchResult
    ? (Array.isArray(batchResult.orders) ? batchResult.orders : Array.isArray(batchResult.results) ? batchResult.results : [])
    : [];
  const estShares =
    shareClass && toNumber(shareClass.currentNavPerShare) > 0
      ? toNumber(form.requestedAmount) / toNumber(shareClass.currentNavPerShare)
      : null;

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 2, mb: 2 }}>
        <Box sx={{ display: 'flex', gap: 2 }}>
          <TextField select size="small" label="Order Type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} sx={{ minWidth: 200 }}>
            <MenuItem value="">All types</MenuItem>
            {ORDER_TYPES.map((t) => <MenuItem key={t.value} value={t.value}>{t.label}</MenuItem>)}
          </TextField>
          <TextField select size="small" label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} sx={{ minWidth: 160 }}>
            <MenuItem value="">All statuses</MenuItem>
            {Object.keys(STATUS_COLORS).map((s) => <MenuItem key={s} value={s}>{s}</MenuItem>)}
          </TextField>
        </Box>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button variant="outlined" color="warning" startIcon={<GateIcon />} onClick={() => setBatchOpen(true)} disabled={shareClasses.length === 0}>
            Process Batch Redemption Gate
          </Button>
          <Button variant="contained" startIcon={<AddIcon />} onClick={openDialog} disabled={shareClasses.length === 0}>
            Submit Order
          </Button>
        </Box>
      </Box>

      {shareClasses.length === 0 && <Alert severity="info" sx={{ mb: 2 }}>Add a share class before submitting orders.</Alert>}
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {lastResult && (
        <Alert severity={lastResult.status === 'gated' ? 'warning' : 'success'} sx={{ mb: 2 }} onClose={() => setLastResult(null)}>
          <AlertTitle>{typeLabel(lastResult.orderType)} {lastResult.status}</AlertTitle>
          Requested {money(lastResult.requestedAmount)} · approved {money(lastResult.approvedAmount)}
          {toNumber(lastResult.gatedAmount) > 0 ? ` · gated ${money(lastResult.gatedAmount)}` : ''} ·{' '}
          {toNumber(lastResult.shares).toLocaleString('en-US', { maximumFractionDigits: 4 })} shares @ {toNumber(lastResult.navPerShare).toFixed(4)}
        </Alert>
      )}

      {batchResult && (
        <Alert
          severity={batchResult.fundGateApplied ? 'warning' : 'success'}
          sx={{ mb: 2, '& .MuiAlert-message': { width: '100%' } }}
          onClose={() => setBatchResult(null)}
        >
          <AlertTitle>
            Batch processed · {batchResult.fundGateApplied ? 'fund gate applied pro rata' : 'no fund gate applied'}
          </AlertTitle>
          {batchResult.totalRequested !== undefined ? `Requested ${money(batchResult.totalRequested)} · ` : ''}
          Approved {money(batchResult.totalApproved)} · gated {money(batchResult.totalGated)}
          {batchResult.fundGatePct ? ` · fund gate ${pct(batchResult.fundGatePct, 0)}` : ''}
          {batchRows.length > 0 && (
            <Table size="small" sx={{ mt: 1 }} aria-label="Batch redemption results">
              <TableHead>
                <TableRow>
                  <TableCell>Investor</TableCell>
                  <TableCell align="right">Requested</TableCell>
                  <TableCell align="right">Approved</TableCell>
                  <TableCell align="right">Gated</TableCell>
                  <TableCell>Status</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {batchRows.map((r, i) => (
                  <TableRow key={r.id ?? `${r.investorEntityId}-${i}`}>
                    <TableCell>
                      {investorName(r, investorsById)}
                      {r.reason && (
                        <Typography variant="caption" color="text.secondary" display="block">
                          {r.reason}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell align="right">{money(r.requestedAmount)}</TableCell>
                    <TableCell align="right">{money(r.approvedAmount)}</TableCell>
                    <TableCell align="right" sx={{ color: toNumber(r.gatedAmount) > 0 ? 'warning.main' : undefined }}>
                      {money(r.gatedAmount)}
                    </TableCell>
                    <TableCell>
                      <Chip size="small" label={r.status ?? '—'} color={STATUS_COLORS[r.status ?? ''] || 'default'} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Alert>
      )}

      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Request / Settle</TableCell>
              <TableCell>Investor</TableCell>
              <TableCell>Class / Series</TableCell>
              <TableCell>Type</TableCell>
              <TableCell align="right">Requested</TableCell>
              <TableCell align="right">Approved</TableCell>
              <TableCell align="right">Gated</TableCell>
              <TableCell align="right">Shares</TableCell>
              <TableCell align="right">NAV / Share</TableCell>
              <TableCell>Lock-Up Expiry</TableCell>
              <TableCell>Status</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={11} align="center" sx={{ py: 4 }}><CircularProgress size={28} /></TableCell>
              </TableRow>
            ) : filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={11} align="center" sx={{ py: 4 }}>
                  <Typography color="text.secondary">No orders{orders.length ? ' match these filters' : ' yet'}.</Typography>
                </TableCell>
              </TableRow>
            ) : (
              filtered.map((o) => (
                <TableRow key={o.id} hover>
                  <TableCell>
                    {formatDateShort(o.requestDate)}
                    <Typography variant="caption" color="text.secondary" display="block">→ {formatDateShort(o.settlementDate)}</Typography>
                  </TableCell>
                  <TableCell>{investorName(o, investorsById)}</TableCell>
                  <TableCell>
                    {o.shareClass?.code || classById.get(o.shareClassId)?.code || o.shareClassId}
                    {o.seriesCode ? ` · ${o.seriesCode}` : ''}
                  </TableCell>
                  <TableCell>{typeLabel(o.orderType)}</TableCell>
                  <TableCell align="right">{money(o.requestedAmount)}</TableCell>
                  <TableCell align="right">{money(o.approvedAmount)}</TableCell>
                  <TableCell align="right" sx={{ color: toNumber(o.gatedAmount) > 0 ? 'warning.main' : undefined }}>{money(o.gatedAmount)}</TableCell>
                  <TableCell align="right">{toNumber(o.shares).toLocaleString('en-US', { maximumFractionDigits: 4 })}</TableCell>
                  <TableCell align="right">{o.navPerShare ? toNumber(o.navPerShare).toFixed(4) : '—'}</TableCell>
                  <TableCell>{formatDateShort(o.lockUpExpiryDate)}</TableCell>
                  <TableCell><Chip size="small" label={o.status} color={STATUS_COLORS[o.status] || 'default'} /></TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableContainer>

      <Dialog open={open} onClose={() => !submitting && setOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>Submit Order</DialogTitle>
        <DialogContent dividers>
          {submitError && (
            <Alert severity="error" sx={{ mb: 2 }} role="alert">
              <AlertTitle>Order not accepted</AlertTitle>
              {submitError}
            </Alert>
          )}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, gap: 2 }}>
            <TextField select size="small" label="Order Type" value={form.orderType} onChange={(e) => changeType(e.target.value as HedgeOrderType)}>
              {ORDER_TYPES.map((t) => <MenuItem key={t.value} value={t.value}>{t.label}</MenuItem>)}
            </TextField>
            <TextField select size="small" label="Share Class *" value={form.shareClassId} onChange={(e) => setForm({ ...form, shareClassId: e.target.value })}>
              {shareClasses.map((c) => <MenuItem key={c.id} value={String(c.id)}>{c.name} ({c.code})</MenuItem>)}
            </TextField>
            <TextField select size="small" label="Investor *" value={form.investorEntityId} onChange={(e) => setForm({ ...form, investorEntityId: e.target.value })}>
              {investors.length === 0 && <MenuItem value="" disabled>No investors found</MenuItem>}
              {investors.map((i) => <MenuItem key={i.id} value={String(i.id)}>{i.name}</MenuItem>)}
            </TextField>
            <TextField size="small" type="number" label={`Requested Amount (${currency}) *`} value={form.requestedAmount} onChange={(e) => setForm({ ...form, requestedAmount: e.target.value })} />
            <TextField size="small" type="date" label="Request Date" InputLabelProps={{ shrink: true }} value={form.requestDate} onChange={(e) => setForm({ ...form, requestDate: e.target.value })} />
            <TextField size="small" type="date" label="Settlement / Dealing Date" InputLabelProps={{ shrink: true }} value={form.settlementDate} onChange={(e) => setForm({ ...form, settlementDate: e.target.value })} />
            <TextField size="small" label="Series Code" placeholder="MAIN" value={form.seriesCode} onChange={(e) => setForm({ ...form, seriesCode: e.target.value })} />
            <TextField size="small" label="Notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} sx={{ gridColumn: { md: 'span 2' } }} />
          </Box>
          {form.orderType === 'redemption' && (
            <Box sx={{ mt: 1 }}>
              <FormControlLabel control={<Switch checked={form.waiveLockUp} onChange={(e) => setForm({ ...form, waiveLockUp: e.target.checked })} />} label="Waive lock-up" />
              <FormControlLabel control={<Switch checked={form.waiveNotice} onChange={(e) => setForm({ ...form, waiveNotice: e.target.checked })} />} label="Waive notice period" />
            </Box>
          )}
          {shareClass && (
            <Paper variant="outlined" sx={{ p: 1.5, mt: 2, bgcolor: 'grey.50' }}>
              <Typography variant="body2">
                <strong>{shareClass.code}</strong> terms: NAV/share {toNumber(shareClass.currentNavPerShare).toFixed(4)} · lock-up {shareClass.lockUpMonths ?? 0} months ·
                notice {shareClass.noticePeriodDays ?? 0} days · investor gate {shareClass.investorGatePct ? pct(shareClass.investorGatePct, 0) : 'none'} · fund gate{' '}
                {shareClass.fundGatePct ? pct(shareClass.fundGatePct, 0) : 'none'} · side pockets {shareClass.sidePocketEligible === false ? 'not allowed' : 'allowed'}
              </Typography>
              {estShares !== null && toNumber(form.requestedAmount) > 0 && (
                <Typography variant="caption" color="text.secondary">
                  ≈ {estShares.toLocaleString('en-US', { maximumFractionDigits: 4 })} shares at the current NAV; gates may reduce a redemption.
                </Typography>
              )}
            </Paper>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)} disabled={submitting}>Cancel</Button>
          <Button variant="contained" onClick={submit} disabled={submitting}>
            {submitting ? 'Submitting…' : 'Submit Order'}
          </Button>
        </DialogActions>
      </Dialog>

      <BatchRedemptionDialog
        open={batchOpen}
        fundId={fundId}
        currency={currency}
        shareClasses={shareClasses}
        investors={investors}
        onClose={() => setBatchOpen(false)}
        onProcessed={async (result) => {
          setBatchResult(result);
          setBatchOpen(false);
          await loadOrders();
          onChanged();
        }}
      />
    </Box>
  );
};

export default OrdersTab;
