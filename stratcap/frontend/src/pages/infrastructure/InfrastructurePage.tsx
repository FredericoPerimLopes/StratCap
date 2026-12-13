import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  MenuItem,
  Stack,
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
  Payments as CashFlowIcon,
  Refresh as RefreshIcon,
  Timeline as ProjectIcon,
} from '@mui/icons-material';
import { fundAPI, infrastructureAPI } from '../../services/api';
import { apiErrorMessage, asList, asRecord, formatMoney } from '../../utils/apiData';
import { fundAssetClass, multiple, pct, prioritizeFunds } from '../../utils/strategy';
import {
  FundSelector,
  KpiCard,
  StrategyChips,
  kpiGridSx,
} from '../../components/MultiStrategy/StrategyWidgets';

const isInfraFund = (fund: any) => fundAssetClass(fund) === 'infrastructure';
const todayIso = () => new Date().toISOString().split('T')[0];

const InfrastructurePage: React.FC = () => {
  const [funds, setFunds] = useState<any[]>([]);
  const [fundsLoading, setFundsLoading] = useState(true);
  const [fundId, setFundId] = useState<number | null>(null);
  const [summary, setSummary] = useState<any | null>(null);
  const [assets, setAssets] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newAsset, setNewAsset] = useState({
    assetCode: '',
    name: '',
    sector: 'renewable_energy',
    country: 'US',
    acquisitionDate: todayIso(),
    ownershipPercentage: '1.0',
    acquisitionCost: '25000000',
    currentValuation: '27500000',
    annualRevenue: '5200000',
    annualOpex: '1100000',
    annualCapex: '400000',
    annualDebtService: '1200000',
  });

  const [cashFlowAsset, setCashFlowAsset] = useState<any | null>(null);
  const [cfForm, setCfForm] = useState({ amount: '500000', distributionDate: todayIso(), periodLabel: 'Q4 2025' });

  const [projection, setProjection] = useState<any | null>(null);

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((res) => {
        const { sorted, defaultId } = prioritizeFunds(asList(res.data), isInfraFund);
        setFunds(sorted);
        setFundId((curr) => curr ?? defaultId);
      })
      .catch((err) => setError(apiErrorMessage(err, 'Failed to load funds')))
      .finally(() => setFundsLoading(false));
  }, []);

  const loadFundData = useCallback(async () => {
    if (!fundId) return;
    setLoading(true);
    setError(null);
    const [assetsRes, summaryRes] = await Promise.allSettled([
      infrastructureAPI.getAssets({ fundId }),
      infrastructureAPI.getFundSummary(fundId),
    ]);
    if (assetsRes.status === 'fulfilled') setAssets(asList(assetsRes.value.data));
    else setError(apiErrorMessage(assetsRes.reason, 'Failed to load infrastructure assets'));
    if (summaryRes.status === 'fulfilled') setSummary(asRecord(summaryRes.value.data));
    else setSummary(null);
    setLoading(false);
  }, [fundId]);

  useEffect(() => {
    loadFundData();
  }, [loadFundData]);

  const fund = funds.find((f) => f.id === fundId) || null;
  const currency = fund?.currency || 'USD';
  const money = (v: unknown) => (v === undefined || v === null ? '—' : formatMoney(v, currency, { compact: true }));

  const handleCreateAsset = async () => {
    if (!fundId) return;
    setError(null);
    setActionMsg(null);
    try {
      await infrastructureAPI.createAsset({ ...newAsset, fundId, currency });
      setCreateOpen(false);
      setActionMsg(`Added infrastructure asset ${newAsset.assetCode}.`);
      setNewAsset((prev) => ({ ...prev, assetCode: '', name: '' }));
      await loadFundData();
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to create asset'));
    }
  };

  const handleRecordCashFlow = async () => {
    if (!cashFlowAsset) return;
    setError(null);
    setActionMsg(null);
    try {
      const res = await infrastructureAPI.recordCashFlow(cashFlowAsset.id, cfForm);
      const data = asRecord<any>(res.data);
      setCashFlowAsset(null);
      setActionMsg(
        `Posted infrastructure distribution of ${formatMoney(data?.cashFlow?.amount || 0, currency)} (GL entry #${data?.journalEntryId ?? 'posted'}).`
      );
      await loadFundData();
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to record cash flow distribution'));
    }
  };

  const handleRunProjection = async (asset: any) => {
    setError(null);
    try {
      const res = await infrastructureAPI.projectAsset(asset.id, {
        horizonYears: 10,
        inflationRate: 0.025,
        discountRate: 0.08,
        terminalGrowthRate: 0.02,
      });
      setProjection(asRecord(res.data));
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to run DCF projection'));
    }
  };

  return (
    <Box sx={{ p: 2 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 2, mb: 2 }}>
        <Box>
          <Typography variant="h4" component="h1" sx={{ fontWeight: 'bold' }}>
            Infrastructure Assets
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Real assets, EBITDA &amp; cash yield metrics, inflation-indexed DCF projections and GL cash distributions.
          </Typography>
          {fund && (
            <Box sx={{ mt: 1 }}>
              <StrategyChips fund={fund} />
            </Box>
          )}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <FundSelector
            funds={funds}
            value={fundId}
            onChange={setFundId}
            isPreferred={isInfraFund}
            preferredLabel="Infrastructure funds"
            loading={fundsLoading}
          />
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)} disabled={!fundId}>
            Add Asset
          </Button>
          <Tooltip title="Refresh">
            <IconButton onClick={loadFundData} disabled={loading || !fundId}>
              <RefreshIcon />
            </IconButton>
          </Tooltip>
        </Box>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {actionMsg && <Alert severity="success" sx={{ mb: 2 }}>{actionMsg}</Alert>}

      <Box sx={kpiGridSx}>
        <KpiCard label="Assets" value={summary?.assetCount ?? assets.length} loading={loading} />
        <KpiCard label="Attributable Valuation" value={money(summary?.totalAttributableValuation)} loading={loading} />
        <KpiCard label="Attributable EBITDA" value={money(summary?.totalAttributableEbitda)} loading={loading} />
        <KpiCard label="Attributable FCF" value={money(summary?.totalAttributableFreeCashFlow)} loading={loading} />
        <KpiCard label="Cash Yield / Cost" value={pct(summary?.cashYieldOnCost)} loading={loading} />
        <KpiCard label="Weighted MOIC" value={multiple(summary?.weightedMoic)} loading={loading} />
      </Box>

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="h6" gutterBottom>
            Asset Register
          </Typography>
          {assets.length === 0 ? (
            <Typography color="text.secondary">No infrastructure assets recorded for this fund yet.</Typography>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Code</TableCell>
                    <TableCell>Asset Name</TableCell>
                    <TableCell>Sector</TableCell>
                    <TableCell align="right">Ownership</TableCell>
                    <TableCell align="right">Valuation</TableCell>
                    <TableCell align="right">EBITDA</TableCell>
                    <TableCell align="right">FCF</TableCell>
                    <TableCell align="right">DSCR</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell align="right">Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {assets.map((asset) => (
                    <TableRow key={asset.id} hover>
                      <TableCell sx={{ fontWeight: 600 }}>{asset.assetCode}</TableCell>
                      <TableCell>{asset.name}</TableCell>
                      <TableCell>{String(asset.sector || '').replace(/_/g, ' ')}</TableCell>
                      <TableCell align="right">{pct(asset.ownershipPercentage)}</TableCell>
                      <TableCell align="right">{formatMoney(asset.currentValuation, asset.currency || currency)}</TableCell>
                      <TableCell align="right">{formatMoney(asset.metrics?.ebitda, asset.currency || currency)}</TableCell>
                      <TableCell align="right">{formatMoney(asset.metrics?.freeCashFlow, asset.currency || currency)}</TableCell>
                      <TableCell align="right">{asset.metrics?.dscr ? `${asset.metrics.dscr}x` : '—'}</TableCell>
                      <TableCell>
                        <Chip size="small" label={asset.status} variant="outlined" />
                      </TableCell>
                      <TableCell align="right">
                        <Stack direction="row" spacing={0.5} justifyContent="flex-end">
                          <Tooltip title="10Y Inflation-Adjusted DCF">
                            <IconButton size="small" onClick={() => handleRunProjection(asset)}>
                              <ProjectIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                          <Tooltip title="Record Cash Distribution to GL">
                            <IconButton
                              size="small"
                              onClick={() => {
                                setCashFlowAsset(asset);
                                setCfForm({ amount: '500000', distributionDate: todayIso(), periodLabel: 'Q4 2025' });
                              }}
                            >
                              <CashFlowIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        </Stack>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </CardContent>
      </Card>

      {projection && (
        <Card>
          <CardContent>
            <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 2 }}>
              <Box>
                <Typography variant="h6">
                  10-Year Inflation-Adjusted DCF Projection — {projection.name}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  Enterprise NPV: {formatMoney(projection.enterpriseNpv, projection.currency || currency)} ·
                  Attributable NPV: {formatMoney(projection.attributableNpv, projection.currency || currency)}
                </Typography>
              </Box>
              <Button size="small" onClick={() => setProjection(null)}>
                Dismiss
              </Button>
            </Stack>
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Year</TableCell>
                    <TableCell align="right">Revenue</TableCell>
                    <TableCell align="right">EBITDA</TableCell>
                    <TableCell align="right">Free Cash Flow</TableCell>
                    <TableCell align="right">PV of FCF</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {(projection.schedule || []).map((row: any) => (
                    <TableRow key={row.year}>
                      <TableCell>Year {row.year}</TableCell>
                      <TableCell align="right">{formatMoney(row.revenue, projection.currency || currency)}</TableCell>
                      <TableCell align="right">{formatMoney(row.ebitda, projection.currency || currency)}</TableCell>
                      <TableCell align="right">{formatMoney(row.freeCashFlow, projection.currency || currency)}</TableCell>
                      <TableCell align="right">{formatMoney(row.presentValue, projection.currency || currency)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </CardContent>
        </Card>
      )}

      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>New Infrastructure Asset</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 2 }}>
          <TextField
            label="Asset Code"
            size="small"
            value={newAsset.assetCode}
            onChange={(e) => setNewAsset({ ...newAsset, assetCode: e.target.value })}
            sx={{ mt: 1 }}
          />
          <TextField
            label="Asset Name"
            size="small"
            value={newAsset.name}
            onChange={(e) => setNewAsset({ ...newAsset, name: e.target.value })}
          />
          <TextField
            select
            label="Sector"
            size="small"
            value={newAsset.sector}
            onChange={(e) => setNewAsset({ ...newAsset, sector: e.target.value })}
          >
            <MenuItem value="renewable_energy">Renewable Energy</MenuItem>
            <MenuItem value="transport">Transport</MenuItem>
            <MenuItem value="digital">Digital Infrastructure</MenuItem>
            <MenuItem value="utilities">Utilities</MenuItem>
            <MenuItem value="social">Social Infrastructure</MenuItem>
            <MenuItem value="midstream">Midstream</MenuItem>
          </TextField>
          <Stack direction="row" spacing={2}>
            <TextField
              label="Acquisition Cost"
              type="number"
              size="small"
              fullWidth
              value={newAsset.acquisitionCost}
              onChange={(e) => setNewAsset({ ...newAsset, acquisitionCost: e.target.value })}
            />
            <TextField
              label="Current Valuation"
              type="number"
              size="small"
              fullWidth
              value={newAsset.currentValuation}
              onChange={(e) => setNewAsset({ ...newAsset, currentValuation: e.target.value })}
            />
          </Stack>
          <Stack direction="row" spacing={2}>
            <TextField
              label="Annual Revenue"
              type="number"
              size="small"
              fullWidth
              value={newAsset.annualRevenue}
              onChange={(e) => setNewAsset({ ...newAsset, annualRevenue: e.target.value })}
            />
            <TextField
              label="Annual Opex"
              type="number"
              size="small"
              fullWidth
              value={newAsset.annualOpex}
              onChange={(e) => setNewAsset({ ...newAsset, annualOpex: e.target.value })}
            />
          </Stack>
          <Stack direction="row" spacing={2}>
            <TextField
              label="Ownership Share (0-1)"
              type="number"
              size="small"
              fullWidth
              value={newAsset.ownershipPercentage}
              onChange={(e) => setNewAsset({ ...newAsset, ownershipPercentage: e.target.value })}
            />
            <TextField
              label="Acquisition Date"
              type="date"
              size="small"
              fullWidth
              InputLabelProps={{ shrink: true }}
              value={newAsset.acquisitionDate}
              onChange={(e) => setNewAsset({ ...newAsset, acquisitionDate: e.target.value })}
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCreateOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleCreateAsset} disabled={!newAsset.assetCode || !newAsset.name}>
            Create Asset
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(cashFlowAsset)} onClose={() => setCashFlowAsset(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Record Cash Flow Distribution</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 2 }}>
          <Typography variant="body2" color="text.secondary">
            {cashFlowAsset?.assetCode} — {cashFlowAsset?.name}
          </Typography>
          <TextField
            label="Amount"
            type="number"
            size="small"
            value={cfForm.amount}
            onChange={(e) => setCfForm({ ...cfForm, amount: e.target.value })}
          />
          <TextField
            label="Distribution Date"
            type="date"
            size="small"
            InputLabelProps={{ shrink: true }}
            value={cfForm.distributionDate}
            onChange={(e) => setCfForm({ ...cfForm, distributionDate: e.target.value })}
          />
          <TextField
            label="Period Label"
            size="small"
            value={cfForm.periodLabel}
            onChange={(e) => setCfForm({ ...cfForm, periodLabel: e.target.value })}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCashFlowAsset(null)}>Cancel</Button>
          <Button variant="contained" onClick={handleRecordCashFlow}>
            Post to GL
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default InfrastructurePage;
