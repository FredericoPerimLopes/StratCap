import React, { useCallback, useEffect, useState } from 'react';
import { Alert, AlertTitle, Box, Button, Card, IconButton, Tab, Tabs, Tooltip, Typography } from '@mui/material';
import { Payments as DistributionIcon, Refresh as RefreshIcon } from '@mui/icons-material';
import { RealEstateDistributionResult, fundAPI, realEstateAPI } from '../../services/api';
import { apiErrorMessage, asList, asRecord, formatDateShort, formatMoney } from '../../utils/apiData';
import { fundAssetClass, multiple, pct, pick, prioritizeFunds } from '../../utils/strategy';
import {
  FundSelector,
  KpiCard,
  StrategyChips,
  describeBreach,
  kpiGridSx,
} from '../../components/MultiStrategy/StrategyWidgets';
import PropertiesTab from './PropertiesTab';
import PropertyDebtTab from './PropertyDebtTab';
import PromoteFeesTab from './PromoteFeesTab';
import RecordDistributionDialog, { DISTRIBUTION_CATEGORY_LABELS } from './RecordDistributionDialog';

const isRealEstate = (fund: any) => fundAssetClass(fund) === 'real_estate';

const RealEstatePage: React.FC = () => {
  const [funds, setFunds] = useState<any[]>([]);
  const [fundsLoading, setFundsLoading] = useState(true);
  const [fundId, setFundId] = useState<number | null>(null);
  const [summary, setSummary] = useState<any | null>(null);
  const [properties, setProperties] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [tab, setTab] = useState(0);
  const [distributionOpen, setDistributionOpen] = useState(false);
  const [distribution, setDistribution] = useState<RealEstateDistributionResult | null>(null);

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((res) => {
        const { sorted, defaultId } = prioritizeFunds(asList(res.data), isRealEstate);
        setFunds(sorted);
        setFundId((current) => current ?? defaultId);
      })
      .catch((err) => setError(apiErrorMessage(err, 'Failed to load funds')))
      .finally(() => setFundsLoading(false));
  }, []);

  const loadFundData = useCallback(async () => {
    if (!fundId) return;
    setLoading(true);
    setError(null);
    setSummaryError(null);
    const [propsRes, summaryRes] = await Promise.allSettled([
      realEstateAPI.getProperties(fundId),
      realEstateAPI.getFundSummary(fundId),
    ]);
    if (propsRes.status === 'fulfilled') setProperties(asList(propsRes.value.data));
    else {
      setProperties([]);
      setError(apiErrorMessage(propsRes.reason, 'Failed to load properties'));
    }
    if (summaryRes.status === 'fulfilled') setSummary(asRecord(summaryRes.value.data));
    else {
      setSummary(null);
      setSummaryError(apiErrorMessage(summaryRes.reason, 'Failed to load the portfolio summary'));
    }
    setLoading(false);
  }, [fundId]);

  useEffect(() => {
    loadFundData();
  }, [loadFundData]);

  const fund = funds.find((f) => f.id === fundId) || null;
  const currency = fund?.currency || 'USD';
  const breaches: any[] = Array.isArray(summary?.covenantBreaches) ? summary.covenantBreaches : [];
  const money = (v: unknown) => (v === undefined || v === null ? '—' : formatMoney(v, currency, { compact: true }));

  return (
    <Box sx={{ p: 2 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 2, mb: 2 }}>
        <Box>
          <Typography variant="h4" component="h1" sx={{ fontWeight: 'bold' }}>
            Real Estate Operations
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Properties &amp; SPVs, property-level debt, promote waterfalls and real estate fees.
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
            isPreferred={isRealEstate}
            preferredLabel="Real estate funds"
            loading={fundsLoading}
          />
          <Button
            variant="contained"
            startIcon={<DistributionIcon />}
            onClick={() => setDistributionOpen(true)}
            disabled={!fundId}
          >
            Record RE Distribution
          </Button>
          <Tooltip title="Refresh">
            <span>
              <IconButton onClick={loadFundData} disabled={!fundId || loading} aria-label="Refresh real estate data">
                <RefreshIcon />
              </IconButton>
            </span>
          </Tooltip>
        </Box>
      </Box>

      {!fundsLoading && funds.length === 0 && (
        <Alert severity="info" sx={{ mb: 2 }}>
          No funds yet. Create a fund with the Real Estate asset class to manage properties here.
        </Alert>
      )}
      {fund && !isRealEstate(fund) && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {fund.name} is not tagged as a Real Estate fund. You can still track properties for it.
        </Alert>
      )}
      {error && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {summaryError && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {summaryError}
        </Alert>
      )}

      {distribution && (
        <Alert severity="success" sx={{ mb: 2 }} onClose={() => setDistribution(null)}>
          <AlertTitle>Distribution {distribution.eventNumber ? `${distribution.eventNumber} ` : ''}recorded</AlertTitle>
          {formatMoney(distribution.totalDistributionAmount, currency)}
          {distribution.distributionCategory ? ` · ${DISTRIBUTION_CATEGORY_LABELS[distribution.distributionCategory] ?? distribution.distributionCategory}` : ''}
          {distribution.eventDate ? ` · ${formatDateShort(distribution.eventDate)}` : ''}
          {distribution.status ? ` · status ${distribution.status}` : ''}
        </Alert>
      )}

      {breaches.length > 0 && (
        <Alert severity="error" variant="filled" sx={{ mb: 2 }} role="alert">
          <AlertTitle>
            {breaches.length} covenant breach{breaches.length === 1 ? '' : 'es'} in this portfolio
          </AlertTitle>
          <Box component="ul" sx={{ m: 0, pl: 2 }}>
            {breaches.map((b, i) => (
              <li key={i}>{describeBreach(b)}</li>
            ))}
          </Box>
        </Alert>
      )}

      {fundId && (
        <Box sx={kpiGridSx}>
          <KpiCard
            label="Gross Asset Value"
            value={money(pick(summary, 'totalGrossAssetValue', 'grossAssetValue'))}
            hint={summary ? `${pick(summary, 'propertyCount') ?? properties.length} properties, ownership-weighted` : undefined}
            loading={loading}
          />
          <KpiCard label="Total Debt" value={money(pick(summary, 'totalDebt'))} loading={loading} />
          <KpiCard label="Net Equity Value" value={money(pick(summary, 'netEquityValue'))} loading={loading} />
          <KpiCard
            label="Weighted Cap Rate"
            value={pct(pick(summary, 'weightedCapRate'))}
            hint={summary?.totalAnnualNoi !== undefined ? `NOI ${money(summary.totalAnnualNoi)}` : undefined}
            loading={loading}
          />
          <KpiCard label="Portfolio LTV" value={pct(pick(summary, 'portfolioLtv'))} loading={loading} />
          <KpiCard
            label="Portfolio DSCR"
            value={multiple(pick(summary, 'portfolioDscr'))}
            hint={summary?.weightedOccupancy !== undefined ? `Occupancy ${pct(summary.weightedOccupancy, 1)}` : undefined}
            loading={loading}
          />
        </Box>
      )}

      {fundId && (
        <Card>
          <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
            <Tabs value={tab} onChange={(_, v) => setTab(v)} aria-label="Real estate sections">
              <Tab label="Properties & SPVs" />
              <Tab label="Property Debt & Draws" />
              <Tab label="Promote Waterfall & RE Fees" />
            </Tabs>
          </Box>
          <Box sx={{ p: 2 }}>
            {tab === 0 && (
              <PropertiesTab fundId={fundId} currency={currency} properties={properties} loading={loading} onChanged={loadFundData} />
            )}
            {tab === 1 && <PropertyDebtTab currency={currency} properties={properties} onChanged={loadFundData} />}
            {tab === 2 && <PromoteFeesTab fundId={fundId} currency={currency} properties={properties} />}
          </Box>
        </Card>
      )}

      {fundId && (
        <RecordDistributionDialog
          open={distributionOpen}
          fundId={fundId}
          currency={currency}
          properties={properties}
          onClose={() => setDistributionOpen(false)}
          onRecorded={(result) => {
            setDistribution(result);
            setDistributionOpen(false);
            loadFundData();
          }}
        />
      )}
    </Box>
  );
};

export default RealEstatePage;
