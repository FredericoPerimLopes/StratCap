import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Drawer,
  Grid,
  IconButton,
  InputAdornment,
  MenuItem,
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
import {
  Add as AddIcon,
  Close as CloseIcon,
  History as HistoryIcon,
  Refresh as RefreshIcon,
  Search as SearchIcon,
  TrendingUp as MarkIcon,
} from '@mui/icons-material';
import { fundAPI, investmentAPI, InvestmentType } from '../../services/api';
import { apiErrorMessage, asList, asRecord, formatDateShort, formatMoney, todayISO, toNumber } from '../../utils/apiData';

const INVESTMENT_TYPES: Array<{ value: InvestmentType; label: string }> = [
  { value: 'equity', label: 'Equity' },
  { value: 'debt', label: 'Debt' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'other', label: 'Other' },
];

const VALUATION_METHODS = [
  { value: 'market_comp', label: 'Market comparables' },
  { value: 'dcf', label: 'Discounted cash flow' },
  { value: 'recent_transaction', label: 'Recent transaction' },
  { value: 'cost', label: 'Cost' },
  { value: 'appraisal', label: 'Third-party appraisal' },
  { value: 'nav', label: 'NAV (fund-of-funds)' },
];

const STATUS_COLOR: Record<string, 'success' | 'info' | 'default' | 'error'> = {
  active: 'success',
  partially_exited: 'info',
  fully_exited: 'default',
  written_off: 'error',
};

const EMPTY_DEAL = {
  fundId: '',
  name: '',
  code: '',
  investmentType: 'equity' as InvestmentType,
  sector: '',
  geography: '',
  investmentDate: todayISO(),
  initialCost: '',
};

const EMPTY_MARK = { valuationDate: todayISO(), fairValue: '', realizedProceeds: '', valuationMethod: 'market_comp', notes: '' };

/** Strip thousands separators and currency symbols so "12,500,000" is sent as "12500000". */
const cleanAmount = (raw: string): string => raw.replace(/[,\s$€£]/g, '');
const isAmount = (raw: string, allowZero = false): boolean => {
  const v = cleanAmount(raw);
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return false;
  return allowZero ? Number(v) >= 0 : Number(v) > 0;
};

/** Per-deal figures with fallbacks for the derived fields the API may leave blank. */
export const dealFigures = (inv: any) => {
  const cost = toNumber(inv.initialCost ?? inv.costBasis);
  const fairValue = toNumber(inv.currentValue ?? inv.fairValue ?? inv.unrealizedValue);
  const realized = toNumber(inv.realizedValue ?? inv.realizedProceeds);
  const total = fairValue + realized;
  const moic = toNumber(inv.multiple) || (cost > 0 ? total / cost : 0);
  return { cost, fairValue, realized, total, moic };
};

export const portfolioTotals = (investments: any[]) => {
  const t = investments.reduce(
    (acc, inv) => {
      const f = dealFigures(inv);
      return { cost: acc.cost + f.cost, fairValue: acc.fairValue + f.fairValue, realized: acc.realized + f.realized };
    },
    { cost: 0, fairValue: 0, realized: 0 }
  );
  return { ...t, moic: t.cost > 0 ? (t.fairValue + t.realized) / t.cost : 0 };
};

const InvestmentsPage: React.FC = () => {
  const [funds, setFunds] = useState<any[]>([]);
  const [investments, setInvestments] = useState<any[]>([]);
  const [fundFilter, setFundFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [dealOpen, setDealOpen] = useState(false);
  const [deal, setDeal] = useState(EMPTY_DEAL);
  const [dealError, setDealError] = useState<string | null>(null);
  const [savingDeal, setSavingDeal] = useState(false);

  const [markFor, setMarkFor] = useState<any | null>(null);
  const [mark, setMark] = useState(EMPTY_MARK);
  const [markError, setMarkError] = useState<string | null>(null);
  const [savingMark, setSavingMark] = useState(false);

  const [historyFor, setHistoryFor] = useState<any | null>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((res) => setFunds(asList(res.data)))
      .catch((err) => setError(apiErrorMessage(err, 'Failed to load funds')));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = fundFilter ? await investmentAPI.getByFund(Number(fundFilter)) : await investmentAPI.getAll({ limit: 100 });
      const body: any = res.data;
      setInvestments(asList(body?.data?.investments ?? body?.investments ?? body));
    } catch (err) {
      setInvestments([]);
      setError(apiErrorMessage(err, 'Failed to load investments'));
    } finally {
      setLoading(false);
    }
  }, [fundFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const fundById = useMemo(() => new Map(funds.map((f) => [String(f.id), f])), [funds]);
  const currencyOf = (inv: any) => inv.fund?.currency || fundById.get(String(inv.fundId))?.currency || 'USD';

  const visible = investments.filter((inv) => {
    if (fundFilter && String(inv.fundId) !== fundFilter) return false;
    if (!search) return true;
    const q = search.toLowerCase();
    return [inv.name, inv.code, inv.sector, inv.geography].some((v) => String(v || '').toLowerCase().includes(q));
  });

  const totals = portfolioTotals(visible);
  const currencies = new Set(visible.map(currencyOf));
  const kpiCurrency = fundFilter ? fundById.get(fundFilter)?.currency || 'USD' : currencies.size === 1 ? [...currencies][0] : 'USD';
  const mixedCurrencies = !fundFilter && currencies.size > 1;

  // ---- Create deal ---------------------------------------------------------
  const openDeal = () => {
    setDeal({ ...EMPTY_DEAL, fundId: fundFilter || (funds.length === 1 ? String(funds[0].id) : '') });
    setDealError(null);
    setDealOpen(true);
  };

  const dealValid = deal.fundId && deal.name.trim() && deal.code.trim() && deal.investmentDate && isAmount(deal.initialCost);

  const saveDeal = async () => {
    if (!dealValid) return;
    setSavingDeal(true);
    setDealError(null);
    try {
      const res = await investmentAPI.create({
        fundId: Number(deal.fundId),
        name: deal.name.trim(),
        code: deal.code.trim().toUpperCase(),
        investmentType: deal.investmentType,
        investmentDate: deal.investmentDate,
        initialCost: cleanAmount(deal.initialCost),
        ...(deal.sector.trim() ? { sector: deal.sector.trim() } : {}),
        ...(deal.geography.trim() ? { geography: deal.geography.trim() } : {}),
      });
      const created: any = asRecord(res.data);
      setDealOpen(false);
      setNotice(`Created ${created?.name || deal.name.trim()}.`);
      await load();
    } catch (err) {
      setDealError(apiErrorMessage(err, 'Failed to create investment'));
    } finally {
      setSavingDeal(false);
    }
  };

  // ---- Valuation mark -----------------------------------------------------
  const openMark = (inv: any) => {
    const f = dealFigures(inv);
    setMark({ ...EMPTY_MARK, fairValue: f.fairValue ? String(f.fairValue) : '', realizedProceeds: f.realized ? String(f.realized) : '' });
    setMarkError(null);
    setMarkFor(inv);
  };

  const markValid = mark.valuationDate && isAmount(mark.fairValue, true) && (!mark.realizedProceeds || isAmount(mark.realizedProceeds, true));

  const saveMark = async () => {
    if (!markFor || !markValid) return;
    setSavingMark(true);
    setMarkError(null);
    try {
      await investmentAPI.recordValuation(Number(markFor.id), {
        valuationDate: mark.valuationDate,
        fairValue: cleanAmount(mark.fairValue),
        ...(mark.realizedProceeds ? { realizedProceeds: cleanAmount(mark.realizedProceeds) } : {}),
        valuationMethod: mark.valuationMethod,
        ...(mark.notes.trim() ? { notes: mark.notes.trim() } : {}),
      });
      setNotice(`Recorded a ${formatDateShort(mark.valuationDate)} mark for ${markFor.name}.`);
      const refreshHistory = historyFor && historyFor.id === markFor.id;
      setMarkFor(null);
      await load();
      if (refreshHistory) loadHistory(markFor);
    } catch (err) {
      setMarkError(apiErrorMessage(err, 'Failed to record valuation'));
    } finally {
      setSavingMark(false);
    }
  };

  // ---- Valuation history --------------------------------------------------
  const loadHistory = async (inv: any) => {
    setHistoryFor(inv);
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await investmentAPI.getValuations(Number(inv.id));
      const body: any = res.data;
      const list = asList(body?.data?.valuations ?? body?.valuations ?? body);
      list.sort((a: any, b: any) => String(b.valuationDate).localeCompare(String(a.valuationDate)));
      setHistory(list);
    } catch (err) {
      setHistory([]);
      setHistoryError(apiErrorMessage(err, 'Failed to load valuation history'));
    } finally {
      setHistoryLoading(false);
    }
  };

  const dealCurrency = fundById.get(deal.fundId)?.currency || 'USD';
  const markCurrency = markFor ? currencyOf(markFor) : 'USD';

  const kpis = [
    { title: 'Total Invested Cost', value: formatMoney(totals.cost, kpiCurrency) },
    { title: 'Current Fair Value', value: formatMoney(totals.fairValue, kpiCurrency) },
    { title: 'Realized Proceeds', value: formatMoney(totals.realized, kpiCurrency) },
    { title: 'Portfolio MOIC', value: totals.cost > 0 ? `${totals.moic.toFixed(2)}x` : '—' },
  ];

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h4">Portfolio Investments</Typography>
          <Typography variant="body2" color="text.secondary">
            Deals held by each fund, their cost, latest fair value marks and realizations.
          </Typography>
        </Box>
        <Button variant="contained" startIcon={<AddIcon />} onClick={openDeal} disabled={funds.length === 0}>
          New Investment
        </Button>
      </Box>

      {notice && (
        <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice(null)}>
          {notice}
        </Alert>
      )}
      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Grid container spacing={2} alignItems="center">
            <Grid size={{ xs: 12, md: 4 }}>
              <TextField select fullWidth size="small" label="Fund" value={fundFilter} onChange={(e) => setFundFilter(e.target.value)}>
                <MenuItem value="">All Funds</MenuItem>
                {funds.map((f) => (
                  <MenuItem key={f.id} value={String(f.id)}>
                    {f.name}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField
                fullWidth
                size="small"
                label="Search"
                placeholder="Name, code, sector or geography"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                InputProps={{
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon fontSize="small" />
                    </InputAdornment>
                  ),
                }}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 2 }}>
              <Button fullWidth variant="outlined" startIcon={<RefreshIcon />} onClick={load} disabled={loading}>
                Reload
              </Button>
            </Grid>
          </Grid>
        </CardContent>
      </Card>

      <Grid container spacing={2} sx={{ mb: 1 }}>
        {kpis.map((k) => (
          <Grid key={k.title} size={{ xs: 12, sm: 6, md: 3 }}>
            <Card>
              <CardContent>
                <Typography variant="body2" color="text.secondary">
                  {k.title}
                </Typography>
                <Typography variant="h5" sx={{ mt: 0.5 }}>
                  {loading ? '…' : k.value}
                </Typography>
              </CardContent>
            </Card>
          </Grid>
        ))}
      </Grid>
      {mixedCurrencies && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 2 }}>
          Funds use different currencies; totals add face amounts without FX conversion. Pick a fund for exact figures.
        </Typography>
      )}

      <Card sx={{ mt: 2 }}>
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Investment</TableCell>
                <TableCell>Fund</TableCell>
                <TableCell>Type</TableCell>
                <TableCell>Invested</TableCell>
                <TableCell align="right">Cost</TableCell>
                <TableCell align="right">Fair Value</TableCell>
                <TableCell align="right">Realized</TableCell>
                <TableCell align="right">MOIC</TableCell>
                <TableCell>Status</TableCell>
                <TableCell align="right">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={10} align="center" sx={{ py: 4 }}>
                    <CircularProgress size={28} />
                  </TableCell>
                </TableRow>
              ) : visible.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={10} align="center" sx={{ py: 5 }}>
                    <Typography color="text.secondary">
                      {investments.length === 0 ? 'No investments recorded yet. Create the first deal to start tracking marks.' : 'No investments match this search.'}
                    </Typography>
                  </TableCell>
                </TableRow>
              ) : (
                visible.map((inv) => {
                  const f = dealFigures(inv);
                  const cur = currencyOf(inv);
                  const fund = inv.fund || fundById.get(String(inv.fundId));
                  return (
                    <TableRow key={inv.id} hover>
                      <TableCell>
                        <Typography variant="body2" fontWeight={600}>
                          {inv.name}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {inv.code}
                          {inv.sector ? ` · ${inv.sector}` : ''}
                          {inv.geography ? ` · ${inv.geography}` : ''}
                        </Typography>
                      </TableCell>
                      <TableCell>{fund ? <Link to={`/funds/${fund.id}`}>{fund.name}</Link> : `Fund #${inv.fundId}`}</TableCell>
                      <TableCell sx={{ textTransform: 'capitalize' }}>{inv.investmentType}</TableCell>
                      <TableCell>{formatDateShort(inv.investmentDate)}</TableCell>
                      <TableCell align="right">{formatMoney(f.cost, cur)}</TableCell>
                      <TableCell align="right">{formatMoney(f.fairValue, cur)}</TableCell>
                      <TableCell align="right">{formatMoney(f.realized, cur)}</TableCell>
                      <TableCell align="right" sx={{ color: f.moic >= 1 ? 'success.main' : f.moic > 0 ? 'error.main' : undefined, fontWeight: 600 }}>
                        {f.cost > 0 ? `${f.moic.toFixed(2)}x` : '—'}
                      </TableCell>
                      <TableCell>
                        <Chip size="small" color={STATUS_COLOR[inv.status] || 'default'} label={String(inv.status || 'active').replace(/_/g, ' ')} />
                      </TableCell>
                      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                        <Tooltip title="Record valuation mark">
                          <IconButton size="small" color="primary" onClick={() => openMark(inv)} aria-label={`Record valuation for ${inv.name}`}>
                            <MarkIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title="Valuation history">
                          <IconButton size="small" onClick={() => loadHistory(inv)} aria-label={`Valuation history for ${inv.name}`}>
                            <HistoryIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </TableContainer>
      </Card>

      {/* Create deal */}
      <Dialog open={dealOpen} onClose={() => !savingDeal && setDealOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>New Investment</DialogTitle>
        <DialogContent>
          {dealError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {dealError}
            </Alert>
          )}
          <Grid container spacing={2} sx={{ mt: 0.5 }}>
            <Grid size={12}>
              <TextField select fullWidth required label="Fund" value={deal.fundId} onChange={(e) => setDeal((d) => ({ ...d, fundId: e.target.value }))}>
                {funds.map((f) => (
                  <MenuItem key={f.id} value={String(f.id)}>
                    {f.name}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 8 }}>
              <TextField fullWidth required label="Company / Deal Name" value={deal.name} onChange={(e) => setDeal((d) => ({ ...d, name: e.target.value }))} />
            </Grid>
            <Grid size={{ xs: 12, md: 4 }}>
              <TextField fullWidth required label="Code" placeholder="ACME-01" value={deal.code} onChange={(e) => setDeal((d) => ({ ...d, code: e.target.value }))} />
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField select fullWidth label="Investment Type" value={deal.investmentType} onChange={(e) => setDeal((d) => ({ ...d, investmentType: e.target.value as InvestmentType }))}>
                {INVESTMENT_TYPES.map((t) => (
                  <MenuItem key={t.value} value={t.value}>
                    {t.label}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField
                fullWidth
                required
                type="date"
                label="Investment Date"
                value={deal.investmentDate}
                onChange={(e) => setDeal((d) => ({ ...d, investmentDate: e.target.value }))}
                InputLabelProps={{ shrink: true }}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField fullWidth label="Sector" placeholder="Software" value={deal.sector} onChange={(e) => setDeal((d) => ({ ...d, sector: e.target.value }))} />
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField fullWidth label="Geography" placeholder="North America" value={deal.geography} onChange={(e) => setDeal((d) => ({ ...d, geography: e.target.value }))} />
            </Grid>
            <Grid size={12}>
              <TextField
                fullWidth
                required
                label={`Initial Cost (${dealCurrency})`}
                value={deal.initialCost}
                onChange={(e) => setDeal((d) => ({ ...d, initialCost: e.target.value }))}
                error={!!deal.initialCost && !isAmount(deal.initialCost)}
                helperText={deal.initialCost ? (isAmount(deal.initialCost) ? formatMoney(cleanAmount(deal.initialCost), dealCurrency) : 'Enter a positive amount with up to 2 decimals') : ' '}
              />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDealOpen(false)} disabled={savingDeal}>
            Cancel
          </Button>
          <Button variant="contained" onClick={saveDeal} disabled={!dealValid || savingDeal}>
            {savingDeal ? 'Creating…' : 'Create Investment'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Record valuation */}
      <Dialog open={!!markFor} onClose={() => !savingMark && setMarkFor(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Record Valuation Mark — {markFor?.name}</DialogTitle>
        <DialogContent>
          {markError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {markError}
            </Alert>
          )}
          {markFor && (
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              Cost basis {formatMoney(dealFigures(markFor).cost, markCurrency)}.
            </Typography>
          )}
          <Grid container spacing={2} sx={{ mt: 0.5 }}>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField
                fullWidth
                required
                type="date"
                label="Valuation Date"
                value={mark.valuationDate}
                onChange={(e) => setMark((m) => ({ ...m, valuationDate: e.target.value }))}
                InputLabelProps={{ shrink: true }}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField select fullWidth label="Valuation Method" value={mark.valuationMethod} onChange={(e) => setMark((m) => ({ ...m, valuationMethod: e.target.value }))}>
                {VALUATION_METHODS.map((v) => (
                  <MenuItem key={v.value} value={v.value}>
                    {v.label}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField
                fullWidth
                required
                label={`Fair Value (${markCurrency})`}
                value={mark.fairValue}
                onChange={(e) => setMark((m) => ({ ...m, fairValue: e.target.value }))}
                error={!!mark.fairValue && !isAmount(mark.fairValue, true)}
                helperText={mark.fairValue && isAmount(mark.fairValue, true) ? formatMoney(cleanAmount(mark.fairValue), markCurrency) : 'Unrealized value as of the mark date'}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField
                fullWidth
                label={`Realized Proceeds to Date (${markCurrency})`}
                value={mark.realizedProceeds}
                onChange={(e) => setMark((m) => ({ ...m, realizedProceeds: e.target.value }))}
                error={!!mark.realizedProceeds && !isAmount(mark.realizedProceeds, true)}
                helperText={mark.realizedProceeds && isAmount(mark.realizedProceeds, true) ? formatMoney(cleanAmount(mark.realizedProceeds), markCurrency) : 'Cumulative cash returned by this deal'}
              />
            </Grid>
            <Grid size={12}>
              <TextField fullWidth multiline minRows={2} label="Notes" value={mark.notes} onChange={(e) => setMark((m) => ({ ...m, notes: e.target.value }))} />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setMarkFor(null)} disabled={savingMark}>
            Cancel
          </Button>
          <Button variant="contained" onClick={saveMark} disabled={!markValid || savingMark}>
            {savingMark ? 'Saving…' : 'Record Mark'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Valuation history */}
      <Drawer anchor="right" open={!!historyFor} onClose={() => setHistoryFor(null)} PaperProps={{ sx: { width: { xs: '100%', sm: 560 } } }}>
        <Box sx={{ p: 3 }}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
            <Box>
              <Typography variant="h6">Valuation History</Typography>
              <Typography variant="body2" color="text.secondary">
                {historyFor?.name} {historyFor?.code ? `(${historyFor.code})` : ''}
              </Typography>
            </Box>
            <IconButton onClick={() => setHistoryFor(null)} aria-label="Close valuation history">
              <CloseIcon />
            </IconButton>
          </Box>
          <Button size="small" variant="outlined" startIcon={<MarkIcon />} onClick={() => historyFor && openMark(historyFor)} sx={{ mb: 2 }}>
            Record new mark
          </Button>
          {historyError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {historyError}
            </Alert>
          )}
          {historyLoading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
              <CircularProgress size={28} />
            </Box>
          ) : history.length === 0 ? (
            <Typography color="text.secondary">No valuation marks recorded yet.</Typography>
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Date</TableCell>
                  <TableCell>Method</TableCell>
                  <TableCell align="right">Fair Value</TableCell>
                  <TableCell align="right">Realized</TableCell>
                  <TableCell align="right">Gain / Loss</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {history.map((v) => {
                  const cur = historyFor ? currencyOf(historyFor) : 'USD';
                  const gain = v.unrealizedGainLoss !== undefined ? toNumber(v.unrealizedGainLoss) : toNumber(v.fairValue) - toNumber(v.costBasis);
                  return (
                    <TableRow key={v.id ?? v.valuationDate}>
                      <TableCell>
                        {formatDateShort(v.valuationDate)}
                        {v.notes && (
                          <Typography variant="caption" color="text.secondary" display="block">
                            {v.notes}
                          </Typography>
                        )}
                      </TableCell>
                      <TableCell>{VALUATION_METHODS.find((m) => m.value === v.valuationMethod)?.label || v.valuationMethod || '—'}</TableCell>
                      <TableCell align="right">{formatMoney(v.fairValue, cur)}</TableCell>
                      <TableCell align="right">{formatMoney(v.realizedProceeds, cur)}</TableCell>
                      <TableCell align="right" sx={{ color: gain >= 0 ? 'success.main' : 'error.main' }}>
                        {formatMoney(gain, cur)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Box>
      </Drawer>
    </Box>
  );
};

export default InvestmentsPage;
