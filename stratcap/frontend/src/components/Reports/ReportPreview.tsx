import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { fundAPI, reportAPI } from '../../services/api';
import { apiErrorMessage, asRecord, formatDateShort, formatMoney, toNumber } from '../../utils/apiData';

const ReportPreview: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fundId = searchParams.get('fundId');
  const startDate = searchParams.get('startDate') || undefined;
  const endDate = searchParams.get('endDate') || undefined;

  const [report, setReport] = useState<any>(null);
  const [currency, setCurrency] = useState('USD');
  const [loading, setLoading] = useState(Boolean(fundId));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!fundId) return;
    setLoading(true);
    setError(null);
    Promise.all([
      reportAPI.getFundPerformance(Number(fundId), startDate && endDate ? { startDate, endDate } : undefined),
      fundAPI.getById(Number(fundId)).catch(() => null),
    ])
      .then(([reportRes, fundRes]) => {
        setReport(asRecord(reportRes.data));
        const fund: any = fundRes ? asRecord(fundRes.data) : null;
        if (fund?.currency) setCurrency(fund.currency);
      })
      .catch((err) => setError(apiErrorMessage(err, 'Failed to generate report')))
      .finally(() => setLoading(false));
  }, [fundId, startDate, endDate]);

  if (!fundId) {
    return (
      <Box>
        <Alert severity="info" sx={{ mb: 2 }}>Choose a fund in the report builder to preview its report.</Alert>
        <Button variant="contained" onClick={() => navigate('/reports/builder')}>Open Report Builder</Button>
      </Box>
    );
  }
  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
        <CircularProgress />
      </Box>
    );
  }
  if (error || !report) {
    return (
      <Box>
        <Alert severity="error" sx={{ mb: 2 }}>{error || 'No report data returned.'}</Alert>
        <Button variant="outlined" onClick={() => navigate('/reports')}>Back to Reports</Button>
      </Box>
    );
  }

  const m = report.fundMetrics || {};
  const money = (v: unknown) => formatMoney(toNumber(v), currency);
  const cashFlow: any[] = Array.isArray(report.cashFlowAnalysis) ? report.cashFlowAnalysis : [];
  const investors: any[] = Array.isArray(report.investorPerformance) ? report.investorPerformance : [];
  const period = report.reportPeriod || {};

  const tiles = [
    { title: 'Active Commitments', value: money(m.totalCommitments) },
    { title: 'Capital Called', value: money(m.totalCalls), sub: `${(toNumber(m.callRate) * 100).toFixed(1)}% of commitments` },
    { title: 'Distributions', value: money(m.totalDistributions) },
    { title: 'DPI', value: toNumber(m.totalCalls) > 0 ? `${toNumber(m.multiple).toFixed(2)}x` : '—', sub: 'Distributions ÷ called' },
    { title: 'Fees', value: money(m.totalFees) },
    { title: 'Net Cash Flow', value: money(m.netCashFlow), sub: 'Distributions − calls' },
  ];

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 3, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h4">{report.fund?.name || 'Fund'} — Performance Report</Typography>
          <Typography variant="body2" color="text.secondary">
            {report.fund?.fundFamily ? `${report.fund.fundFamily} · ` : ''}
            Period: {period.startDate === 'inception' ? 'Inception' : formatDateShort(period.startDate)} to {formatDateShort(period.endDate)}
            {report.generatedAt ? ` · Generated ${formatDateShort(report.generatedAt)}` : ''}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button variant="outlined" onClick={() => window.print()}>Print</Button>
          <Button variant="outlined" onClick={() => navigate('/reports/builder')}>Change Report</Button>
          <Button variant="contained" onClick={() => navigate('/reports')}>Back to Reports</Button>
        </Box>
      </Box>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(3, 1fr)' }, gap: 2, mb: 3 }}>
        {tiles.map((tile) => (
          <Card key={tile.title}>
            <CardContent>
              <Typography variant="body2" color="text.secondary">{tile.title}</Typography>
              <Typography variant="h5">{tile.value}</Typography>
              {tile.sub && <Typography variant="caption" color="text.secondary">{tile.sub}</Typography>}
            </CardContent>
          </Card>
        ))}
      </Box>

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="h6" gutterBottom>Cash Flow by Month</Typography>
          {cashFlow.length === 0 ? (
            <Typography color="text.secondary">No capital calls or distributions in this period.</Typography>
          ) : (
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={cashFlow}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="month" />
                <YAxis tickFormatter={(v) => formatMoney(v, currency, { compact: true })} width={80} />
                <Tooltip formatter={(v: any) => money(v)} />
                <Legend />
                <Bar dataKey="calls" name="Capital Calls" fill="#2563eb" />
                <Bar dataKey="distributions" name="Distributions" fill="#16a34a" />
              </BarChart>
            </ResponsiveContainer>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Typography variant="h6" gutterBottom>Investor Positions</Typography>
          {investors.length === 0 ? (
            <Typography color="text.secondary">No active commitments in this fund.</Typography>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Investor</TableCell>
                    <TableCell align="right">Commitment</TableCell>
                    <TableCell align="right">Called</TableCell>
                    <TableCell align="right">Unfunded</TableCell>
                    <TableCell align="right">Distributed</TableCell>
                    <TableCell align="right">DPI</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {investors.map((row, index) => {
                    const im = row.metrics || {};
                    return (
                      <TableRow key={row.investor?.id ?? index}>
                        <TableCell>{row.investor?.name || '—'}</TableCell>
                        <TableCell align="right">{money(im.totalCommitments)}</TableCell>
                        <TableCell align="right">{money(im.totalCalled)}</TableCell>
                        <TableCell align="right">{money(im.totalUnfunded)}</TableCell>
                        <TableCell align="right">{money(im.totalReturned)}</TableCell>
                        <TableCell align="right">{toNumber(im.totalCalled) > 0 ? `${toNumber(im.multiple).toFixed(2)}x` : '—'}</TableCell>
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

export default ReportPreview;
