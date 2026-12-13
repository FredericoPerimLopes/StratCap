import React, { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Divider,
  FormControlLabel,
  MenuItem,
  Paper,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { RealEstateFeeType, realEstateAPI } from '../../services/api';
import { apiErrorMessage, asRecord, percentToRate, toNumber } from '../../utils/apiData';
import { pick } from '../../utils/strategy';
import { KpiCard, ResultFields, ResultRowsTable } from '../../components/MultiStrategy/StrategyWidgets';

interface TierRow {
  name: string;
  hurdleIrr: string; // percent, '' = none
  emHurdle: string; // multiple, '' = none
  lpSplit: string; // percent
  gpSplit: string; // percent
}

// A common value-add RE structure: 8% pref, then 70/30 to a 12% IRR / 1.5x, 60/40 to 18% / 2.0x, 50/50 above.
const DEFAULT_TIERS: TierRow[] = [
  { name: 'Preferred Return', hurdleIrr: '8', emHurdle: '', lpSplit: '100', gpSplit: '0' },
  { name: 'Tier 2 Promote', hurdleIrr: '12', emHurdle: '1.5', lpSplit: '70', gpSplit: '30' },
  { name: 'Tier 3 Promote', hurdleIrr: '18', emHurdle: '2.0', lpSplit: '60', gpSplit: '40' },
  { name: 'Residual Split', hurdleIrr: '', emHurdle: '', lpSplit: '50', gpSplit: '50' },
];

const FEE_TYPES: { value: RealEstateFeeType; label: string; basis: string }[] = [
  { value: 'acquisition', label: 'Acquisition Fee', basis: 'Purchase price / gross cost' },
  { value: 'asset_management', label: 'Asset Management Fee', basis: 'Gross asset value or equity, prorated by months' },
  { value: 'development', label: 'Development Fee', basis: 'Capex budget / spent' },
  { value: 'disposition', label: 'Disposition Fee', basis: 'Valuation / sale price' },
];

interface Props {
  fundId: number;
  currency: string;
  properties: any[];
}

const PromoteFeesTab: React.FC<Props> = ({ fundId, currency, properties }) => {
  // Promote waterfall
  const [promote, setPromote] = useState({
    totalProceeds: '',
    investedEquity: '',
    holdingPeriodYears: '5',
    hurdleIrr: '8',
    catchUpPct: '50',
    lpSplitAfterHurdle: '80',
    gpPromoteAfterHurdle: '20',
  });
  const [customTiers, setCustomTiers] = useState(false);
  const [tiers, setTiers] = useState<TierRow[]>(DEFAULT_TIERS);
  const [promoteResult, setPromoteResult] = useState<any | null>(null);
  const [promoteError, setPromoteError] = useState<string | null>(null);
  const [calculating, setCalculating] = useState(false);

  // Fees
  const [fee, setFee] = useState({ feeType: 'acquisition' as RealEstateFeeType, propertyId: '', basisAmount: '', rate: '1', equityPercentage: '', periodMonths: '12' });
  const [feeResult, setFeeResult] = useState<any | null>(null);
  const [feeError, setFeeError] = useState<string | null>(null);
  const [feeBusy, setFeeBusy] = useState(false);

  const setTier = (i: number, key: keyof TierRow, value: string) =>
    setTiers((prev) => prev.map((t, idx) => (idx === i ? { ...t, [key]: value } : t)));

  const runPromote = async () => {
    if (!(toNumber(promote.totalProceeds) > 0)) return setPromoteError('Total proceeds must be greater than zero');
    if (!(toNumber(promote.investedEquity) > 0)) return setPromoteError('Invested equity must be greater than zero');
    if (customTiers) {
      const bad = tiers.find((t) => Math.abs(toNumber(t.lpSplit) + toNumber(t.gpSplit) - 100) > 0.0001);
      if (bad) return setPromoteError(`${bad.name || 'A tier'}: LP and GP splits must add up to 100%`);
    }
    const payload: Record<string, unknown> = {
      fundId,
      totalProceeds: promote.totalProceeds.trim(),
      investedEquity: promote.investedEquity.trim(),
      holdingPeriodYears: promote.holdingPeriodYears.trim() || undefined,
    };
    if (customTiers) {
      payload.tiers = tiers.map((t) => ({
        name: t.name.trim() || undefined,
        hurdleIrr: t.hurdleIrr.trim() ? percentToRate(t.hurdleIrr) : undefined,
        emHurdle: t.emHurdle.trim() || undefined,
        lpSplit: percentToRate(t.lpSplit),
        gpSplit: percentToRate(t.gpSplit),
      }));
    } else {
      payload.hurdleIrr = percentToRate(promote.hurdleIrr);
      payload.catchUpPct = percentToRate(promote.catchUpPct);
      payload.lpSplitAfterHurdle = percentToRate(promote.lpSplitAfterHurdle);
      payload.gpPromoteAfterHurdle = percentToRate(promote.gpPromoteAfterHurdle);
    }
    setCalculating(true);
    setPromoteError(null);
    try {
      const res = await realEstateAPI.calculatePromoteWaterfall(payload);
      setPromoteResult(asRecord(res.data));
    } catch (err) {
      setPromoteResult(null);
      setPromoteError(apiErrorMessage(err, 'Promote waterfall calculation failed'));
    } finally {
      setCalculating(false);
    }
  };

  const runFee = async () => {
    if (!fee.propertyId && !(toNumber(fee.basisAmount) > 0)) {
      return setFeeError('Choose a property or enter a basis amount');
    }
    const payload: Record<string, unknown> = { fundId, feeType: fee.feeType };
    if (fee.propertyId) payload.propertyId = Number(fee.propertyId);
    if (fee.basisAmount.trim()) payload.basisAmount = fee.basisAmount.trim();
    if (fee.rate.trim()) payload.rate = percentToRate(fee.rate);
    if (fee.equityPercentage.trim()) payload.equityPercentage = percentToRate(fee.equityPercentage);
    if (fee.feeType === 'asset_management' && fee.periodMonths.trim()) payload.periodMonths = Number(fee.periodMonths);
    setFeeBusy(true);
    setFeeError(null);
    try {
      const res = await realEstateAPI.calculateFee(payload);
      setFeeResult(asRecord(res.data));
    } catch (err) {
      setFeeResult(null);
      setFeeError(apiErrorMessage(err, 'Fee calculation failed'));
    } finally {
      setFeeBusy(false);
    }
  };

  const money = (v: unknown) => {
    if (v === undefined || v === null || v === '') return '—';
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(toNumber(v));
    } catch {
      return toNumber(v).toFixed(0);
    }
  };
  const p = (key: keyof typeof promote, text: string) => (
    <TextField size="small" type="number" label={text} value={promote[key]} onChange={(e) => setPromote({ ...promote, [key]: e.target.value })} />
  );
  const resultTiers: any[] = Array.isArray(promoteResult?.tiers) ? promoteResult.tiers : [];
  const feeAmount = pick(feeResult, 'feeAmount', 'fee', 'amount', 'totalFee');

  return (
    <Box sx={{ display: 'grid', gap: 3 }}>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography variant="h6" gutterBottom>
          Promote Waterfall (IRR / Equity Multiple hurdles)
        </Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, gap: 2, mb: 2 }}>
          {p('totalProceeds', `Total Proceeds (${currency}) *`)}
          {p('investedEquity', `Invested Equity (${currency}) *`)}
          {p('holdingPeriodYears', 'Holding Period (years)')}
        </Box>
        <FormControlLabel
          control={<Switch checked={customTiers} onChange={(e) => setCustomTiers(e.target.checked)} />}
          label="Custom multi-tier IRR / EM hurdles"
        />
        {!customTiers ? (
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(4, 1fr)' }, gap: 2, mt: 1 }}>
            {p('hurdleIrr', 'Preferred Return IRR (%)')}
            {p('catchUpPct', 'GP Catch-Up (%)')}
            {p('lpSplitAfterHurdle', 'LP Split After Hurdle (%)')}
            {p('gpPromoteAfterHurdle', 'GP Promote After Hurdle (%)')}
            <Typography variant="caption" color="text.secondary" sx={{ gridColumn: '1 / -1' }}>
              Standard 4 tiers: return of capital (100% LP) → preferred return → GP catch-up → promote split.
            </Typography>
          </Box>
        ) : (
          <Table size="small" sx={{ mt: 1 }}>
            <TableHead>
              <TableRow>
                <TableCell>Tier</TableCell>
                <TableCell>IRR Hurdle (%)</TableCell>
                <TableCell>EM Hurdle (x)</TableCell>
                <TableCell>LP Split (%)</TableCell>
                <TableCell>GP Split (%)</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {tiers.map((t, i) => (
                <TableRow key={i}>
                  {(['name', 'hurdleIrr', 'emHurdle', 'lpSplit', 'gpSplit'] as const).map((k) => (
                    <TableCell key={k}>
                      <TextField
                        size="small"
                        variant="standard"
                        type={k === 'name' ? 'text' : 'number'}
                        value={t[k]}
                        placeholder={k === 'hurdleIrr' || k === 'emHurdle' ? 'none' : undefined}
                        onChange={(e) => setTier(i, k, e.target.value)}
                        inputProps={{ 'aria-label': `Tier ${i + 1} ${k}` }}
                      />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Box sx={{ mt: 2 }}>
          <Button variant="contained" onClick={runPromote} disabled={calculating}>
            {calculating ? 'Calculating…' : 'Calculate Promote'}
          </Button>
        </Box>
        {promoteError && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {promoteError}
          </Alert>
        )}
        {promoteResult && (
          <Box sx={{ mt: 2 }}>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)', md: 'repeat(5, 1fr)' }, gap: 2, mb: 2 }}>
              <KpiCard label="Net Profit" value={money(promoteResult.netProfit)} />
              <KpiCard
                label="Realized Multiple"
                value={promoteResult.realizedMultiple !== undefined ? `${toNumber(promoteResult.realizedMultiple).toFixed(2)}x` : '—'}
              />
              <KpiCard label="LP Total" value={money(promoteResult.lpTotal)} />
              <KpiCard label="GP Total" value={money(promoteResult.gpTotal)} />
              <KpiCard label="GP Promote" value={money(promoteResult.gpPromoteTotal)} />
            </Box>
            <Typography variant="subtitle2" gutterBottom>
              Distribution by tier
            </Typography>
            <ResultRowsTable rows={resultTiers} currency={currency} emptyText="The calculation returned no tiers." />
          </Box>
        )}
      </Paper>

      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography variant="h6" gutterBottom>
          Real Estate Fee Calculator
        </Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, gap: 2 }}>
          <TextField
            select
            size="small"
            label="Fee Type"
            value={fee.feeType}
            helperText={FEE_TYPES.find((f) => f.value === fee.feeType)?.basis}
            onChange={(e) => setFee({ ...fee, feeType: e.target.value as RealEstateFeeType })}
          >
            {FEE_TYPES.map((f) => (
              <MenuItem key={f.value} value={f.value}>{f.label}</MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            label="Property"
            value={fee.propertyId}
            helperText="Basis comes from the property when no amount is entered"
            onChange={(e) => setFee({ ...fee, propertyId: e.target.value })}
          >
            <MenuItem value="">None (use basis amount)</MenuItem>
            {properties.map((pr) => (
              <MenuItem key={pr.id} value={String(pr.id)}>{pr.name} ({pr.code})</MenuItem>
            ))}
          </TextField>
          <TextField size="small" type="number" label={`Basis Amount (${currency})`} value={fee.basisAmount} onChange={(e) => setFee({ ...fee, basisAmount: e.target.value })} />
          <TextField size="small" type="number" label="Fee Rate (%)" value={fee.rate} onChange={(e) => setFee({ ...fee, rate: e.target.value })} />
          <TextField size="small" type="number" label="JV Equity Share (%)" helperText="Blank = 100%" value={fee.equityPercentage} onChange={(e) => setFee({ ...fee, equityPercentage: e.target.value })} />
          {fee.feeType === 'asset_management' && (
            <TextField size="small" type="number" label="Period (months)" value={fee.periodMonths} onChange={(e) => setFee({ ...fee, periodMonths: e.target.value })} />
          )}
        </Box>
        <Box sx={{ mt: 2 }}>
          <Button variant="contained" onClick={runFee} disabled={feeBusy}>
            {feeBusy ? 'Calculating…' : 'Calculate Fee'}
          </Button>
        </Box>
        {feeError && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {feeError}
          </Alert>
        )}
        {feeResult && (
          <Box sx={{ mt: 2 }}>
            <Typography variant="h5" sx={{ fontWeight: 600 }}>
              {money(feeAmount)}
            </Typography>
            <Divider sx={{ my: 1.5 }} />
            <ResultFields result={feeResult} currency={currency} />
          </Box>
        )}
      </Paper>
    </Box>
  );
};

export default PromoteFeesTab;
