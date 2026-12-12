import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { Add as AddIcon, Assessment as ReportIcon } from '@mui/icons-material';
import { fundAPI, reportAPI } from '../../services/api';
import { apiErrorMessage, asList, asRecord, formatDateShort, formatMoney, toNumber } from '../../utils/apiData';

const label = (value: string) => value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const ReportsList: React.FC = () => {
  const navigate = useNavigate();
  const [dashboard, setDashboard] = useState<any>(null);
  const [funds, setFunds] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([reportAPI.getDashboard(), fundAPI.getAll({ limit: 100 })])
      .then(([dashRes, fundRes]) => {
        setDashboard(asRecord(dashRes.data) || {});
        setFunds(asList(fundRes.data));
      })
      .catch((err) => setError(apiErrorMessage(err, 'Failed to load reporting data')))
      .finally(() => setLoading(false));
  }, []);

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
          <Typography variant="h6" gutterBottom>Fund Performance Reports</Typography>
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
                        <Button size="small" startIcon={<ReportIcon />} onClick={() => navigate(`/reports/preview?fundId=${fund.id}`)}>
                          View Report
                        </Button>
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
    </Box>
  );
};

export default ReportsList;
