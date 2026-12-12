import React, { useCallback, useEffect, useState } from 'react';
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
import { Add as AddIcon, Construction as DrawIcon } from '@mui/icons-material';
import { PropertyDebtLoanType, realEstateAPI } from '../../services/api';
import {
  apiErrorMessage,
  asList,
  asRecord,
  formatDateShort,
  formatMoney,
  percentToRate,
  toNumber,
  todayISO,
} from '../../utils/apiData';
import { multiple, pct } from '../../utils/strategy';
import { describeBreach } from '../../components/MultiStrategy/StrategyWidgets';

const LOAN_TYPES: { value: PropertyDebtLoanType; label: string }[] = [
  { value: 'senior_mortgage', label: 'Senior Mortgage' },
  { value: 'construction', label: 'Construction Loan' },
  { value: 'mezzanine', label: 'Mezzanine' },
  { value: 'bridge', label: 'Bridge Loan' },
  { value: 'preferred_equity', label: 'Preferred Equity' },
];
const loanLabel = (v: string) => LOAN_TYPES.find((t) => t.value === v)?.label ?? v;

const EMPTY_DEBT = {
  lender: '',
  loanNumber: '',
  loanType: 'senior_mortgage' as PropertyDebtLoanType,
  rateType: 'fixed',
  interestRate: '', // percent
  spread: '', // percent
  originationDate: todayISO(),
  maturityDate: '',
  originalPrincipal: '',
  committedAmount: '',
  currentBalance: '',
  amortizationMonths: '',
  ioPeriodMonths: '0',
  annualDebtService: '',
  minDscrCovenant: '',
  maxLtvCovenant: '', // percent
};
type DebtForm = typeof EMPTY_DEBT;

const remainingOf = (d: any) => Math.max(0, toNumber(d.committedAmount) - toNumber(d.currentBalance));

interface Props {
  currency: string;
  properties: any[];
  onChanged: () => void;
}

const PropertyDebtTab: React.FC<Props> = ({ currency, properties, onChanged }) => {
  const [propertyId, setPropertyId] = useState<number | ''>(properties[0]?.id ?? '');
  const [debts, setDebts] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [debtOpen, setDebtOpen] = useState(false);
  const [debtForm, setDebtForm] = useState<DebtForm>(EMPTY_DEBT);
  const [debtError, setDebtError] = useState<string | null>(null);
  const [savingDebt, setSavingDebt] = useState(false);

  const [drawDebt, setDrawDebt] = useState<any | null>(null);
  const [draw, setDraw] = useState({ drawAmount: '', drawDate: todayISO(), description: '', capexCategory: '' });
  const [drawError, setDrawError] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [drawResult, setDrawResult] = useState<any | null>(null);

  const money = (v: unknown) => formatMoney(v, currency);

  useEffect(() => {
    if (propertyId === '' || !properties.some((p) => p.id === propertyId)) setPropertyId(properties[0]?.id ?? '');
  }, [properties, propertyId]);

  const loadDebts = useCallback(async () => {
    if (propertyId === '') {
      setDebts([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await realEstateAPI.getPropertyDebt(propertyId);
      setDebts(asList(res.data));
    } catch (err) {
      setDebts([]);
      setError(apiErrorMessage(err, 'Failed to load property debt'));
    } finally {
      setLoading(false);
    }
  }, [propertyId]);

  useEffect(() => {
    loadDebts();
  }, [loadDebts]);

  const property = properties.find((p) => p.id === propertyId);

  const setD = (key: keyof DebtForm) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setDebtForm((prev) => ({ ...prev, [key]: e.target.value }));

  const handleCreateDebt = async () => {
    const f = debtForm;
    if (!f.lender.trim()) return setDebtError('Lender is required');
    if (f.interestRate.trim() === '' || toNumber(f.interestRate) < 0) return setDebtError('Interest rate is required');
    if (!f.originationDate || !f.maturityDate) return setDebtError('Origination and maturity dates are required');
    if (f.maturityDate <= f.originationDate) return setDebtError('Maturity must be after origination');
    if (!(toNumber(f.originalPrincipal) > 0) && !(toNumber(f.committedAmount) > 0)) {
      return setDebtError('Enter the original principal or the committed amount');
    }
    const committed = f.committedAmount.trim() || f.originalPrincipal.trim();
    // A construction loan starts undrawn; other loans fund the principal at closing.
    const balance = f.currentBalance.trim() || (f.loanType === 'construction' ? '0' : f.originalPrincipal.trim() || committed);
    if (toNumber(balance) > toNumber(committed)) return setDebtError('Current balance cannot exceed the committed amount');

    const payload: Record<string, unknown> = {
      lender: f.lender.trim(),
      loanType: f.loanType,
      rateType: f.rateType,
      interestRate: percentToRate(f.interestRate),
      originationDate: f.originationDate,
      maturityDate: f.maturityDate,
      originalPrincipal: f.originalPrincipal.trim() || committed,
      committedAmount: committed,
      currentBalance: balance,
      ioPeriodMonths: Number(f.ioPeriodMonths) || 0,
    };
    if (f.loanNumber.trim()) payload.loanNumber = f.loanNumber.trim();
    if (f.spread.trim()) payload.spread = percentToRate(f.spread);
    if (f.amortizationMonths.trim()) payload.amortizationMonths = Number(f.amortizationMonths);
    if (f.annualDebtService.trim()) payload.annualDebtService = f.annualDebtService.trim();
    if (f.minDscrCovenant.trim()) payload.minDscrCovenant = f.minDscrCovenant.trim();
    if (f.maxLtvCovenant.trim()) payload.maxLtvCovenant = percentToRate(f.maxLtvCovenant);

    setSavingDebt(true);
    setDebtError(null);
    try {
      await realEstateAPI.createPropertyDebt(Number(propertyId), payload);
      setDebtOpen(false);
      await loadDebts();
      onChanged();
    } catch (err) {
      setDebtError(apiErrorMessage(err, 'Failed to add debt'));
    } finally {
      setSavingDebt(false);
    }
  };

  const openDraw = (d: any) => {
    setDrawDebt(d);
    setDraw({ drawAmount: '', drawDate: todayISO(), description: '', capexCategory: '' });
    setDrawError(null);
    setDrawResult(null);
  };

  const remainingBefore = drawDebt ? remainingOf(drawDebt) : 0;
  const remainingAfter = remainingBefore - toNumber(draw.drawAmount);

  const handleDraw = async () => {
    if (!drawDebt) return;
    if (!(toNumber(draw.drawAmount) > 0)) return setDrawError('Draw amount must be greater than zero');
    if (remainingAfter < 0) return setDrawError(`Draw exceeds the remaining commitment of ${money(remainingBefore)}`);
    setDrawing(true);
    setDrawError(null);
    try {
      const res = await realEstateAPI.drawDebt(drawDebt.id, {
        drawAmount: draw.drawAmount.trim(),
        drawDate: draw.drawDate || undefined,
        description: draw.description.trim() || undefined,
        capexCategory: draw.capexCategory.trim() || undefined,
      });
      const result = asRecord<any>(res.data) || {};
      setDrawResult(result);
      if (result.debt) setDrawDebt(result.debt);
      setDraw((prev) => ({ ...prev, drawAmount: '', description: '' }));
      await loadDebts();
      onChanged();
    } catch (err) {
      setDrawError(apiErrorMessage(err, 'Failed to record draw'));
    } finally {
      setDrawing(false);
    }
  };

  const drawBreaches: any[] = Array.isArray(drawResult?.covenantBreaches) ? drawResult.covenantBreaches : [];
  const schedule: any[] = Array.isArray(drawDebt?.drawSchedule) ? drawDebt.drawSchedule : [];

  if (properties.length === 0) {
    return <Alert severity="info">Add a property first; debt is recorded per property.</Alert>;
  }

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 2, mb: 2 }}>
        <TextField
          select
          size="small"
          label="Property"
          value={propertyId}
          onChange={(e) => setPropertyId(Number(e.target.value))}
          sx={{ minWidth: 320 }}
        >
          {properties.map((p) => (
            <MenuItem key={p.id} value={p.id}>
              {p.name} ({p.code})
            </MenuItem>
          ))}
        </TextField>
        {property && (
          <Typography variant="body2" color="text.secondary">
            Valuation {money(property.currentValuation)} · LTV {pct(property.ltv)} · DSCR {multiple(property.dscr)} · Debt yield{' '}
            {pct(property.debtYield)}
          </Typography>
        )}
        <Button
          variant="contained"
          startIcon={<AddIcon />}
          onClick={() => {
            setDebtForm(EMPTY_DEBT);
            setDebtError(null);
            setDebtOpen(true);
          }}
        >
          Add Debt
        </Button>
      </Box>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}

      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Lender / Loan</TableCell>
              <TableCell>Type</TableCell>
              <TableCell align="right">Rate</TableCell>
              <TableCell align="right">Committed</TableCell>
              <TableCell align="right">Balance</TableCell>
              <TableCell align="right">Remaining</TableCell>
              <TableCell align="right">Debt Service / yr</TableCell>
              <TableCell>Maturity</TableCell>
              <TableCell>Covenants</TableCell>
              <TableCell>Status</TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={11} align="center" sx={{ py: 4 }}>
                  <CircularProgress size={28} />
                </TableCell>
              </TableRow>
            ) : debts.length === 0 ? (
              <TableRow>
                <TableCell colSpan={11} align="center" sx={{ py: 4 }}>
                  <Typography color="text.secondary">No debt recorded for this property.</Typography>
                </TableCell>
              </TableRow>
            ) : (
              debts.map((d) => (
                <TableRow key={d.id} hover>
                  <TableCell>
                    <Typography variant="subtitle2">{d.lender}</Typography>
                    <Typography variant="caption" color="text.secondary">{d.loanNumber || '—'}</Typography>
                  </TableCell>
                  <TableCell>{loanLabel(d.loanType)}</TableCell>
                  <TableCell align="right">
                    {pct(d.interestRate)} {d.rateType === 'floating' ? `(float${d.spread ? ` +${pct(d.spread)}` : ''})` : ''}
                  </TableCell>
                  <TableCell align="right">{money(d.committedAmount)}</TableCell>
                  <TableCell align="right">{money(d.currentBalance)}</TableCell>
                  <TableCell align="right">{money(remainingOf(d))}</TableCell>
                  <TableCell align="right">{money(d.annualDebtService)}</TableCell>
                  <TableCell>{formatDateShort(d.maturityDate)}</TableCell>
                  <TableCell>
                    {d.minDscrCovenant ? `DSCR ≥ ${multiple(d.minDscrCovenant)}` : ''}
                    {d.minDscrCovenant && d.maxLtvCovenant ? ' · ' : ''}
                    {d.maxLtvCovenant ? `LTV ≤ ${pct(d.maxLtvCovenant)}` : ''}
                    {!d.minDscrCovenant && !d.maxLtvCovenant ? '—' : ''}
                  </TableCell>
                  <TableCell>
                    <Chip size="small" label={d.status || 'active'} color={d.status === 'defaulted' ? 'error' : 'default'} />
                  </TableCell>
                  <TableCell align="right">
                    <Button size="small" startIcon={<DrawIcon />} onClick={() => openDraw(d)} disabled={remainingOf(d) <= 0}>
                      Record Draw
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableContainer>

      {/* Add debt */}
      <Dialog open={debtOpen} onClose={() => !savingDebt && setDebtOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>Add Debt to {property?.name}</DialogTitle>
        <DialogContent dividers>
          {debtError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {debtError}
            </Alert>
          )}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, gap: 2 }}>
            <TextField size="small" label="Lender *" value={debtForm.lender} onChange={setD('lender')} />
            <TextField size="small" label="Loan Number" value={debtForm.loanNumber} onChange={setD('loanNumber')} />
            <TextField size="small" select label="Loan Type" value={debtForm.loanType} onChange={setD('loanType')}>
              {LOAN_TYPES.map((t) => (
                <MenuItem key={t.value} value={t.value}>{t.label}</MenuItem>
              ))}
            </TextField>
            <TextField size="small" select label="Rate Type" value={debtForm.rateType} onChange={setD('rateType')}>
              <MenuItem value="fixed">Fixed</MenuItem>
              <MenuItem value="floating">Floating</MenuItem>
            </TextField>
            <TextField size="small" type="number" label="Interest Rate (%) *" value={debtForm.interestRate} onChange={setD('interestRate')} />
            <TextField size="small" type="number" label="Spread (%)" value={debtForm.spread} onChange={setD('spread')} disabled={debtForm.rateType !== 'floating'} />
            <TextField size="small" type="date" label="Origination Date *" InputLabelProps={{ shrink: true }} value={debtForm.originationDate} onChange={setD('originationDate')} />
            <TextField size="small" type="date" label="Maturity Date *" InputLabelProps={{ shrink: true }} value={debtForm.maturityDate} onChange={setD('maturityDate')} />
            <TextField size="small" type="number" label={`Original Principal (${currency})`} value={debtForm.originalPrincipal} onChange={setD('originalPrincipal')} />
            <TextField size="small" type="number" label={`Committed Amount (${currency})`} helperText="Defaults to principal" value={debtForm.committedAmount} onChange={setD('committedAmount')} />
            <TextField
              size="small"
              type="number"
              label={`Current Balance (${currency})`}
              helperText={debtForm.loanType === 'construction' ? 'Defaults to 0 (undrawn)' : 'Defaults to principal'}
              value={debtForm.currentBalance}
              onChange={setD('currentBalance')}
            />
            <TextField size="small" type="number" label="Amortization (months)" helperText="Blank = interest-only" value={debtForm.amortizationMonths} onChange={setD('amortizationMonths')} />
            <TextField size="small" type="number" label="IO Period (months)" value={debtForm.ioPeriodMonths} onChange={setD('ioPeriodMonths')} />
            <TextField size="small" type="number" label={`Annual Debt Service (${currency})`} helperText="Blank = computed" value={debtForm.annualDebtService} onChange={setD('annualDebtService')} />
            <TextField size="small" type="number" label="Min DSCR Covenant (x)" value={debtForm.minDscrCovenant} onChange={setD('minDscrCovenant')} />
            <TextField size="small" type="number" label="Max LTV Covenant (%)" value={debtForm.maxLtvCovenant} onChange={setD('maxLtvCovenant')} />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDebtOpen(false)} disabled={savingDebt}>Cancel</Button>
          <Button variant="contained" onClick={handleCreateDebt} disabled={savingDebt}>
            {savingDebt ? 'Saving…' : 'Add Debt'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Record draw */}
      <Dialog open={Boolean(drawDebt)} onClose={() => !drawing && setDrawDebt(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Record Draw · {drawDebt?.lender}</DialogTitle>
        <DialogContent dividers>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 2, mb: 2 }}>
            <Box>
              <Typography variant="caption" color="text.secondary">Committed</Typography>
              <Typography>{money(drawDebt?.committedAmount)}</Typography>
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">Drawn Balance</Typography>
              <Typography>{money(drawDebt?.currentBalance)}</Typography>
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">Remaining Commitment</Typography>
              <Typography sx={{ fontWeight: 600 }}>{money(remainingBefore)}</Typography>
            </Box>
          </Box>

          {drawError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {drawError}
            </Alert>
          )}
          {drawResult && (
            <Alert severity={drawBreaches.length ? 'warning' : 'success'} sx={{ mb: 2 }}>
              <AlertTitle>Draw recorded</AlertTitle>
              Property LTV {pct(drawResult.property?.ltv)} · DSCR {multiple(drawResult.property?.dscr)} · Debt yield{' '}
              {pct(drawResult.property?.debtYield)}
              {drawBreaches.length > 0 ? (
                <Box component="ul" sx={{ m: 0, mt: 1, pl: 2 }}>
                  {drawBreaches.map((b, i) => (
                    <li key={i}>{describeBreach(b)}</li>
                  ))}
                </Box>
              ) : (
                <Box sx={{ mt: 0.5 }}>All covenants in compliance.</Box>
              )}
            </Alert>
          )}

          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)' }, gap: 2 }}>
            <TextField size="small" type="number" label={`Draw Amount (${currency}) *`} value={draw.drawAmount} onChange={(e) => setDraw({ ...draw, drawAmount: e.target.value })} />
            <TextField size="small" type="date" label="Draw Date" InputLabelProps={{ shrink: true }} value={draw.drawDate} onChange={(e) => setDraw({ ...draw, drawDate: e.target.value })} />
            <TextField size="small" label="Description" value={draw.description} onChange={(e) => setDraw({ ...draw, description: e.target.value })} />
            <TextField size="small" label="Capex Category" placeholder="e.g. hard costs" value={draw.capexCategory} onChange={(e) => setDraw({ ...draw, capexCategory: e.target.value })} />
          </Box>
          <Typography variant="body2" sx={{ mt: 1 }} color={remainingAfter < 0 ? 'error' : 'text.secondary'}>
            Remaining after this draw: {money(remainingAfter)}
          </Typography>

          {schedule.length > 0 && (
            <Box sx={{ mt: 2 }}>
              <Typography variant="subtitle2" gutterBottom>Draw history</Typography>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Date</TableCell>
                    <TableCell>Description</TableCell>
                    <TableCell align="right">Amount</TableCell>
                    <TableCell align="right">Balance After</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {schedule.map((s, i) => (
                    <TableRow key={i}>
                      <TableCell>{formatDateShort(s.date)}</TableCell>
                      <TableCell>{s.description || '—'}</TableCell>
                      <TableCell align="right">{money(s.amount)}</TableCell>
                      <TableCell align="right">{money(s.balanceAfter)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDrawDebt(null)} disabled={drawing}>Close</Button>
          <Button variant="contained" onClick={handleDraw} disabled={drawing || remainingBefore <= 0}>
            {drawing ? 'Recording…' : 'Record Draw'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default PropertyDebtTab;
