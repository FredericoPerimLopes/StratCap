import React, { useEffect, useState } from 'react';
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
} from '@mui/material';
import {
  Refresh as RefreshIcon,
  Notifications as NotificationsIcon
} from '@mui/icons-material';
import { format } from 'date-fns';
import { capitalActivityAPI, dashboardAPI } from '../../services/api';
import { DashboardTemplate, MetricCard } from '../common/PageTemplate/DashboardTemplate';

interface DashboardMetrics {
  valueHeld: number;
  totalFunds: number;
  openFunds: number;
  investors: number;
  totalCommitments: number;
  unfundedCommitments: number;
  ytdDistributions: number;
  ytdCapitalCalls: number;
  irr: number | null;
  tvpi: number | null;
  dpi: number | null;
  pendingActivities: number;
}

const Dashboard: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [lastRefresh, setLastRefresh] = useState(new Date());

  useEffect(() => {
    fetchDashboardData();
    const interval = setInterval(fetchDashboardData, 300000);
    return () => clearInterval(interval);
  }, []);

  const fetchDashboardData = async () => {
    setLoading(true);
    setError(null);
    
    try {
      const [summaryRes, activitiesRes] = await Promise.all([
        dashboardAPI.getSummary(),
        capitalActivityAPI.getAll({ page: 1, limit: 100 }),
      ]);
      const totals = summaryRes.data.data.totals;
      const body: any = activitiesRes.data;
      const activities: any[] = Array.isArray(body?.data) ? body.data : body?.data?.activities || body?.activities || [];

      const currentYear = new Date().getFullYear();
      const ytdActivities = activities.filter((a: any) => new Date(a.eventDate).getFullYear() === currentYear);
      // The API names the type `eventType` and sends amounts as decimal strings.
      const activityType = (a: any) => a.eventType ?? a.activityType;
      const ytdCapitalCalls = ytdActivities
        .filter((a: any) => activityType(a) === 'capital_call')
        .reduce((sum: number, a: any) => sum + Number(a.totalAmount || 0), 0);
      const ytdDistributions = ytdActivities
        .filter((a: any) => activityType(a) === 'distribution')
        .reduce((sum: number, a: any) => sum + Number(a.totalAmount || 0), 0);

      setMetrics({
        valueHeld: Number(totals.valueHeld),
        totalFunds: totals.funds,
        openFunds: totals.openFunds,
        investors: totals.investors,
        totalCommitments: Number(totals.committed),
        unfundedCommitments: Number(totals.unfunded),
        ytdDistributions,
        ytdCapitalCalls,
        irr: totals.irr,
        tvpi: totals.tvpi,
        dpi: totals.dpi,
        pendingActivities: activities.filter((a: any) => a.status === 'pending' || a.status === 'draft').length,
      });

      setLastRefresh(new Date());
    } catch (err: any) {
      setError(err.message || 'Failed to load dashboard data');
      console.error('Dashboard error:', err);
    } finally {
      setLoading(false);
    }
  };

  const formatCurrency = (value: number): string => {
    if (value >= 1000000000) {
      return `$${(value / 1000000000).toFixed(1)}B`;
    } else if (value >= 1000000) {
      return `$${(value / 1000000).toFixed(1)}M`;
    } else if (value >= 1000) {
      return `$${(value / 1000).toFixed(1)}K`;
    }
    return `$${value.toFixed(0)}`;
  };

  // Prepare metrics for the template
  const dashboardMetrics: MetricCard[] = [
    {
      title: 'Value Held',
      value: formatCurrency(metrics?.valueHeld || 0),
      loading
    },
    {
      title: 'Open Funds',
      value: `${metrics?.openFunds || 0}${metrics ? ` of ${metrics.totalFunds}` : ''}`,
      loading
    },
    {
      title: 'Total Commitments',
      value: formatCurrency(metrics?.totalCommitments || 0),
      loading
    },
    {
      title: 'Investors Committed',
      value: `${metrics?.investors || 0}`,
      loading
    }
  ];

  // Error state
  if (error && !loading) {
    return (
      <DashboardTemplate
        title="Executive Dashboard"
        subtitle="Error loading dashboard data"
        actions={
          <Button
            variant="contained"
            startIcon={<RefreshIcon />}
            onClick={fetchDashboardData}
          >
            Retry
          </Button>
        }
      >
        <Alert severity="error">
          {error}
        </Alert>
      </DashboardTemplate>
    );
  }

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
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 3, mb: 3 }}>
          {/* YTD Capital Activity */}
          <Paper sx={{ p: 3, flex: '1 1 calc(50% - 12px)', minWidth: 400 }}>
            <Typography variant="h6" gutterBottom>
              YTD Capital Activity
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
              <Box sx={{ flex: '1 1 calc(50% - 4px)' }}>
                <Typography variant="body2" color="text.secondary">
                  Capital Calls
                </Typography>
                <Typography variant="h6" color="primary">
                  {formatCurrency(metrics?.ytdCapitalCalls || 0)}
                </Typography>
              </Box>
              <Box sx={{ flex: '1 1 calc(50% - 4px)' }}>
                <Typography variant="body2" color="text.secondary">
                  Distributions
                </Typography>
                <Typography variant="h6" color="success.main">
                  {formatCurrency(metrics?.ytdDistributions || 0)}
                </Typography>
              </Box>
              <Box sx={{ flex: '1 1 100%' }}>
                <Divider sx={{ my: 2 }} />
                <Typography variant="body2" color="text.secondary">
                  Net Cash Flow
                </Typography>
                <Typography
                  variant="h6"
                  color={
                    (metrics?.ytdDistributions || 0) - (metrics?.ytdCapitalCalls || 0) >= 0
                      ? 'success.main'
                      : 'error.main'
                  }
                >
                  {formatCurrency((metrics?.ytdDistributions || 0) - (metrics?.ytdCapitalCalls || 0))}
                </Typography>
              </Box>
            </Box>
          </Paper>

          {/* Performance across all funds, from paid-in capital, distributions and the portfolio at value */}
          <Paper sx={{ p: 3, flex: '1 1 calc(50% - 12px)', minWidth: 400 }}>
            <Typography variant="h6" gutterBottom>
              Performance, All Funds
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
              {[
                ['IRR', metrics?.irr == null ? '–' : `${(metrics.irr * 100).toFixed(1)}%`],
                ['TVPI', metrics?.tvpi == null ? '–' : `${metrics.tvpi.toFixed(2)}x`],
                ['DPI', metrics?.dpi == null ? '–' : `${metrics.dpi.toFixed(2)}x`],
              ].map(([label, value]) => (
                <Box key={label} sx={{ flex: '1 1 calc(33% - 8px)' }}>
                  <Typography variant="body2" color="text.secondary">{label}</Typography>
                  <Typography variant="h6">{value}</Typography>
                </Box>
              ))}
            </Box>
            <Typography variant="caption" color="text.secondary">
              Investor cash flows, with value held counted at today: investments at their latest value plus paid-in cash not yet invested or distributed. Fees and expenses are not recorded, so value held is an estimate.
            </Typography>
          </Paper>
        </Box>
      )}
    </DashboardTemplate>
  );
};

export default Dashboard;