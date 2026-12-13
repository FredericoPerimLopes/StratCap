import React, { useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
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
import { Add as AddIcon, Edit as EditIcon, PriceChange as StrikeIcon } from '@mui/icons-material';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { hedgeFundAPI } from '../../services/api';
import { apiErrorMessage, formatDateShort, formatMoney, percentToRate, rateToPercent, toNumber, todayISO } from '../../utils/apiData';
import { pct } from '../../utils/strategy';

const SERIES_COLORS = ['#3f51b5', '#2e7d32', '#ed6c02', '#9c27b0', '#0288d1', '#d32f2f'];
const FREQUENCIES = ['monthly', 'quarterly', 'annually', 'on_redemption'];
const label = (v?: string) => (v ? v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '—');
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));

const EMPTY_CLASS = {
  name: '',
  code: '',
  currency: '',
  managementFeeRate: '2',
  performanceFeeRate: '20',
  hurdleRate: '0',
  highWaterMarkEnabled: true,
  lockUpMonths: '12',
  noticePeriodDays: '30',
  investorGatePct: '',
  fundGatePct: '',
  sidePocketEligible: true,
  crystallizationFrequency: 'annually',
  initialNavPerShare: '100',
  status: 'active',
};
type ClassForm = typeof EMPTY_CLASS;

const classToForm = (c: any): ClassForm => ({
  name: str(c.name),
  code: str(c.code),
  currency: str(c.currency),
  managementFeeRate: rateToPercent(c.managementFeeRate),
  performanceFeeRate: rateToPercent(c.performanceFeeRate),
  hurdleRate: rateToPercent(c.hurdleRate),
  highWaterMarkEnabled: c.highWaterMarkEnabled !== false,
  lockUpMonths: str(c.lockUpMonths ?? 0),
  noticePeriodDays: str(c.noticePeriodDays ?? 0),
  investorGatePct: rateToPercent(c.investorGatePct),
  fundGatePct: rateToPercent(c.fundGatePct),
  sidePocketEligible: c.sidePocketEligible !== false,
  crystallizationFrequency: c.crystallizationFrequency || 'annually',
  initialNavPerShare: str(c.initialNavPerShare ?? '100'),
  status: c.status || 'active',
});

const EMPTY_STRIKE = {
  shareClassId: '',
  valuationDate: todayISO(),
  frequency: 'monthly',
  grossAssetValue: '',
  liabilities: '0',
  managementFeeAccrued: '0',
  performanceFeeAccrued: '0',
  totalShares: '',
  longExposure: '',
  shortExposure: '',
  marginRequirement: '',
  notes: '',
};
type StrikeForm = typeof EMPTY_STRIKE;

interface Props {
  fundId: number;
  currency: string;
  shareClasses: any[];
  valuations: any[];
  loading: boolean;
  onChanged: () => void;
}

const ShareClassesTab: React.FC<Props> = ({ fundId, currency, shareClasses, valuations, loading, onChanged }) => {
  const [classOpen, setClassOpen] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [classForm, setClassForm] = useState<ClassForm>(EMPTY_CLASS);
  const [classError, setClassError] = useState<string | null>(null);
  const [savingClass, setSavingClass] = useState(false);

  const [strikeOpen, setStrikeOpen] = useState(false);
  const [strike, setStrike] = useState<StrikeForm>(EMPTY_STRIKE);
  const [strikeError, setStrikeError] = useState<string | null>(null);
  const [striking, setStriking] = useState(false);

  const classById = useMemo(() => new Map(shareClasses.map((c) => [c.id, c])), [shareClasses]);
  const money = (v: unknown, code = currency) => formatMoney(v, code || currency);

  const openClass = (c?: any) => {
    setEditing(c || null);
    setClassForm(c ? classToForm(c) : { ...EMPTY_CLASS, currency });
    setClassError(null);
    setClassOpen(true);
  };

  const setC = (key: keyof ClassForm) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setClassForm((prev) => ({ ...prev, [key]: e.target.value }));

  const saveClass = async () => {
    const f = classForm;
    if (!f.name.trim() || !f.code.trim()) return setClassError('Name and code are required');
    for (const [key, text, max] of [
      ['managementFeeRate', 'Management fee', 10],
      ['performanceFeeRate', 'Performance fee', 50],
      ['hurdleRate', 'Hurdle', 100],
    ] as const) {
      const n = toNumber(f[key]);
      if (n < 0 || n > max) return setClassError(`${text} must be between 0 and ${max}%`);
    }
    for (const key of ['investorGatePct', 'fundGatePct'] as const) {
      if (f[key].trim() && !(toNumber(f[key]) > 0 && toNumber(f[key]) <= 100)) {
        return setClassError('Gates must be between 0 and 100%');
      }
    }
    if (!editing && !(toNumber(f.initialNavPerShare) > 0)) return setClassError('Initial NAV per share must be positive');

    const payload: Record<string, unknown> = {
      name: f.name.trim(),
      code: f.code.trim(),
      currency: (f.currency || currency).trim().toUpperCase(),
      managementFeeRate: percentToRate(f.managementFeeRate),
      performanceFeeRate: percentToRate(f.performanceFeeRate),
      hurdleRate: percentToRate(f.hurdleRate),
      highWaterMarkEnabled: f.highWaterMarkEnabled,
      lockUpMonths: Number(f.lockUpMonths) || 0,
      noticePeriodDays: Number(f.noticePeriodDays) || 0,
      investorGatePct: f.investorGatePct.trim() ? percentToRate(f.investorGatePct) : null,
      fundGatePct: f.fundGatePct.trim() ? percentToRate(f.fundGatePct) : null,
      sidePocketEligible: f.sidePocketEligible,
      crystallizationFrequency: f.crystallizationFrequency,
    };
    if (editing) payload.status = f.status;
    else payload.initialNavPerShare = f.initialNavPerShare.trim();

    setSavingClass(true);
    setClassError(null);
    try {
      if (editing) await hedgeFundAPI.updateShareClass(editing.id, payload);
      else await hedgeFundAPI.createShareClass(fundId, payload);
      setClassOpen(false);
      onChanged();
    } catch (err) {
      setClassError(apiErrorMessage(err, 'Failed to save share class'));
    } finally {
      setSavingClass(false);
    }
  };

  const strikeClass = classById.get(Number(strike.shareClassId));
  const strikePreview = useMemo(() => {
    const nav =
      toNumber(strike.grossAssetValue) -
      toNumber(strike.liabilities) -
      toNumber(strike.managementFeeAccrued) -
      toNumber(strike.performanceFeeAccrued);
    const shares = toNumber(strike.totalShares) > 0 ? toNumber(strike.totalShares) : toNumber(strikeClass?.totalShares);
    // A first strike with no shares outstanding seeds shares at the class's current NAV/share.
    const navPerShare = shares > 0 ? nav / shares : toNumber(strikeClass?.currentNavPerShare) || null;
    const prior = toNumber(strikeClass?.currentNavPerShare);
    return { nav, shares, navPerShare, change: navPerShare && prior > 0 ? navPerShare / prior - 1 : null };
  }, [strike, strikeClass]);

  const openStrike = () => {
    setStrike({ ...EMPTY_STRIKE, shareClassId: shareClasses[0] ? String(shareClasses[0].id) : '' });
    setStrikeError(null);
    setStrikeOpen(true);
  };

  const setS = (key: keyof StrikeForm) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setStrike((prev) => ({ ...prev, [key]: e.target.value }));

  const submitStrike = async () => {
    if (!strike.shareClassId) return setStrikeError('Choose a share class');
    if (!(toNumber(strike.grossAssetValue) > 0)) return setStrikeError('Gross asset value must be greater than zero');
    if (strikePreview.nav <= 0) return setStrikeError('Net asset value after liabilities and fees must be positive');
    const payload: Record<string, unknown> = {
      shareClassId: Number(strike.shareClassId),
      valuationDate: strike.valuationDate,
      frequency: strike.frequency,
      grossAssetValue: strike.grossAssetValue.trim(),
      liabilities: strike.liabilities.trim() || '0',
      managementFeeAccrued: strike.managementFeeAccrued.trim() || '0',
      performanceFeeAccrued: strike.performanceFeeAccrued.trim() || '0',
    };
    (['totalShares', 'longExposure', 'shortExposure', 'marginRequirement', 'notes'] as const).forEach((k) => {
      if (strike[k].trim()) payload[k] = strike[k].trim();
    });
    setStriking(true);
    setStrikeError(null);
    try {
      await hedgeFundAPI.strikeNav(fundId, payload);
      setStrikeOpen(false);
      onChanged();
    } catch (err) {
      setStrikeError(apiErrorMessage(err, 'Failed to strike NAV'));
    } finally {
      setStriking(false);
    }
  };

  const sortedValuations = useMemo(
    () => [...valuations].sort((x, y) => String(x.valuationDate).localeCompare(String(y.valuationDate))),
    [valuations]
  );
  const chart = useMemo(() => {
    const classIds = Array.from(new Set(sortedValuations.map((v) => v.shareClassId)));
    const rows = new Map<string, Record<string, any>>();
    sortedValuations.forEach((v) => {
      const date = String(v.valuationDate).slice(0, 10);
      const row = rows.get(date) || { date };
      row[`c${v.shareClassId}`] = toNumber(v.navPerShare);
      rows.set(date, row);
    });
    return { classIds, data: Array.from(rows.values()) };
  }, [sortedValuations]);

  return (
    <Box sx={{ display: 'grid', gap: 3 }}>
      <Box>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
          <Typography variant="h6">Share Classes</Typography>
          <Box sx={{ display: 'flex', gap: 1 }}>
            <Button variant="outlined" startIcon={<StrikeIcon />} onClick={openStrike} disabled={shareClasses.length === 0}>
              Strike NAV
            </Button>
            <Button variant="contained" startIcon={<AddIcon />} onClick={() => openClass()}>
              Add Share Class
            </Button>
          </Box>
        </Box>
        <TableContainer component={Paper} variant="outlined">
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Class</TableCell>
                <TableCell align="right">Mgmt / Perf Fee</TableCell>
                <TableCell align="right">Hurdle</TableCell>
                <TableCell>Lock-Up / Notice</TableCell>
                <TableCell>Gates (Inv / Fund)</TableCell>
                <TableCell>HWM / Side Pocket</TableCell>
                <TableCell>Crystallization</TableCell>
                <TableCell align="right">NAV / Share</TableCell>
                <TableCell align="right">Shares</TableCell>
                <TableCell align="right">Class NAV</TableCell>
                <TableCell>Status</TableCell>
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {loading && shareClasses.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={12} align="center" sx={{ py: 4 }}>
                    <CircularProgress size={28} />
                  </TableCell>
                </TableRow>
              ) : shareClasses.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={12} align="center" sx={{ py: 4 }}>
                    <Typography color="text.secondary">No share classes yet. Add one to start dealing.</Typography>
                  </TableCell>
                </TableRow>
              ) : (
                shareClasses.map((c) => (
                  <TableRow key={c.id} hover>
                    <TableCell>
                      <Typography variant="subtitle2">{c.name}</Typography>
                      <Typography variant="caption" color="text.secondary">{c.code} · {c.currency}</Typography>
                    </TableCell>
                    <TableCell align="right">{pct(c.managementFeeRate)} / {pct(c.performanceFeeRate)}</TableCell>
                    <TableCell align="right">{pct(c.hurdleRate)}</TableCell>
                    <TableCell>{c.lockUpMonths ?? 0} mo / {c.noticePeriodDays ?? 0} days</TableCell>
                    <TableCell>{c.investorGatePct ? pct(c.investorGatePct, 0) : 'None'} / {c.fundGatePct ? pct(c.fundGatePct, 0) : 'None'}</TableCell>
                    <TableCell>
                      {c.highWaterMarkEnabled === false ? 'No HWM' : 'HWM'} · {c.sidePocketEligible === false ? 'No SP' : 'SP eligible'}
                    </TableCell>
                    <TableCell>{label(c.crystallizationFrequency)}</TableCell>
                    <TableCell align="right">{toNumber(c.currentNavPerShare).toFixed(4)}</TableCell>
                    <TableCell align="right">{toNumber(c.totalShares).toLocaleString('en-US', { maximumFractionDigits: 4 })}</TableCell>
                    <TableCell align="right">{money(c.totalNav, c.currency)}</TableCell>
                    <TableCell>
                      <Chip size="small" label={label(c.status)} color={c.status === 'active' ? 'success' : 'default'} />
                    </TableCell>
                    <TableCell>
                      <IconButton size="small" onClick={() => openClass(c)} aria-label={`Edit ${c.name}`}>
                        <EditIcon fontSize="small" />
                      </IconButton>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableContainer>
      </Box>

      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography variant="h6" gutterBottom>NAV per Share</Typography>
        {chart.data.length === 0 ? (
          <Typography variant="body2" color="text.secondary">No NAV has been struck yet.</Typography>
        ) : (
          <Box sx={{ height: 280 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chart.data} margin={{ top: 8, right: 16, bottom: 8, left: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
                <XAxis dataKey="date" tick={{ fontSize: 12 }} />
                <YAxis tick={{ fontSize: 12 }} domain={['auto', 'auto']} />
                <Tooltip formatter={(v: unknown) => toNumber(v).toFixed(4)} />
                <Legend />
                {chart.classIds.map((id, i) => (
                  <Line
                    key={id}
                    type="monotone"
                    dataKey={`c${id}`}
                    name={classById.get(id)?.code || `Class ${id}`}
                    stroke={SERIES_COLORS[i % SERIES_COLORS.length]}
                    strokeWidth={2}
                    dot={{ r: 3 }}
                    connectNulls
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </Box>
        )}
      </Paper>

      <Box>
        <Typography variant="h6" gutterBottom>NAV Valuations</Typography>
        <TableContainer component={Paper} variant="outlined">
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Date</TableCell>
                <TableCell>Class</TableCell>
                <TableCell align="right">Gross Assets</TableCell>
                <TableCell align="right">Liabilities</TableCell>
                <TableCell align="right">Fees Accrued</TableCell>
                <TableCell align="right">NAV</TableCell>
                <TableCell align="right">Shares</TableCell>
                <TableCell align="right">NAV / Share</TableCell>
                <TableCell align="right">Gross / Net Return</TableCell>
                <TableCell>Status</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {sortedValuations.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={10} align="center" sx={{ py: 3 }}>
                    <Typography color="text.secondary">No valuations recorded.</Typography>
                  </TableCell>
                </TableRow>
              ) : (
                [...sortedValuations].reverse().map((v) => (
                  <TableRow key={v.id}>
                    <TableCell>{formatDateShort(v.valuationDate)}</TableCell>
                    <TableCell>{classById.get(v.shareClassId)?.code || v.shareClassId}</TableCell>
                    <TableCell align="right">{money(v.grossAssetValue)}</TableCell>
                    <TableCell align="right">{money(v.liabilities)}</TableCell>
                    <TableCell align="right">{money(toNumber(v.managementFeeAccrued) + toNumber(v.performanceFeeAccrued))}</TableCell>
                    <TableCell align="right">{money(v.netAssetValue)}</TableCell>
                    <TableCell align="right">{toNumber(v.totalShares).toLocaleString('en-US', { maximumFractionDigits: 4 })}</TableCell>
                    <TableCell align="right">{toNumber(v.navPerShare).toFixed(4)}</TableCell>
                    <TableCell align="right">{pct(v.grossReturnPct)} / {pct(v.netReturnPct)}</TableCell>
                    <TableCell>{label(v.status)}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableContainer>
      </Box>

      {/* Share class create / edit */}
      <Dialog open={classOpen} onClose={() => !savingClass && setClassOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>{editing ? `Edit ${editing.name}` : 'Add Share Class'}</DialogTitle>
        <DialogContent dividers>
          {classError && <Alert severity="error" sx={{ mb: 2 }}>{classError}</Alert>}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, gap: 2 }}>
            <TextField size="small" label="Class Name *" value={classForm.name} onChange={setC('name')} />
            <TextField size="small" label="Class Code *" value={classForm.code} onChange={setC('code')} />
            <TextField size="small" label="Currency" value={classForm.currency} onChange={setC('currency')} inputProps={{ maxLength: 3 }} />
            <TextField size="small" type="number" label="Management Fee (%)" value={classForm.managementFeeRate} onChange={setC('managementFeeRate')} />
            <TextField size="small" type="number" label="Performance Fee (%)" value={classForm.performanceFeeRate} onChange={setC('performanceFeeRate')} />
            <TextField size="small" type="number" label="Hurdle Rate (%)" value={classForm.hurdleRate} onChange={setC('hurdleRate')} />
            <TextField size="small" type="number" label="Lock-Up (months)" value={classForm.lockUpMonths} onChange={setC('lockUpMonths')} />
            <TextField size="small" type="number" label="Notice Period (days)" value={classForm.noticePeriodDays} onChange={setC('noticePeriodDays')} />
            <TextField size="small" select label="Crystallization" value={classForm.crystallizationFrequency} onChange={setC('crystallizationFrequency')}>
              {FREQUENCIES.map((f) => <MenuItem key={f} value={f}>{label(f)}</MenuItem>)}
            </TextField>
            <TextField size="small" type="number" label="Investor Gate (%)" helperText="Max of a position redeemable per dealing date" value={classForm.investorGatePct} onChange={setC('investorGatePct')} />
            <TextField size="small" type="number" label="Fund Gate (%)" helperText="Max of class NAV redeemable per dealing date" value={classForm.fundGatePct} onChange={setC('fundGatePct')} />
            {editing ? (
              <TextField size="small" select label="Status" value={classForm.status} onChange={setC('status')}>
                <MenuItem value="active">Active</MenuItem>
                <MenuItem value="soft_closed">Soft Closed</MenuItem>
                <MenuItem value="closed">Closed</MenuItem>
              </TextField>
            ) : (
              <TextField size="small" type="number" label="Initial NAV / Share *" value={classForm.initialNavPerShare} onChange={setC('initialNavPerShare')} />
            )}
            <FormControlLabel
              control={<Switch checked={classForm.highWaterMarkEnabled} onChange={(e) => setClassForm({ ...classForm, highWaterMarkEnabled: e.target.checked })} />}
              label="High-water mark"
            />
            <FormControlLabel
              control={<Switch checked={classForm.sidePocketEligible} onChange={(e) => setClassForm({ ...classForm, sidePocketEligible: e.target.checked })} />}
              label="Side pocket eligible"
            />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setClassOpen(false)} disabled={savingClass}>Cancel</Button>
          <Button variant="contained" onClick={saveClass} disabled={savingClass}>
            {savingClass ? 'Saving…' : editing ? 'Save Share Class' : 'Add Share Class'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Strike NAV */}
      <Dialog open={strikeOpen} onClose={() => !striking && setStrikeOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>Strike NAV</DialogTitle>
        <DialogContent dividers>
          {strikeError && <Alert severity="error" sx={{ mb: 2 }}>{strikeError}</Alert>}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, gap: 2 }}>
            <TextField size="small" select label="Share Class *" value={strike.shareClassId} onChange={setS('shareClassId')}>
              {shareClasses.map((c) => <MenuItem key={c.id} value={String(c.id)}>{c.name} ({c.code})</MenuItem>)}
            </TextField>
            <TextField size="small" type="date" label="Valuation Date *" InputLabelProps={{ shrink: true }} value={strike.valuationDate} onChange={setS('valuationDate')} />
            <TextField size="small" select label="Frequency" value={strike.frequency} onChange={setS('frequency')}>
              {['daily', 'weekly', 'monthly', 'quarterly'].map((f) => <MenuItem key={f} value={f}>{label(f)}</MenuItem>)}
            </TextField>
            <TextField size="small" type="number" label="Gross Asset Value *" value={strike.grossAssetValue} onChange={setS('grossAssetValue')} />
            <TextField size="small" type="number" label="Liabilities" value={strike.liabilities} onChange={setS('liabilities')} />
            <TextField size="small" type="number" label="Total Shares" helperText="Blank = shares outstanding" value={strike.totalShares} onChange={setS('totalShares')} />
            <TextField size="small" type="number" label="Mgmt Fee Accrued" value={strike.managementFeeAccrued} onChange={setS('managementFeeAccrued')} />
            <TextField size="small" type="number" label="Perf Fee Accrued" value={strike.performanceFeeAccrued} onChange={setS('performanceFeeAccrued')} />
            <TextField size="small" type="number" label="Margin Requirement" value={strike.marginRequirement} onChange={setS('marginRequirement')} />
            <TextField size="small" type="number" label="Long Exposure" value={strike.longExposure} onChange={setS('longExposure')} />
            <TextField size="small" type="number" label="Short Exposure" value={strike.shortExposure} onChange={setS('shortExposure')} />
            <TextField size="small" label="Notes" value={strike.notes} onChange={setS('notes')} />
          </Box>
          <Paper variant="outlined" sx={{ p: 2, mt: 2, bgcolor: 'grey.50', display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 2 }}>
            <Box>
              <Typography variant="caption" color="text.secondary">Net Asset Value</Typography>
              <Typography variant="h6">{money(strikePreview.nav, strikeClass?.currency)}</Typography>
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">NAV / Share</Typography>
              <Typography variant="h6">{strikePreview.navPerShare ? strikePreview.navPerShare.toFixed(4) : '—'}</Typography>
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">Change vs. current</Typography>
              <Typography variant="h6">{strikePreview.change === null ? '—' : pct(strikePreview.change)}</Typography>
            </Box>
          </Paper>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setStrikeOpen(false)} disabled={striking}>Cancel</Button>
          <Button variant="contained" onClick={submitStrike} disabled={striking}>
            {striking ? 'Striking…' : 'Strike NAV'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default ShareClassesTab;
