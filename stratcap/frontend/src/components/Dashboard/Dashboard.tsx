import React, { useCallback, useEffect, useState } from 'react';
import {
  Box,
  Paper,
  Typography,
  Divider,
  CircularProgress,
  Alert,
  IconButton,
  Tooltip,
  Chip,
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  LinearProgress,
} from '@mui/material';
import {
  Refresh as RefreshIcon,
  Notifications as NotificationsIcon
} from '@mui/icons-material';
import { format } from 'date-fns';
import { fundAPI, investorAPI, capitalActivityAPI, commitmentAPI, reportAPI } from '../../services/api';
import { DashboardTemplate, MetricCard } from '../common/PageTemplate/DashboardTemplate';
import { apiErrorMessage, asList, asRecord, formatDateShort, toNumber } from '../../utils/apiData';
import { ASSET_CLASSES, ASSET_CLASS_COLORS, AssetClass, assetClassLabel, fundAssetClass } from '../../utils/strategy';

interface DashboardMetrics {
  totalTargetSize: number;
  totalFunds: number;
  activeFunds: number;
  totalInvestors: number;
  activeInvestors: number;
  totalCommitments: number;
  commitmentCount: number;
  capitalCalled: number;
  unfundedCommitments: number;
  ytdDistributions: number;
  ytdCapitalCalls: number;
  pendingActivities: number;
}

interface RecentTransaction {
  id: number;
  date: string;
  type: string;
  amount: string;
  fund?: string;
  investor?: string;
}

interface StrategySlice {
  assetClass: AssetClass;
  fundCount: number;
  targetSize: number;
  share: number; // of total target size, 0..1
}

/** Group funds by asset class; only classes that have funds appear. */
const buildStrategyBreakdown = (funds: any[]): StrategySlice[] => {
  const total = funds.reduce((sum, f) => sum + toNumber(f.targetSize), 0);
  return ASSET_CLASSES.map((assetClass) => {
    const inClass = funds.filter((f) => fundAssetClass(f) === assetClass);
    const targetSize = inClass.reduce((sum, f) => sum + toNumber(f.targetSize), 0);
    return { assetClass, fundCount: inClass.length, targetSize, share: total > 0 ? targetSize / total : 0 };
  })
    .filter((slice) => slice.fundCount > 0)
    .sort((a, b) => b.targetSize - a.targetSize || b.fundCount - a.fundCount);
};

const ACTIVE_FUND_STATUSES = new Set(['fundraising', 'investing', 'harvesting']);

const formatCompact = (value: number): string => {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
};

const Dashboard: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [recent, setRecent] = useState<RecentTransaction[]>([]);
  const [strategies, setStrategies] = useState<StrategySlice[]>([]);
  const [lastRefresh, setLastRefresh] = useState(new Date());

  const fetchDashboardData = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const [fundsRes, investorsRes, commitmentsRes, activitiesRes, reportRes] = await Promise.all([
        fundAPI.getAll({ limit: 100 }),
        investorAPI.getAll({ limit: 100 }),
        commitmentAPI.getAll({ limit: 100 }),
        capitalActivityAPI.getAll({ page: 1, limit: 100 }),
        // The report endpoint is optional for the tiles; never fail the whole page on it.
        reportAPI.getDashboard().catch(() => null),
      ]);

      const funds = asList(fundsRes.data);
      const investors = asList(investorsRes.data);
      const commitments = asList(commitmentsRes.data);
      const activities = asList(activitiesRes.data);
      const report = reportRes ? asRecord<any>(reportRes.data) : null;

      const totalTargetSize = funds.reduce((sum, f) => sum + toNumber(f.targetSize), 0);
      const activeFunds = funds.filter((f) => ACTIVE_FUND_STATUSES.has(f.status)).length;

      // An investor is active once onboarded and not rejected by KYC/AML.
      const activeInvestors = investors.filter(
        (i) => i.kycStatus !== 'rejected' && i.amlStatus !== 'rejected'
      ).length;

      const liveCommitments = commitments.filter((c) => c.status !== 'terminated');
      const totalCommitments = liveCommitments.reduce((sum, c) => sum + toNumber(c.commitmentAmount), 0);
      const capitalCalled = liveCommitments.reduce((sum, c) => sum + toNumber(c.capitalCalled), 0);
      const unfundedCommitments = liveCommitments.reduce(
        (sum, c) =>
          sum +
          (c.unfundedCommitment !== undefined && c.unfundedCommitment !== null
            ? toNumber(c.unfundedCommitment)
            : toNumber(c.commitmentAmount) - toNumber(c.capitalCalled)),
        0
      );

      const currentYear = new Date().getFullYear();
      const ytdActivities = activities.filter(
        (a) => a.status !== 'cancelled' && new Date(a.eventDate).getFullYear() === currentYear
      );
      const ytdCapitalCalls = ytdActivities
        .filter((a) => a.eventType === 'capital_call')
        .reduce((sum, a) => sum + toNumber(a.totalAmount), 0);
      const ytdDistributions = ytdActivities
        .filter((a) => a.eventType === 'distribution')
        .reduce((sum, a) => sum + toNumber(a.totalAmount), 0);

      const pendingActivities = activities.filter((a) => a.status === 'pending' || a.status === 'draft').length;

      setMetrics({
        totalTargetSize,
        totalFunds: funds.length,
        activeFunds,
        totalInvestors: investors.length,
        activeInvestors,
        totalCommitments,
        commitmentCount: liveCommitments.length,
        capitalCalled,
        unfundedCommitments,
        ytdDistributions,
        ytdCapitalCalls,
        pendingActivities,
      });
      setStrategies(buildStrategyBreakdown(funds));
      setRecent(Array.isArray(report?.recentActivity?.transactions) ? report.recentActivity.transactions : []);
      setLastRefresh(new Date());
    } catch (err: any) {
      setError(apiErrorMessage(err, 'Failed to load dashboard data'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboardData();
    const interval = setInterval(fetchDashboardData, 300000);
    return () => clearInterval(interval);
  }, [fetchDashboardData]);

  const dashboardMetrics: MetricCard[] = [
    {
      title: 'Total Target Size',
      value: formatCompact(metrics?.totalTargetSize || 0),
      subtitle: `Across ${metrics?.totalFunds || 0} fund${metrics?.totalFunds === 1 ? '' : 's'}`,
      loading,
    },
    {
      title: 'Active Funds',
      value: `${metrics?.activeFunds || 0}${metrics ? ` of ${metrics.totalFunds}` : ''}`,
      subtitle: 'Fundraising, investing or harvesting',
      loading,
    },
    {
      title: 'Total Commitments',
      value: formatCompact(metrics?.totalCommitments || 0),
      subtitle: `${metrics?.commitmentCount || 0} commitment${metrics?.commitmentCount === 1 ? '' : 's'}`,
      loading,
    },
    {
      title: 'Active Investors',
      value: `${metrics?.activeInvestors || 0}${metrics ? ` of ${metrics.totalInvestors}` : ''}`,
      subtitle: 'Not rejected by KYC/AML',
      loading,
    },
  ];

  if (error && !loading) {
    return (
      <DashboardTemplate
        title="Executive Dashboard"
        subtitle="Error loading dashboard data"
        actions={
          <Button variant="contained" startIcon={<RefreshIcon />} onClick={fetchDashboardData}>
            Retry
          </Button>
        }
      >
        <Alert severity="error">{error}</Alert>
      </DashboardTemplate>
    );
  }

  const netCashFlow = (metrics?.ytdDistributions || 0) - (metrics?.ytdCapitalCalls || 0);

  return (
    <DashboardTemplate
      title="Executive Dashboard"
      subtitle={`Last updated: ${format(lastRefresh, 'MMM dd, yyyy HH:mm')}`}
      metrics={dashboardMetrics}
      loading={loading}
      actions={
        <>
          <Tooltip title="Refresh data">
            <IconButton onClick={fetchDashboardData} disabled={loading}>
              <RefreshIcon />
            </IconButton>
          </Tooltip>
          <Chip
            icon={<NotificationsIcon />}
            label={`${metrics?.pendingActivities || 0} Pending Actions`}
            color={metrics?.pendingActivities ? 'warning' : 'default'}
            variant="outlined"
          />
        </>
      }
    >
      {loading ? (
        <Box display="flex" justifyContent="center" alignItems="center" height="200px">
          <CircularProgress />
        </Box>
      ) : (
        <>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 3, mb: 3 }}>
            <Paper sx={{ p: 3, flex: '1 1 calc(50% - 12px)', minWidth: 300 }}>
              <Typography variant="h6" gutterBottom>
                YTD Capital Activity
              </Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
                <Box sx={{ flex: '1 1 calc(50% - 4px)' }}>
                  <Typography variant="body2" color="text.secondary">Capital Calls</Typography>
                  <Typography variant="h6" color="primary">{formatCompact(metrics?.ytdCapitalCalls || 0)}</Typography>
                </Box>
                <Box sx={{ flex: '1 1 calc(50% - 4px)' }}>
                  <Typography variant="body2" color="text.secondary">Distributions</Typography>
                  <Typography variant="h6" color="success.main">{formatCompact(metrics?.ytdDistributions || 0)}</Typography>
                </Box>
                <Box sx={{ flex: '1 1 100%' }}>
                  <Divider sx={{ my: 2 }} />
                  <Typography variant="body2" color="text.secondary">Net Cash Flow</Typography>
                  <Typography variant="h6" color={netCashFlow >= 0 ? 'success.main' : 'error.main'}>
                    {formatCompact(netCashFlow)}
                  </Typography>
                </Box>
              </Box>
            </Paper>

            <Paper sx={{ p: 3, flex: '1 1 calc(50% - 12px)', minWidth: 300 }}>
              <Typography variant="h6" gutterBottom>
                Commitment Funding
              </Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
                <Box sx={{ flex: '1 1 calc(50% - 4px)' }}>
                  <Typography variant="body2" color="text.secondary">Capital Called</Typography>
                  <Typography variant="h6">{formatCompact(metrics?.capitalCalled || 0)}</Typography>
                </Box>
                <Box sx={{ flex: '1 1 calc(50% - 4px)' }}>
                  <Typography variant="body2" color="text.secondary">Unfunded</Typography>
                  <Typography variant="h6">{formatCompact(metrics?.unfundedCommitments || 0)}</Typography>
                </Box>
                <Box sx={{ flex: '1 1 100%' }}>
                  <Divider sx={{ my: 2 }} />
                  <Typography variant="body2" color="text.secondary">Called to Date</Typography>
                  <Typography variant="h6">
                    {metrics && metrics.totalCommitments > 0
                      ? `${((metrics.capitalCalled / metrics.totalCommitments) * 100).toFixed(1)}%`
                      : '—'}
                  </Typography>
                </Box>
              </Box>
            </Paper>
          </Box>

          <Paper sx={{ p: 3, mb: 3 }}>
            <Typography variant="h6" gutterBottom>
              Portfolio by Strategy
            </Typography>
            {strategies.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                No funds yet. Funds appear here grouped by asset class once created.
              </Typography>
            ) : (
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Strategy</TableCell>
                    <TableCell align="right">Funds</TableCell>
                    <TableCell align="right">Target Size</TableCell>
                    <TableCell sx={{ width: '35%' }}>Share of Target Size</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {strategies.map((slice) => (
                    <TableRow key={slice.assetClass}>
                      <TableCell>
                        <Chip size="small" label={assetClassLabel(slice.assetClass)} color={ASSET_CLASS_COLORS[slice.assetClass]} />
                      </TableCell>
                      <TableCell align="right">{slice.fundCount}</TableCell>
                      <TableCell align="right">{formatCompact(slice.targetSize)}</TableCell>
                      <TableCell>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                          <LinearProgress
                            variant="determinate"
                            value={slice.share * 100}
                            color={ASSET_CLASS_COLORS[slice.assetClass]}
                            sx={{ flex: 1, height: 8, borderRadius: 4 }}
                            aria-label={`${assetClassLabel(slice.assetClass)} share of target size`}
                          />
                          <Typography variant="body2" sx={{ minWidth: 48, textAlign: 'right' }}>
                            {(slice.share * 100).toFixed(1)}%
                          </Typography>
                        </Box>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Paper>

          <Paper sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>
              Recent Transactions (last 30 days)
            </Typography>
            {recent.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                No transactions recorded in the last 30 days.
              </Typography>
            ) : (
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Date</TableCell>
                    <TableCell>Type</TableCell>
                    <TableCell>Fund</TableCell>
                    <TableCell>Investor</TableCell>
                    <TableCell align="right">Amount</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {recent.map((t) => (
                    <TableRow key={t.id}>
                      <TableCell>{formatDateShort(t.date)}</TableCell>
                      <TableCell>{String(t.type || '').replace(/_/g, ' ')}</TableCell>
                      <TableCell>{t.fund || '—'}</TableCell>
                      <TableCell>{t.investor || '—'}</TableCell>
                      <TableCell align="right">{formatCompact(toNumber(t.amount))}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Paper>
        </>
      )}
    </DashboardTemplate>
  );
};

export default Dashboard;
