import React, { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { Link, useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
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
import { Add as AddIcon, MailOutline as DispatchIcon, Assessment as ReportIcon } from '@mui/icons-material';
import { fundAPI, reportAPI } from '../../services/api';
import { apiErrorMessage, asList, asRecord, formatDateShort, formatMoney, toNumber } from '../../utils/apiData';
import { RootState } from '../../store/store';
import {
  DELIVERY_STATE_COLOR,
  DELIVERY_STATE_LABEL,
  deliveryStateOf,
  isInFlight,
  notificationsAPI,
} from '../../services/notificationsApi';

const label = (value: string) => value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const ReportsList: React.FC = () => {
  const navigate = useNavigate();
  const [dashboard, setDashboard] = useState<any>(null);
  const [funds, setFunds] = useState<any[]>([]);
  const [dispatchHistory, setDispatchHistory] = useState<any[]>([]);
  const [taxYear, setTaxYear] = useState<number>(new Date().getUTCFullYear() - 1);
  const [dispatchingFundId, setDispatchingFundId] = useState<number | null>(null);
  const [dispatchStatus, setDispatchStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const isAdmin = useSelector((state: RootState) => state.auth.user?.role) === 'admin';

  // Dispatch history is staff-only; a 403 here must not hide the rest of the page.
  const loadHistory = useCallback(async () => {
    try {
      const historyRes = await reportAPI.getDispatchHistory({ limit: 25 });
      setDispatchHistory(asList(historyRes.data));
    } catch {
      setDispatchHistory([]);
    }
  }, []);

  const loadReports = async () => {
    try {
      const [dashRes, fundRes] = await Promise.all([reportAPI.getDashboard(), fundAPI.getAll({ limit: 100 })]);
      setDashboard(asRecord(dashRes.data) || {});
      setFunds(asList(fundRes.data));
      await loadHistory();
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to load reporting data'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReports();
  }, []);

  // Delivery happens in the background worker: refresh while anything is still on its way.
  const hasInFlight = dispatchHistory.some((item) => isInFlight(item));
  useEffect(() => {
    if (!hasInFlight) return undefined;
    const timer = setInterval(loadHistory, 5000);
    return () => clearInterval(timer);
  }, [hasInFlight, loadHistory]);

  const handleRetry = async (id: number) => {
    setRetryingId(id);
    setError(null);
    try {
      await notificationsAPI.retry(id);
      await loadHistory();
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to retry notification'));
    } finally {
      setRetryingId(null);
    }
  };

  const handleDispatchK1 = async (fund: any) => {
    setDispatchingFundId(fund.id);
    setError(null);
    setDispatchStatus(null);
    try {
      const res = await reportAPI.dispatchFundK1(fund.id, taxYear);
      const data = asRecord<any>(res.data);
      const alreadyQueued = data?.alreadyQueued ? `, ${data.alreadyQueued} already queued or sent` : '';
      setDispatchStatus(
        `${fund.code} K-1 (${taxYear}): queued ${data?.queued ?? data?.dispatched ?? 0} for delivery${alreadyQueued}, skipped ${data?.skipped ?? 0}, failed ${data?.failed ?? 0}. Emails are sent in the background; see Dispatch History.`
      );
      await loadHistory();
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to dispatch K-1 packages'));
    } finally {
      setDispatchingFundId(null);
    }
  };

  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
        <CircularProgress />
      </Box>
    );
  }

  const fundMetrics = dashboard?.fundMetrics || {};
  const investorMetrics = dashboard?.investorMetrics || {};
  const transactions: any[] = asList(dashboard?.recentActivity?.transactions);
  const upcoming: any[] = asList(dashboard?.upcomingActivities?.capitalActivities);
  const byStatus: Record<string, number> = fundMetrics.byStatus || {};

  const tiles = [
    { title: 'Funds', value: String(fundMetrics.totalFunds ?? funds.length) },
    // The API sums fund target sizes; it is not a NAV-based AUM.
    { title: 'Total Target Size', value: formatMoney(toNumber(fundMetrics.totalAUM), 'USD', { compact: true }) },
    { title: 'Investors', value: String(investorMetrics.totalInvestors ?? 0) },
    { title: 'Transactions (30 days)', value: String(transactions.length) },
  ];

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3 }}>
        <Box>
          <Typography variant="h4">Reports</Typography>
          <Typography variant="body2" color="text.secondary">
            Live fund performance reports built from commitments and transactions.
          </Typography>
        </Box>
        <Button component={Link} to="/reports/builder" variant="contained" startIcon={<AddIcon />}>
          Build Report
        </Button>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 3 }}>{error}</Alert>}
      {dispatchStatus && <Alert severity="success" sx={{ mb: 3 }}>{dispatchStatus}</Alert>}

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(4, 1fr)' }, gap: 2, mb: 3 }}>
        {tiles.map((tile) => (
          <Card key={tile.title}>
            <CardContent>
              <Typography variant="body2" color="text.secondary">{tile.title}</Typography>
              <Typography variant="h5">{tile.value}</Typography>
            </CardContent>
          </Card>
        ))}
      </Box>

      {Object.keys(byStatus).length > 0 && (
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mb: 3 }}>
          {Object.entries(byStatus).map(([status, count]) => (
            <Chip key={status} label={`${label(status)}: ${count}`} variant="outlined" />
          ))}
        </Box>
      )}

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 2 }}>
            <Typography variant="h6">Fund Performance Reports &amp; Schedule K-1 Dispatch</Typography>
            <TextField
              label="K-1 Tax Year"
              type="number"
              size="small"
              sx={{ width: 130 }}
              value={taxYear}
              onChange={(e) => setTaxYear(Number(e.target.value) || new Date().getUTCFullYear() - 1)}
            />
          </Stack>
          {funds.length === 0 ? (
            <Alert severity="info">No funds yet. Create a fund to generate its performance report.</Alert>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Fund</TableCell>
                    <TableCell>Vintage</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell align="right">Target Size</TableCell>
                    <TableCell align="right" />
                  </TableRow>
                </TableHead>
                <TableBody>
                  {funds.map((fund) => (
                    <TableRow key={fund.id} hover>
                      <TableCell>{fund.name}</TableCell>
                      <TableCell>{fund.vintage || '—'}</TableCell>
                      <TableCell>{fund.status ? label(fund.status) : '—'}</TableCell>
                      <TableCell align="right">{formatMoney(fund.targetSize, fund.currency || 'USD', { compact: true })}</TableCell>
                      <TableCell align="right">
                        <Stack direction="row" spacing={1} justifyContent="flex-end">
                          <Button size="small" startIcon={<ReportIcon />} onClick={() => navigate(`/reports/preview?fundId=${fund.id}`)}>
                            View Report
                          </Button>
                          <Button
                            size="small"
                            variant="outlined"
                            startIcon={<DispatchIcon />}
                            disabled={dispatchingFundId === fund.id}
                            onClick={() => handleDispatchK1(fund)}
                          >
                            {dispatchingFundId === fund.id ? 'Queuing…' : 'Dispatch K-1s'}
                          </Button>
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

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '2fr 1fr' }, gap: 3 }}>
        <Card>
          <CardContent>
            <Typography variant="h6" gutterBottom>Recent Transactions (30 days)</Typography>
            {transactions.length === 0 ? (
              <Typography color="text.secondary">No transactions in the last 30 days.</Typography>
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
                  {transactions.map((t) => (
                    <TableRow key={t.id}>
                      <TableCell>{formatDateShort(t.date)}</TableCell>
                      <TableCell>{label(String(t.type || ''))}</TableCell>
                      <TableCell>{t.fund || '—'}</TableCell>
                      <TableCell>{t.investor || '—'}</TableCell>
                      <TableCell align="right">{formatMoney(t.amount)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardContent>
            <Typography variant="h6" gutterBottom>Upcoming Capital Activity</Typography>
            {upcoming.length === 0 ? (
              <Typography color="text.secondary">No scheduled capital activity.</Typography>
            ) : (
              upcoming.map((ca) => (
                <Box key={ca.id} sx={{ py: 1, borderBottom: 1, borderColor: 'divider' }}>
                  <Typography variant="body2" fontWeight={600}>
                    {label(String(ca.eventType || ''))} — {ca.fund || 'Fund'}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {formatDateShort(ca.eventDate)} · {formatMoney(ca.totalAmount)}
                  </Typography>
                </Box>
              ))
            )}
          </CardContent>
        </Card>
      </Box>

      <Card sx={{ mt: 3 }}>
        <CardContent>
          <Typography variant="h6" gutterBottom>
            Notice &amp; K-1 Dispatch History
          </Typography>
          {dispatchHistory.length === 0 ? (
            <Typography color="text.secondary">No PDF notices or K-1 packages dispatched yet.</Typography>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Sent / Queued</TableCell>
                    <TableCell>Type</TableCell>
                    <TableCell>Recipient</TableCell>
                    <TableCell>Subject</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell align="right">Attempts</TableCell>
                    {isAdmin && <TableCell align="right" />}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {dispatchHistory.map((item) => {
                    const state = deliveryStateOf(item);
                    const canRetry = state === 'failed' || state === 'dead_letter';
                    const detail = item.lastError || item.failureReason;
                    return (
                      <TableRow key={item.id}>
                        <TableCell>{formatDateShort(item.sentAt || item.createdAt)}</TableCell>
                        <TableCell>{label(String(item.entityType || item.type || 'email'))}</TableCell>
                        <TableCell>{item.channel?.email || `ID #${item.recipientId}`}</TableCell>
                        <TableCell>{item.subject || '—'}</TableCell>
                        <TableCell>
                          <Tooltip
                            title={
                              detail
                                ? `${detail}${state === 'retrying' && item.nextAttemptAt ? ` (next attempt ${new Date(item.nextAttemptAt).toLocaleString()})` : ''}`
                                : ''
                            }
                          >
                            <Chip size="small" label={DELIVERY_STATE_LABEL[state] || state} color={DELIVERY_STATE_COLOR[state] || 'default'} />
                          </Tooltip>
                        </TableCell>
                        <TableCell align="right">
                          {item.attempts !== undefined ? `${item.attempts}${item.maxAttempts ? ` / ${item.maxAttempts}` : ''}` : '—'}
                        </TableCell>
                        {isAdmin && (
                          <TableCell align="right">
                            {canRetry && (
                              <Button size="small" disabled={retryingId === item.id} onClick={() => handleRetry(item.id)}>
                                {retryingId === item.id ? 'Retrying…' : 'Retry'}
                              </Button>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </CardContent>
      </Card>
    </Box>
  );
};

export default ReportsList;
