import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Card, IconButton, MenuItem, Tab, Tabs, TextField, Tooltip, Typography } from '@mui/material';
import { Refresh as RefreshIcon } from '@mui/icons-material';
import { fundAPI, hedgeFundAPI, investorAPI } from '../../services/api';
import { apiErrorMessage, asList, asRecord, formatMoney, toNumber } from '../../utils/apiData';
import { fundAssetClass, fundLiquidity, pct, prioritizeFunds } from '../../utils/strategy';
import { FundSelector, KpiCard, StrategyChips } from '../../components/MultiStrategy/StrategyWidgets';
import ShareClassesTab from './ShareClassesTab';
import OrdersTab from './OrdersTab';
import HighWaterMarksTab from './HighWaterMarksTab';

const isHedgeLike = (fund: any) =>
  fundAssetClass(fund) === 'hedge_fund' || ['evergreen', 'open_end'].includes(fundLiquidity(fund));
const isPrimaryHedge = (fund: any) => isHedgeLike(fund) && fund?.type !== 'feeder';

/**
 * Exposure can arrive as an amount or as a ratio of NAV; a value below 20 cannot be a real
 * exposure amount, so read it as a ratio.
 */
const exposure = (value: unknown, currency: string) => {
  if (value === undefined || value === null || value === '') return '—';
  const n = toNumber(value);
  return Math.abs(n) < 20 ? pct(n, 1) : formatMoney(n, currency, { compact: true });
};

const HedgeFundPage: React.FC = () => {
  const [funds, setFunds] = useState<any[]>([]);
  const [fundsLoading, setFundsLoading] = useState(true);
  const [fundId, setFundId] = useState<number | null>(null);
  const [shareClasses, setShareClasses] = useState<any[]>([]);
  const [shareClassFilter, setShareClassFilter] = useState<number | ''>('');
  const [valuations, setValuations] = useState<any[]>([]);
  const [analytics, setAnalytics] = useState<any | null>(null);
  const [investors, setInvestors] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState(0);

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((res) => {
        const list = asList(res.data);
        const { sorted } = prioritizeFunds(list, isHedgeLike);
        const primaryDefault = sorted.find(isPrimaryHedge) ?? sorted.find(isHedgeLike) ?? sorted[0];
        setFunds(sorted);
        setFundId((current) => current ?? (primaryDefault ? primaryDefault.id : null));
      })
      .catch((err) => setError(apiErrorMessage(err, 'Failed to load funds')))
      .finally(() => setFundsLoading(false));
    investorAPI
      .getAll({ limit: 100 })
      .then((res) => setInvestors(asList(res.data)))
      .catch(() => setInvestors([]));
  }, []);

  useEffect(() => {
    setShareClassFilter('');
  }, [fundId]);

  const loadFundData = useCallback(async () => {
    if (!fundId) return;
    setLoading(true);
    setError(null);
    const classId = shareClassFilter === '' ? undefined : shareClassFilter;
    const [classesRes, navRes, analyticsRes] = await Promise.allSettled([
      hedgeFundAPI.getShareClasses(fundId),
      hedgeFundAPI.getNavValuations(fundId, classId),
      hedgeFundAPI.getAnalytics(fundId, classId),
    ]);
    const problems: string[] = [];
    if (classesRes.status === 'fulfilled') setShareClasses(asList(classesRes.value.data));
    else {
      setShareClasses([]);
      problems.push(apiErrorMessage(classesRes.reason, 'Failed to load share classes'));
    }
    if (navRes.status === 'fulfilled') setValuations(asList(navRes.value.data));
    else {
      setValuations([]);
      problems.push(apiErrorMessage(navRes.reason, 'Failed to load NAV valuations'));
    }
    if (analyticsRes.status === 'fulfilled') setAnalytics(asRecord(analyticsRes.value.data));
    else {
      setAnalytics(null);
      problems.push(apiErrorMessage(analyticsRes.reason, 'Failed to load analytics'));
    }
    setError(problems.length ? problems.join(' · ') : null);
    setLoading(false);
  }, [fundId, shareClassFilter]);

  useEffect(() => {
    loadFundData();
  }, [loadFundData]);

  const fund = funds.find((f) => f.id === fundId) || null;
  const currency = fund?.currency || 'USD';
  const a = analytics || {};
  const valuationCount = toNumber(a.valuationCount);
  const drawdown = a.maxDrawdown === undefined || a.maxDrawdown === null ? '—' : `-${pct(Math.abs(toNumber(a.maxDrawdown)))}`;

  return (
    <Box sx={{ p: 2 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 2, mb: 2 }}>
        <Box>
          <Typography variant="h4" component="h1" sx={{ fontWeight: 'bold' }}>
            Hedge Fund Operations
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Share classes &amp; NAV, subscriptions/redemptions, high-water marks and performance fees.
          </Typography>
          {fund && (
            <Box sx={{ mt: 1 }}>
              <StrategyChips fund={fund} />
            </Box>
          )}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <FundSelector
            funds={funds}
            value={fundId}
            onChange={setFundId}
            isPreferred={isHedgeLike}
            preferredLabel="Hedge / evergreen funds"
            loading={fundsLoading}
          />
          <TextField
            select
            size="small"
            label="Share Class"
            value={shareClassFilter}
            onChange={(e) => setShareClassFilter(e.target.value === '' ? '' : Number(e.target.value))}
            sx={{ minWidth: 180 }}
            disabled={!fundId}
          >
            <MenuItem value="">All share classes</MenuItem>
            {shareClasses.map((c) => (
              <MenuItem key={c.id} value={c.id}>
                {c.name} ({c.code})
              </MenuItem>
            ))}
          </TextField>
          <Tooltip title="Refresh">
            <span>
              <IconButton onClick={loadFundData} disabled={!fundId || loading} aria-label="Refresh hedge fund data">
                <RefreshIcon />
              </IconButton>
            </span>
          </Tooltip>
        </Box>
      </Box>

      {!fundsLoading && funds.length === 0 && (
        <Alert severity="info" sx={{ mb: 2 }}>
          No funds yet. Create a fund with the Hedge Fund asset class and an open-end or evergreen structure.
        </Alert>
      )}
      {fund && !isHedgeLike(fund) && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {fund.name} is a closed-end {fundAssetClass(fund).replace(/_/g, ' ')} fund; hedge fund dealing usually applies to open-end or evergreen vehicles.
        </Alert>
      )}
      {error && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {fundId && (
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', md: 'repeat(4, 1fr)' },
            gap: 2,
            mb: 3,
          }}
        >
          <KpiCard label="Total NAV" value={a.totalNav !== undefined ? formatMoney(a.totalNav, currency, { compact: true }) : '—'} loading={loading} />
          <KpiCard
            label="NAV / Share"
            value={a.latestNavPerShare !== undefined ? toNumber(a.latestNavPerShare).toFixed(4) : '—'}
            hint={analytics ? `${valuationCount} valuation${valuationCount === 1 ? '' : 's'} struck` : undefined}
            loading={loading}
          />
          <KpiCard
            label="Cumulative TWR"
            value={pct(a.cumulativeTwr)}
            hint={a.annualizedReturn !== undefined ? `Annualized ${pct(a.annualizedReturn)}` : undefined}
            loading={loading}
            tone={toNumber(a.cumulativeTwr) < 0 ? 'error.main' : undefined}
          />
          <KpiCard
            label="Sharpe Ratio"
            value={a.sharpeRatio !== undefined && a.sharpeRatio !== null ? toNumber(a.sharpeRatio).toFixed(2) : '—'}
            hint={a.annualizedVolatility !== undefined ? `Volatility ${pct(a.annualizedVolatility)}` : undefined}
            loading={loading}
          />
          <KpiCard
            label="Sortino Ratio"
            value={a.sortinoRatio !== undefined && a.sortinoRatio !== null ? toNumber(a.sortinoRatio).toFixed(2) : '—'}
            hint={a.winRate !== undefined ? `Win rate ${pct(a.winRate, 0)}` : undefined}
            loading={loading}
          />
          <KpiCard label="Max Drawdown" value={drawdown} loading={loading} tone={toNumber(a.maxDrawdown) ? 'error.main' : undefined} />
          <KpiCard
            label="Gross / Net Exposure"
            value={`${exposure(a.grossExposure, currency)} / ${exposure(a.netExposure, currency)}`}
            loading={loading}
          />
          <KpiCard label="Margin Utilization" value={pct(a.marginUtilization, 1)} loading={loading} />
          {analytics && valuationCount < 2 && (
            <Typography variant="caption" color="text.secondary" sx={{ gridColumn: '1 / -1' }}>
              Return and risk metrics need at least two struck NAVs; until then they read zero.
            </Typography>
          )}
        </Box>
      )}

      {fundId && (
        <Card>
          <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
            <Tabs value={tab} onChange={(_, v) => setTab(v)} aria-label="Hedge fund sections">
              <Tab label="Share Classes & NAV" />
              <Tab label="Subscriptions, Redemptions & Side Pockets" />
              <Tab label="High-Water Marks & Crystallization" />
            </Tabs>
          </Box>
          <Box sx={{ p: 2 }}>
            {tab === 0 && (
              <ShareClassesTab
                fundId={fundId}
                currency={currency}
                shareClasses={shareClasses}
                valuations={valuations}
                loading={loading}
                onChanged={loadFundData}
              />
            )}
            {tab === 1 && (
              <OrdersTab fundId={fundId} currency={currency} shareClasses={shareClasses} investors={investors} onChanged={loadFundData} />
            )}
            {tab === 2 && (
              <HighWaterMarksTab
                fundId={fundId}
                currency={currency}
                shareClasses={shareClasses}
                investors={investors}
                onChanged={loadFundData}
              />
            )}
          </Box>
        </Card>
      )}
    </Box>
  );
};

export default HedgeFundPage;
