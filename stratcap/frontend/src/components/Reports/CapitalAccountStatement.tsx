import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Divider,
  Grid,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import {
  PictureAsPdf as PdfIcon,
  Download as DownloadIcon,
  ArrowBack as BackIcon,
} from '@mui/icons-material';
import {
  InvestorCapitalAccountStatement,
  reportingAPI,
  saveBlob,
} from '../../services/reportingApi';

interface CapitalAccountStatementProps {
  fundId: number;
  investorId: number;
  startDate?: string;
  endDate?: string;
  statement?: InvestorCapitalAccountStatement | null;
  onBack?: () => void;
}

const fmtCurrency = (val: string | number, currency = 'USD'): string => {
  const num = Number(val || 0);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
};

const fmtMultiple = (val: number | null | undefined): string =>
  val === null || val === undefined ? 'N/A' : `${val.toFixed(2)}x`;

const fmtIrr = (val: number | null | undefined): string =>
  val === null || val === undefined ? 'N/A' : `${(val * 100).toFixed(2)}%`;

const CapitalAccountStatement: React.FC<CapitalAccountStatementProps> = ({
  fundId,
  investorId,
  startDate,
  endDate,
  statement: initialStatement,
  onBack,
}) => {
  const [statement, setStatement] = useState<InvestorCapitalAccountStatement | null>(
    initialStatement ?? null,
  );
  const [loading, setLoading] = useState<boolean>(!initialStatement);
  const [error, setError] = useState<string>('');
  const [downloading, setDownloading] = useState<'pdf' | 'csv' | null>(null);

  useEffect(() => {
    if (initialStatement && initialStatement.investor.id === investorId && initialStatement.fund.id === fundId) {
      setStatement(initialStatement);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError('');
    const params: { startDate?: string; endDate?: string } = {};
    if (startDate) params.startDate = startDate;
    if (endDate) params.endDate = endDate;

    reportingAPI
      .getInvestorCapitalAccount(fundId, investorId, params)
      .then((res) => {
        if (!cancelled) setStatement(res.data.data);
      })
      .catch((err) => {
        if (!cancelled) setError(err?.message || 'Failed to load capital account statement');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [fundId, investorId, startDate, endDate, initialStatement]);

  const handleDownloadPdf = async () => {
    if (!statement) return;
    setDownloading('pdf');
    setError('');
    try {
      const params: { startDate?: string; endDate?: string } = {};
      if (startDate) params.startDate = startDate;
      if (endDate) params.endDate = endDate;
      const res = await reportingAPI.downloadInvestorCapitalAccountPdf(fundId, investorId, params);
      const safeInv = statement.investor.name.replace(/[^A-Za-z0-9]+/g, '-');
      saveBlob(res.data, `Capital-Account-${statement.fund.code}-${safeInv}-${statement.period.endDate}.pdf`);
    } catch (err: any) {
      setError(err?.message || 'Failed to download PDF');
    } finally {
      setDownloading(null);
    }
  };

  const handleDownloadCsv = async () => {
    if (!statement) return;
    setDownloading('csv');
    setError('');
    try {
      const params: { startDate?: string; endDate?: string } = {};
      if (startDate) params.startDate = startDate;
      if (endDate) params.endDate = endDate;
      const res = await reportingAPI.downloadInvestorCapitalAccountCsv(fundId, investorId, params);
      const safeInv = statement.investor.name.replace(/[^A-Za-z0-9]+/g, '-');
      saveBlob(res.data, `Capital-Account-${statement.fund.code}-${safeInv}-${statement.period.endDate}.csv`);
    } catch (err: any) {
      setError(err?.message || 'Failed to download CSV');
    } finally {
      setDownloading(null);
    }
  };

  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
        <CircularProgress />
      </Box>
    );
  }

  if (error) {
    return <Alert severity="error">{error}</Alert>;
  }

  if (!statement) {
    return <Alert severity="info">Select a fund and investor to view the capital account statement.</Alert>;
  }

  const ccy = statement.fund.currency || 'USD';
  const periodLabel = statement.period.fromInception
    ? `Inception through ${statement.period.endDate}`
    : `${statement.period.startDate} through ${statement.period.endDate}`;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      {/* Header & actions */}
      <Card>
        <CardContent>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 2 }}>
            <Box>
              {onBack && (
                <Button size="small" startIcon={<BackIcon />} onClick={onBack} sx={{ mb: 1 }}>
                  All Investors
                </Button>
              )}
              <Typography variant="h5" fontWeight={700}>
                {statement.investor.legalName || statement.investor.name}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {statement.fund.name} ({statement.fund.code}) &bull; Class: {statement.investor.investorClass} &bull; Period: {periodLabel}
              </Typography>
            </Box>
            <Box sx={{ display: 'flex', gap: 1.5 }}>
              <Button
                variant="outlined"
                startIcon={<DownloadIcon />}
                disabled={downloading !== null}
                onClick={handleDownloadCsv}
              >
                {downloading === 'csv' ? 'Downloading...' : 'Download CSV'}
              </Button>
              <Button
                variant="contained"
                startIcon={<PdfIcon />}
                disabled={downloading !== null}
                onClick={handleDownloadPdf}
              >
                {downloading === 'pdf' ? 'Generating PDF...' : 'Download PDF'}
              </Button>
            </Box>
          </Box>
        </CardContent>
      </Card>

      {/* Top KPI Cards */}
      <Grid container spacing={2}>
        <Grid size={{ xs: 12, sm: 6, md: 3 }}>
          <Card>
            <CardContent>
              <Typography variant="caption" color="text.secondary">Commitment &amp; Ownership</Typography>
              <Typography variant="h6" fontWeight={700}>
                {fmtCurrency(statement.ownership.commitmentAmount, ccy)}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {Number(statement.ownership.ownershipPercentage).toFixed(2)}% of fund
              </Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 3 }}>
          <Card>
            <CardContent>
              <Typography variant="caption" color="text.secondary">Cumulative Paid-In</Typography>
              <Typography variant="h6" fontWeight={700}>
                {fmtCurrency(statement.endingPosition.cumulativePaidIn, ccy)}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Unfunded: {fmtCurrency(statement.endingPosition.unfundedCommitment, ccy)}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 3 }}>
          <Card>
            <CardContent>
              <Typography variant="caption" color="text.secondary">Ending Capital Account (NAV)</Typography>
              <Typography variant="h6" fontWeight={700} color="primary.main">
                {fmtCurrency(statement.endingPosition.endingCapitalAccount, ccy)}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Portfolio {fmtCurrency(statement.endingPosition.unrealizedPortfolioShare, ccy)} + Cash {fmtCurrency(statement.endingPosition.uninvestedCashShare, ccy)}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid size={{ xs: 12, sm: 6, md: 3 }}>
          <Card>
            <CardContent>
              <Typography variant="caption" color="text.secondary">Performance Multiples</Typography>
              <Typography variant="h6" fontWeight={700}>
                TVPI {fmtMultiple(statement.metrics.tvpi)}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                DPI {fmtMultiple(statement.metrics.dpi)} &bull; RVPI {fmtMultiple(statement.metrics.rvpi)} &bull; IRR {fmtIrr(statement.metrics.irr)}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      {/* Capital Account Roll-Forward */}
      <Card>
        <CardContent>
          <Typography variant="h6" fontWeight={600} sx={{ mb: 2 }}>
            Capital Account Roll-Forward
          </Typography>
          <TableContainer component={Paper} variant="outlined">
            <Table size="small">
              <TableBody>
                <TableRow>
                  <TableCell>
                    {statement.openingBalances.asOfDate
                      ? `Opening Capital Account Balance (as of ${statement.openingBalances.asOfDate})`
                      : 'Opening Capital Account Balance (Inception)'}
                  </TableCell>
                  <TableCell align="right">
                    {fmtCurrency(statement.openingBalances.capitalAccountBalance, ccy)}
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>Period Capital Contributions</TableCell>
                  <TableCell align="right">
                    {fmtCurrency(statement.periodActivity.contributionsTotal, ccy)}
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>Period Management Fees Charged (Memo)</TableCell>
                  <TableCell align="right">
                    {fmtCurrency(statement.periodActivity.managementFeesCharged, ccy)}
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>Less: Period Distributions (Net)</TableCell>
                  <TableCell align="right">
                    {fmtCurrency(`-${statement.periodActivity.distributionsNet}`, ccy)}
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>Net Unrealized Gain / Valuation Adjustment</TableCell>
                  <TableCell align="right">
                    {fmtCurrency(statement.periodActivity.netValuationChange, ccy)}
                  </TableCell>
                </TableRow>
                <TableRow sx={{ bgcolor: 'action.hover' }}>
                  <TableCell sx={{ fontWeight: 700 }}>
                    Ending Capital Account Balance / NAV (as of {statement.endingPosition.asOfDate})
                  </TableCell>
                  <TableCell align="right" sx={{ fontWeight: 700 }}>
                    {fmtCurrency(statement.endingPosition.endingCapitalAccount, ccy)}
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </TableContainer>
        </CardContent>
      </Card>

      {/* Activity Schedules */}
      <Grid container spacing={3}>
        <Grid size={{ xs: 12, lg: 6 }}>
          <Card sx={{ height: '100%' }}>
            <CardContent>
              <Typography variant="h6" fontWeight={600} sx={{ mb: 1.5 }}>
                Period Contributions ({statement.periodActivity.contributions.length})
              </Typography>
              <TableContainer component={Paper} variant="outlined">
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Date</TableCell>
                      <TableCell>Call #</TableCell>
                      <TableCell align="right">Base</TableCell>
                      <TableCell align="right">Fee</TableCell>
                      <TableCell align="right">Total Paid</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {statement.periodActivity.contributions.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5} align="center" sx={{ color: 'text.secondary' }}>
                          No contributions paid in this period
                        </TableCell>
                      </TableRow>
                    ) : (
                      statement.periodActivity.contributions.map((c) => (
                        <TableRow key={c.id}>
                          <TableCell>{c.date}</TableCell>
                          <TableCell>{c.eventNumber}</TableCell>
                          <TableCell align="right">{fmtCurrency(c.baseAmount, ccy)}</TableCell>
                          <TableCell align="right">{fmtCurrency(c.feeAmount, ccy)}</TableCell>
                          <TableCell align="right" sx={{ fontWeight: 600 }}>
                            {fmtCurrency(c.totalAmount, ccy)}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </TableContainer>
            </CardContent>
          </Card>
        </Grid>

        <Grid size={{ xs: 12, lg: 6 }}>
          <Card sx={{ height: '100%' }}>
            <CardContent>
              <Typography variant="h6" fontWeight={600} sx={{ mb: 1.5 }}>
                Period Distributions ({statement.periodActivity.distributions.length})
              </Typography>
              <TableContainer component={Paper} variant="outlined">
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Date</TableCell>
                      <TableCell>Dist #</TableCell>
                      <TableCell align="right">ROC</TableCell>
                      <TableCell align="right">Gain</TableCell>
                      <TableCell align="right">Carry</TableCell>
                      <TableCell align="right">Net Payout</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {statement.periodActivity.distributions.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={6} align="center" sx={{ color: 'text.secondary' }}>
                          No distributions paid in this period
                        </TableCell>
                      </TableRow>
                    ) : (
                      statement.periodActivity.distributions.map((d) => (
                        <TableRow key={d.id}>
                          <TableCell>{d.date}</TableCell>
                          <TableCell>{d.eventNumber}</TableCell>
                          <TableCell align="right">{fmtCurrency(d.returnOfCapital, ccy)}</TableCell>
                          <TableCell align="right">{fmtCurrency(d.capitalGains, ccy)}</TableCell>
                          <TableCell align="right">{fmtCurrency(d.carriedInterest, ccy)}</TableCell>
                          <TableCell align="right" sx={{ fontWeight: 600 }}>
                            {fmtCurrency(d.netDistribution, ccy)}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </TableContainer>
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      {/* Management Fees */}
      <Card>
        <CardContent>
          <Typography variant="h6" fontWeight={600} sx={{ mb: 1.5 }}>
            Period Management Fees ({statement.periodActivity.fees.length})
          </Typography>
          <Divider sx={{ mb: 1.5 }} />
          <TableContainer component={Paper} variant="outlined">
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Charge Date</TableCell>
                  <TableCell>Period</TableCell>
                  <TableCell>Description</TableCell>
                  <TableCell align="right">Charged</TableCell>
                  <TableCell align="right">Paid</TableCell>
                  <TableCell>Status</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {statement.periodActivity.fees.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} align="center" sx={{ color: 'text.secondary' }}>
                      No fee charges in this period
                    </TableCell>
                  </TableRow>
                ) : (
                  statement.periodActivity.fees.map((f) => (
                    <TableRow key={f.id}>
                      <TableCell>{f.date}</TableCell>
                      <TableCell>{f.periodStartDate} to {f.periodEndDate}</TableCell>
                      <TableCell>{f.description}</TableCell>
                      <TableCell align="right">{fmtCurrency(f.chargeAmount, ccy)}</TableCell>
                      <TableCell align="right">{fmtCurrency(f.paidAmount, ccy)}</TableCell>
                      <TableCell>
                        <Chip
                          size="small"
                          label={f.status}
                          color={f.status === 'paid' ? 'success' : f.status === 'invoiced' ? 'info' : 'default'}
                        />
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </CardContent>
      </Card>
    </Box>
  );
};

export default CapitalAccountStatement;
