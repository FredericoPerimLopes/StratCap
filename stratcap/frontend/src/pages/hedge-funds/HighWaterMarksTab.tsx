import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  MenuItem,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { Bolt as CrystallizeIcon, CallMerge as RollUpIcon } from '@mui/icons-material';
import { SeriesRollUpResult, hedgeFundAPI } from '../../services/api';
import { apiErrorMessage, asList, asRecord, formatDateShort, formatMoney, toNumber, todayISO } from '../../utils/apiData';
import { ResultRowsTable } from '../../components/MultiStrategy/StrategyWidgets';
import { investorName } from './OrdersTab';

interface Props {
  fundId: number;
  currency: string;
  shareClasses: any[];
  investors: any[];
  onChanged: () => void;
}

const shares = (v: unknown) => toNumber(v).toLocaleString('en-US', { maximumFractionDigits: 4 });

const HighWaterMarksTab: React.FC<Props> = ({ fundId, currency, shareClasses, investors, onChanged }) => {
  const [records, setRecords] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ shareClassId: '', crystallizationDate: todayISO(), navPerShare: '' });
  const [crystallizeError, setCrystallizeError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any | null>(null);

  const [rollOpen, setRollOpen] = useState(false);
  const [rollForm, setRollForm] = useState({ shareClassId: '', asOfDate: todayISO(), navPerShare: '' });
  const [rollError, setRollError] = useState<string | null>(null);
  const [rolling, setRolling] = useState(false);
  const [rollResult, setRollResult] = useState<SeriesRollUpResult | null>(null);

  const classById = useMemo(() => new Map(shareClasses.map((c) => [c.id, c])), [shareClasses]);
  const investorsById = useMemo(() => new Map(investors.map((i) => [i.id, i])), [investors]);
  const money = (v: unknown) => formatMoney(v, currency);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await hedgeFundAPI.getHighWaterMarks(fundId);
      setRecords(asList(res.data));
    } catch (err) {
      setRecords([]);
      setError(apiErrorMessage(err, 'Failed to load high-water marks'));
    } finally {
      setLoading(false);
    }
  }, [fundId]);

  useEffect(() => {
    load();
  }, [load]);

  const totals = useMemo(
    () =>
      records.reduce(
        (acc, r) => ({
          invested: acc.invested + toNumber(r.investedCapital),
          sidePocket: acc.sidePocket + toNumber(r.sidePocketBalance),
          crystallized: acc.crystallized + toNumber(r.crystallizedPerformanceFee),
        }),
        { invested: 0, sidePocket: 0, crystallized: 0 }
      ),
    [records]
  );

  const openDialog = () => {
    setForm({ shareClassId: shareClasses[0] ? String(shareClasses[0].id) : '', crystallizationDate: todayISO(), navPerShare: '' });
    setCrystallizeError(null);
    setOpen(true);
  };

  const selectedClass = classById.get(Number(form.shareClassId));

  const crystallize = async () => {
    if (!form.shareClassId) return setCrystallizeError('Choose a share class');
    if (!form.crystallizationDate) return setCrystallizeError('Crystallization date is required');
    if (form.navPerShare.trim() && !(toNumber(form.navPerShare) > 0)) return setCrystallizeError('NAV per share must be positive');
    setBusy(true);
    setCrystallizeError(null);
    try {
      const res = await hedgeFundAPI.crystallize(fundId, {
        shareClassId: Number(form.shareClassId),
        crystallizationDate: form.crystallizationDate,
        navPerShare: form.navPerShare.trim() || undefined,
      });
      setResult(asRecord(res.data));
      setOpen(false);
      await load();
      onChanged();
    } catch (err) {
      setCrystallizeError(apiErrorMessage(err, 'Crystallization failed'));
    } finally {
      setBusy(false);
    }
  };

  const resultRecords: any[] = Array.isArray(result?.records) ? result.records : [];

  const openRollUp = () => {
    setRollForm({ shareClassId: shareClasses[0] ? String(shareClasses[0].id) : '', asOfDate: todayISO(), navPerShare: '' });
    setRollError(null);
    setRollOpen(true);
  };

  const rollClass = classById.get(Number(rollForm.shareClassId));
  const seriesToRoll = records.filter(
    (r) => Number(r.shareClassId) === Number(rollForm.shareClassId) && (r.seriesCode || 'MAIN') !== 'MAIN' && toNumber(r.currentShares) > 0
  );

  const rollUp = async () => {
    if (!rollForm.shareClassId) return setRollError('Choose a share class');
    if (rollForm.navPerShare.trim() && !(toNumber(rollForm.navPerShare) > 0)) return setRollError('NAV per share must be positive');
    setRolling(true);
    setRollError(null);
    try {
      const res = await hedgeFundAPI.rollUpSeries(fundId, {
        shareClassId: Number(rollForm.shareClassId),
        asOfDate: rollForm.asOfDate || undefined,
        navPerShare: rollForm.navPerShare.trim() || undefined,
      });
      setRollResult(asRecord<SeriesRollUpResult>(res.data) ?? {});
      setRollOpen(false);
      await load();
      onChanged();
    } catch (err) {
      setRollError(apiErrorMessage(err, 'Series roll-up failed'));
    } finally {
      setRolling(false);
    }
  };

  const rolledRows = Array.isArray(rollResult?.rolledUp) ? rollResult.rolledUp : [];
  const skippedRows = Array.isArray(rollResult?.skipped) ? rollResult.skipped : [];
  const rolledCount = typeof rollResult?.rolledUp === 'number' ? rollResult.rolledUp : rolledRows.length;
  const skippedCount = typeof rollResult?.skipped === 'number' ? rollResult.skipped : skippedRows.length;

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 2, mb: 2 }}>
        <Box>
          <Typography variant="h6">High-Water Mark Ledger</Typography>
          <Typography variant="body2" color="text.secondary">
            Invested {money(totals.invested)} · side pockets {money(totals.sidePocket)} · fees crystallized {money(totals.crystallized)}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button variant="outlined" startIcon={<RollUpIcon />} onClick={openRollUp} disabled={shareClasses.length === 0}>
            Roll Up Series to MAIN
          </Button>
          <Button variant="contained" color="secondary" startIcon={<CrystallizeIcon />} onClick={openDialog} disabled={shareClasses.length === 0}>
            Crystallize Performance Fees
          </Button>
        </Box>
      </Box>

      {rollResult && (
        <Alert severity={rolledCount > 0 ? 'success' : 'info'} sx={{ mb: 2 }} onClose={() => setRollResult(null)}>
          <AlertTitle>
            Rolled up {rolledCount} series into MAIN · skipped {skippedCount}
          </AlertTitle>
          {rolledRows.length > 0 && (
            <Box sx={{ mt: 1 }}>
              <Typography variant="subtitle2">Rolled up</Typography>
              <ResultRowsTable rows={rolledRows} currency={currency} />
            </Box>
          )}
          {skippedRows.length > 0 && (
            <Box sx={{ mt: 1 }}>
              <Typography variant="subtitle2">Skipped</Typography>
              <ResultRowsTable rows={skippedRows} currency={currency} />
            </Box>
          )}
          {rolledCount === 0 && skippedCount === 0 && 'No outstanding series were eligible for roll-up.'}
        </Alert>
      )}

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {result && (
        <Alert severity="success" sx={{ mb: 2 }} onClose={() => setResult(null)}>
          <AlertTitle>Crystallized {money(result.totalCrystallizedFee)} in performance fees</AlertTitle>
          {resultRecords.length > 0 ? (
            <Box sx={{ mt: 1 }}>
              <ResultRowsTable rows={resultRecords} currency={currency} />
            </Box>
          ) : (
            'No investor was above the high-water mark (plus hurdle), so no fee was charged.'
          )}
        </Alert>
      )}

      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Investor</TableCell>
              <TableCell>Class / Series</TableCell>
              <TableCell>Subscribed</TableCell>
              <TableCell>Lock-Up Expiry</TableCell>
              <TableCell align="right">Current Shares</TableCell>
              <TableCell align="right">Invested Capital</TableCell>
              <TableCell align="right">Position Value</TableCell>
              <TableCell align="right">HWM NAV</TableCell>
              <TableCell align="right">Loss Carryforward</TableCell>
              <TableCell align="right">Side Pocket</TableCell>
              <TableCell align="right">Crystallized Fee</TableCell>
              <TableCell>Last Crystallized</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={12} align="center" sx={{ py: 4 }}><CircularProgress size={28} /></TableCell>
              </TableRow>
            ) : records.length === 0 ? (
              <TableRow>
                <TableCell colSpan={12} align="center" sx={{ py: 4 }}>
                  <Typography color="text.secondary">No investor positions yet. Subscriptions create high-water mark records.</Typography>
                </TableCell>
              </TableRow>
            ) : (
              records.map((r) => {
                const cls = r.shareClass || classById.get(r.shareClassId);
                const navPerShare = toNumber(cls?.currentNavPerShare);
                const aboveHwm = navPerShare > toNumber(r.highWaterMarkNav) && toNumber(r.currentShares) > 0;
                return (
                  <TableRow key={r.id} hover>
                    <TableCell>{investorName(r, investorsById)}</TableCell>
                    <TableCell>{cls?.code || r.shareClassId} · {r.seriesCode || 'MAIN'}</TableCell>
                    <TableCell>{formatDateShort(r.subscriptionDate)}</TableCell>
                    <TableCell>{formatDateShort(r.lockUpExpiryDate)}</TableCell>
                    <TableCell align="right">{shares(r.currentShares)}</TableCell>
                    <TableCell align="right">{money(r.investedCapital)}</TableCell>
                    <TableCell align="right">{navPerShare > 0 ? money(toNumber(r.currentShares) * navPerShare) : '—'}</TableCell>
                    <TableCell align="right" sx={{ color: aboveHwm ? 'success.main' : undefined }}>
                      {toNumber(r.highWaterMarkNav).toFixed(4)}
                    </TableCell>
                    <TableCell align="right">{money(r.lossCarryforward)}</TableCell>
                    <TableCell align="right">{money(r.sidePocketBalance)}</TableCell>
                    <TableCell align="right">{money(r.crystallizedPerformanceFee)}</TableCell>
                    <TableCell>{formatDateShort(r.lastCrystallizationDate)}</TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableContainer>
      <Typography variant="caption" color="text.secondary">
        HWM NAV in green means the class NAV per share is above that investor&apos;s high-water mark.
      </Typography>

      <Dialog open={open} onClose={() => !busy && setOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Crystallize Performance Fees</DialogTitle>
        <DialogContent dividers>
          <DialogContentText sx={{ mb: 2 }}>
            Charges the performance fee on gains above each investor&apos;s high-water mark (plus hurdle, net of loss carryforward)
            and resets their high-water mark to the crystallization NAV.
          </DialogContentText>
          {crystallizeError && <Alert severity="error" sx={{ mb: 2 }}>{crystallizeError}</Alert>}
          <Box sx={{ display: 'grid', gap: 2 }}>
            <TextField select size="small" label="Share Class *" value={form.shareClassId} onChange={(e) => setForm({ ...form, shareClassId: e.target.value })}>
              {shareClasses.map((c) => <MenuItem key={c.id} value={String(c.id)}>{c.name} ({c.code})</MenuItem>)}
            </TextField>
            <TextField size="small" type="date" label="Crystallization Date *" InputLabelProps={{ shrink: true }} value={form.crystallizationDate} onChange={(e) => setForm({ ...form, crystallizationDate: e.target.value })} />
            <TextField
              size="small"
              type="number"
              label="NAV / Share override"
              helperText={selectedClass ? `Blank = current NAV/share ${toNumber(selectedClass.currentNavPerShare).toFixed(4)}` : undefined}
              value={form.navPerShare}
              onChange={(e) => setForm({ ...form, navPerShare: e.target.value })}
            />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
          <Button variant="contained" color="secondary" onClick={crystallize} disabled={busy}>
            {busy ? 'Crystallizing…' : 'Crystallize'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={rollOpen} onClose={() => !rolling && setRollOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Roll Up Series to MAIN</DialogTitle>
        <DialogContent dividers>
          <DialogContentText sx={{ mb: 2 }}>
            Converts each investor&apos;s non-MAIN series shares into the MAIN series of this class at the roll-up NAV.
            Any series the server does not roll up is listed as skipped in the result.
          </DialogContentText>
          {rollError && <Alert severity="error" sx={{ mb: 2 }}>{rollError}</Alert>}
          <Box sx={{ display: 'grid', gap: 2 }}>
            <TextField select size="small" label="Share Class *" value={rollForm.shareClassId} onChange={(e) => setRollForm({ ...rollForm, shareClassId: e.target.value })}>
              {shareClasses.map((c) => <MenuItem key={c.id} value={String(c.id)}>{c.name} ({c.code})</MenuItem>)}
            </TextField>
            <TextField size="small" type="date" label="As-Of Date" InputLabelProps={{ shrink: true }} value={rollForm.asOfDate} onChange={(e) => setRollForm({ ...rollForm, asOfDate: e.target.value })} />
            <TextField
              size="small"
              type="number"
              label="NAV / Share override"
              helperText={rollClass ? `Blank = current NAV/share ${toNumber(rollClass.currentNavPerShare).toFixed(4)}` : undefined}
              value={rollForm.navPerShare}
              onChange={(e) => setRollForm({ ...rollForm, navPerShare: e.target.value })}
            />
          </Box>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
            {seriesToRoll.length === 0
              ? 'No non-MAIN series with open shares in this class on the current ledger.'
              : `${seriesToRoll.length} non-MAIN series position${seriesToRoll.length === 1 ? '' : 's'} will be evaluated: ${seriesToRoll
                  .map((r) => r.seriesCode)
                  .join(', ')}`}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRollOpen(false)} disabled={rolling}>Cancel</Button>
          <Button variant="contained" onClick={rollUp} disabled={rolling}>
            {rolling ? 'Rolling up…' : 'Confirm Roll-Up'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default HighWaterMarksTab;
