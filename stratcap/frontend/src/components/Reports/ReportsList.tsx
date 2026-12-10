import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Grid,
  MenuItem,
  Paper,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import {
  Download as DownloadIcon,
  PictureAsPdf as PdfIcon,
  Refresh as RefreshIcon,
} from '@mui/icons-material';
import { fundAPI } from '../../services/api';
import {
  FundCapitalAccountsResult,
  InvestorCapitalAccountStatement,
  reportingAPI,
  saveBlob,
} from '../../services/reportingApi';
import CapitalAccountStatement from './CapitalAccountStatement';

type ReportTab = 'performance' | 'capital-accounts' | 'capital-activities' | 'commitments' | 'fees';

interface FundOption {
  id: number;
  name: string;
  code: string;
  currency?: string;
}

const fmtCurrency = (val: string | number | undefined, currency = 'USD'): string => {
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

const ReportsList: React.FC<{ defaultTab?: ReportTab }> = ({ defaultTab = 'performance' }) => {
  const [tab, setTab] = useState<ReportTab>(defaultTab);
  const [funds, setFunds] = useState<FundOption[]>([]);
  const [selectedFundId, setSelectedFundId] = useState<string>('');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [eventTypeFilter, setEventTypeFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [selectedInvestorId, setSelectedInvestorId] = useState<string>('');

  const [loading, setLoading] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [error, setError] = useState<string>('');

  const [performanceData, setPerformanceData] = useState<any>(null);
  const [capitalAccountsData, setCapitalAccountsData] = useState<FundCapitalAccountsResult | null>(null);
  const [activitiesData, setActivitiesData] = useState<any>(null);
  const [commitmentsData, setCommitmentsData] = useState<any>(null);
  const [feesData, setFeesData] = useState<any>(null);

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((res) => {
        const list: FundOption[] = res.data.data || [];
        setFunds(list);
        if (list.length > 0) {
          setSelectedFundId(String(list[0].id));
        }
      })
      .catch((err) => {
        setError(err?.message || 'Failed to load funds');
      });
  }, []);

  const loadReport = useCallback(async () => {
    const fundIdNum = selectedFundId ? Number(selectedFundId) : undefined;
    if ((tab === 'performance' || tab === 'capital-accounts' || tab === 'fees') && !fundIdNum) {
      return;
    }

    setLoading(true);
    setError('');
    try {
      const dateParams: { startDate?: string; endDate?: string } = {};
      if (startDate) dateParams.startDate = startDate;
      if (endDate) dateParams.endDate = endDate;

      if (tab === 'performance' && fundIdNum) {
        const res = await reportingAPI.getFundPerformance(fundIdNum, dateParams);
        setPerformanceData(res.data.data);
      } else if (tab === 'capital-accounts' && fundIdNum) {
        const res = await reportingAPI.getFundCapitalAccounts(fundIdNum, dateParams);
        setCapitalAccountsData(res.data.data);
      } else if (tab === 'capital-activities') {
        const res = await reportingAPI.getCapitalActivities({
          fundId: fundIdNum,
          ...dateParams,
          eventType: eventTypeFilter || undefined,
        });
        setActivitiesData(res.data.data);
      } else if (tab === 'commitments') {
        const res = await reportingAPI.getCommitments({
          fundId: fundIdNum,
          status: statusFilter || undefined,
          asOfDate: endDate || undefined,
        });
        setCommitmentsData(res.data.data);
      } else if (tab === 'fees' && fundIdNum) {
        const res = await reportingAPI.getFundFees(fundIdNum, dateParams);
        setFeesData(res.data.data);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load report');
    } finally {
      setLoading(false);
    }
  }, [tab, selectedFundId, startDate, endDate, eventTypeFilter, statusFilter]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const handleExportCsv = async () => {
    const fundIdNum = selectedFundId ? Number(selectedFundId) : undefined;
    setExporting(true);
    setError('');
    try {
      const reportTypeMap: Record<
        ReportTab,
        'fund-performance' | 'capital-accounts' | 'capital-activities' | 'commitments' | 'fees'
      > = {
        performance: 'fund-performance',
        'capital-accounts': 'capital-accounts',
        'capital-activities': 'capital-activities',
        commitments: 'commitments',
        fees: 'fees',
      };
      const reportType = reportTypeMap[tab];
      const params: Record<string, any> = {};
      if (fundIdNum) params.fundId = fundIdNum;
      if (startDate) params.startDate = startDate;
      if (endDate) params.endDate = endDate;
      if (tab === 'capital-activities' && eventTypeFilter) params.eventType = eventTypeFilter;
      if (tab === 'commitments' && statusFilter) params.status = statusFilter;

      const res = await reportingAPI.exportCsv(reportType, params);
      saveBlob(res.data, `${reportType}.csv`);
    } catch (err: any) {
      setError(err?.message || 'Failed to export CSV');
    } finally {
      setExporting(false);
    }
  };

  const handleQuickPdf = async (stmt: InvestorCapitalAccountStatement) => {
    try {
      const params: { startDate?: string; endDate?: string } = {};
      if (startDate) params.startDate = startDate;
      if (endDate) params.endDate = endDate;
      const res = await reportingAPI.downloadInvestorCapitalAccountPdf(
        stmt.fund.id,
        stmt.investor.id,
        params,
      );
      const safeInv = stmt.investor.name.replace(/[^A-Za-z0-9]+/g, '-');
      saveBlob(res.data, `Capital-Account-${stmt.fund.code}-${safeInv}-${stmt.period.endDate}.pdf`);
    } catch (err: any) {
      setError(err?.message || 'Failed to download PDF');
    }
  };

  const activeInvestorStatement =
    selectedInvestorId && capitalAccountsData
      ? capitalAccountsData.statements.find((s) => String(s.investor.id) === selectedInvestorId) ?? null
      : null;

  const currentFundCurrency =
    funds.find((f) => String(f.id) === selectedFundId)?.currency || 'USD';

  return (
    <Box sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 3 }}>
      {/* Header */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h4" fontWeight={700}>
            Reports &amp; Capital Account Statements
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Live fund performance, investor capital accounts, capital activity, commitments, and management fees
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1.5 }}>
          <Button variant="outlined" startIcon={<RefreshIcon />} onClick={loadReport} disabled={loading}>
            Refresh
          </Button>
          <Button
            variant="contained"
            startIcon={<DownloadIcon />}
            onClick={handleExportCsv}
            disabled={exporting || ((tab === 'performance' || tab === 'capital-accounts' || tab === 'fees') && !selectedFundId)}
          >
            {exporting ? 'Exporting...' : 'Download CSV'}
          </Button>
        </Box>
      </Box>

      {/* Tabs + Filters */}
      <Card>
        <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
          <Tabs
            value={tab}
            onChange={(_, val: ReportTab) => {
              setTab(val);
              setSelectedInvestorId('');
            }}
            variant="scrollable"
            scrollButtons="auto"
          >
            <Tab label="Fund Performance" value="performance" />
            <Tab label="Capital Account Statements" value="capital-accounts" />
            <Tab label="Capital Activities" value="capital-activities" />
            <Tab label="Commitments" value="commitments" />
            <Tab label="Fee Schedule" value="fees" />
          </Tabs>
        </Box>

        <CardContent>
          <Grid container spacing={2} alignItems="center">
            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <TextField
                select
                fullWidth
                size="small"
                label="Fund"
                value={selectedFundId}
                onChange={(e) => {
                  setSelectedFundId(e.target.value);
                  setSelectedInvestorId('');
                }}
              >
                {(tab === 'capital-activities' || tab === 'commitments') && (
                  <MenuItem value="">All Funds</MenuItem>
                )}
                {funds.map((f) => (
                  <MenuItem key={f.id} value={String(f.id)}>
                    {f.name} ({f.code})
                  </MenuItem>
                ))}
              </TextField>
            </Grid>

            {tab === 'capital-accounts' && (
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                <TextField
                  select
                  fullWidth
                  size="small"
                  label="Investor"
                  value={selectedInvestorId}
                  onChange={(e) => setSelectedInvestorId(e.target.value)}
                >
                  <MenuItem value="">All Investors (Summary)</MenuItem>
                  {(capitalAccountsData?.statements || []).map((s) => (
                    <MenuItem key={s.investor.id} value={String(s.investor.id)}>
                      {s.investor.name} ({Number(s.ownership.ownershipPercentage).toFixed(2)}%)
                    </MenuItem>
                  ))}
                </TextField>
              </Grid>
            )}

            {tab !== 'commitments' && (
              <Grid size={{ xs: 12, sm: 6, md: 2 }}>
                <TextField
                  fullWidth
                  size="small"
                  type="date"
                  label="Start Date"
                  slotProps={{ inputLabel: { shrink: true } }}
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </Grid>
            )}

            <Grid size={{ xs: 12, sm: 6, md: 2 }}>
              <TextField
                fullWidth
                size="small"
                type="date"
                label={tab === 'commitments' ? 'As Of Date' : 'End Date'}
                slotProps={{ inputLabel: { shrink: true } }}
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </Grid>

            {tab === 'capital-activities' && (
              <Grid size={{ xs: 12, sm: 6, md: 2 }}>
                <TextField
                  select
                  fullWidth
                  size="small"
                  label="Event Type"
                  value={eventTypeFilter}
                  onChange={(e) => setEventTypeFilter(e.target.value)}
                >
                  <MenuItem value="">All Types</MenuItem>
                  <MenuItem value="capital_call">Capital Call</MenuItem>
                  <MenuItem value="distribution">Distribution</MenuItem>
                  <MenuItem value="equalization">Equalization</MenuItem>
                </TextField>
              </Grid>
            )}

            {tab === 'commitments' && (
              <Grid size={{ xs: 12, sm: 6, md: 2 }}>
                <TextField
                  select
                  fullWidth
                  size="small"
                  label="Status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <MenuItem value="">All Statuses</MenuItem>
                  <MenuItem value="active">Active</MenuItem>
                  <MenuItem value="pending">Pending</MenuItem>
                  <MenuItem value="suspended">Suspended</MenuItem>
                  <MenuItem value="terminated">Terminated</MenuItem>
                </TextField>
              </Grid>
            )}
          </Grid>
        </CardContent>
      </Card>

      {error && <Alert severity="error">{error}</Alert>}

      {loading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
          <CircularProgress />
        </Box>
      ) : (
        <>
          {/* 1. FUND PERFORMANCE TAB */}
          {tab === 'performance' && performanceData && (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <Grid container spacing={2}>
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Total Commitments</Typography>
                      <Typography variant="h6" fontWeight={700}>
                        {fmtCurrency(performanceData.fundMetrics.totalCommitments, performanceData.fund.currency)}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        Unfunded: {fmtCurrency(performanceData.fundMetrics.unfunded, performanceData.fund.currency)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Paid-In / Distributed</Typography>
                      <Typography variant="h6" fontWeight={700}>
                        {fmtCurrency(performanceData.fundMetrics.paidIn, performanceData.fund.currency)}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        Distributed: {fmtCurrency(performanceData.fundMetrics.distributed, performanceData.fund.currency)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Estimated NAV</Typography>
                      <Typography variant="h6" fontWeight={700} color="primary.main">
                        {fmtCurrency(performanceData.fundMetrics.estimatedNav, performanceData.fund.currency)}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        Unrealized: {fmtCurrency(performanceData.fundMetrics.portfolioUnrealized, performanceData.fund.currency)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Multiples &amp; IRR</Typography>
                      <Typography variant="h6" fontWeight={700}>
                        TVPI {fmtMultiple(performanceData.fundMetrics.tvpi)}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        DPI {fmtMultiple(performanceData.fundMetrics.dpi)} &bull; RVPI {fmtMultiple(performanceData.fundMetrics.rvpi)} &bull; IRR {fmtIrr(performanceData.fundMetrics.irr)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
              </Grid>

              <Card>
                <CardContent>
                  <Typography variant="h6" fontWeight={600} sx={{ mb: 2 }}>
                    Investor Performance Schedule
                  </Typography>
                  <TableContainer component={Paper} variant="outlined">
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>Investor</TableCell>
                          <TableCell>Class</TableCell>
                          <TableCell align="right">Commitment</TableCell>
                          <TableCell align="right">Ownership %</TableCell>
                          <TableCell align="right">Paid-In</TableCell>
                          <TableCell align="right">Distributed</TableCell>
                          <TableCell align="right">Ending NAV</TableCell>
                          <TableCell align="right">DPI</TableCell>
                          <TableCell align="right">TVPI</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {performanceData.investorSchedule.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={9} align="center" sx={{ color: 'text.secondary' }}>
                              No active commitments in this fund
                            </TableCell>
                          </TableRow>
                        ) : (
                          performanceData.investorSchedule.map((inv: any) => (
                            <TableRow key={inv.investorId} hover>
                              <TableCell sx={{ fontWeight: 500 }}>{inv.investorName}</TableCell>
                              <TableCell>{inv.investorClass}</TableCell>
                              <TableCell align="right">{fmtCurrency(inv.commitmentAmount, performanceData.fund.currency)}</TableCell>
                              <TableCell align="right">{Number(inv.ownershipPercentage).toFixed(2)}%</TableCell>
                              <TableCell align="right">{fmtCurrency(inv.paidIn, performanceData.fund.currency)}</TableCell>
                              <TableCell align="right">{fmtCurrency(inv.distributed, performanceData.fund.currency)}</TableCell>
                              <TableCell align="right" sx={{ fontWeight: 600 }}>
                                {fmtCurrency(inv.endingNav, performanceData.fund.currency)}
                              </TableCell>
                              <TableCell align="right">{fmtMultiple(inv.dpi)}</TableCell>
                              <TableCell align="right">{fmtMultiple(inv.tvpi)}</TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </TableContainer>
                </CardContent>
              </Card>
            </Box>
          )}

          {/* 2. CAPITAL ACCOUNT STATEMENTS TAB */}
          {tab === 'capital-accounts' && capitalAccountsData && (
            selectedInvestorId && selectedFundId ? (
              <CapitalAccountStatement
                fundId={Number(selectedFundId)}
                investorId={Number(selectedInvestorId)}
                startDate={startDate || undefined}
                endDate={endDate || undefined}
                statement={activeInvestorStatement}
                onBack={() => setSelectedInvestorId('')}
              />
            ) : (
              <Card>
                <CardContent>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                    <Typography variant="h6" fontWeight={600}>
                      Investor Capital Accounts &mdash; {capitalAccountsData.fund.name}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Total Fund NAV: {fmtCurrency(capitalAccountsData.totals.endingNav, capitalAccountsData.fund.currency)}
                    </Typography>
                  </Box>
                  <TableContainer component={Paper} variant="outlined">
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>Investor</TableCell>
                          <TableCell>Class</TableCell>
                          <TableCell align="right">Commitment</TableCell>
                          <TableCell align="right">Ownership</TableCell>
                          <TableCell align="right">Paid-In</TableCell>
                          <TableCell align="right">Distributions</TableCell>
                          <TableCell align="right">Ending NAV</TableCell>
                          <TableCell align="right">TVPI</TableCell>
                          <TableCell align="right">Actions</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {capitalAccountsData.statements.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={9} align="center" sx={{ color: 'text.secondary' }}>
                              No investors committed to this fund
                            </TableCell>
                          </TableRow>
                        ) : (
                          capitalAccountsData.statements.map((stmt) => (
                            <TableRow key={stmt.investor.id} hover>
                              <TableCell sx={{ fontWeight: 500 }}>{stmt.investor.name}</TableCell>
                              <TableCell>{stmt.investor.investorClass}</TableCell>
                              <TableCell align="right">{fmtCurrency(stmt.ownership.commitmentAmount, stmt.fund.currency)}</TableCell>
                              <TableCell align="right">{Number(stmt.ownership.ownershipPercentage).toFixed(2)}%</TableCell>
                              <TableCell align="right">{fmtCurrency(stmt.endingPosition.cumulativePaidIn, stmt.fund.currency)}</TableCell>
                              <TableCell align="right">{fmtCurrency(stmt.endingPosition.cumulativeDistributions, stmt.fund.currency)}</TableCell>
                              <TableCell align="right" sx={{ fontWeight: 600 }}>
                                {fmtCurrency(stmt.endingPosition.endingCapitalAccount, stmt.fund.currency)}
                              </TableCell>
                              <TableCell align="right">{fmtMultiple(stmt.metrics.tvpi)}</TableCell>
                              <TableCell align="right">
                                <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
                                  <Button
                                    size="small"
                                    variant="outlined"
                                    onClick={() => setSelectedInvestorId(String(stmt.investor.id))}
                                  >
                                    View Statement
                                  </Button>
                                  <Button
                                    size="small"
                                    variant="text"
                                    startIcon={<PdfIcon />}
                                    onClick={() => handleQuickPdf(stmt)}
                                  >
                                    PDF
                                  </Button>
                                </Box>
                              </TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </TableContainer>
                </CardContent>
              </Card>
            )
          )}

          {/* 3. CAPITAL ACTIVITIES TAB */}
          {tab === 'capital-activities' && activitiesData && (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <Grid container spacing={2}>
                <Grid size={{ xs: 12, sm: 4 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Total Activity Amount</Typography>
                      <Typography variant="h6" fontWeight={700}>
                        {fmtCurrency(activitiesData.summary.totalAmount, currentFundCurrency)}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        {activitiesData.summary.activityCount} events
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, sm: 4 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Total Paid / Settled</Typography>
                      <Typography variant="h6" fontWeight={700} color="success.main">
                        {fmtCurrency(activitiesData.summary.paidAmount, currentFundCurrency)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, sm: 4 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Total Outstanding</Typography>
                      <Typography variant="h6" fontWeight={700} color="warning.main">
                        {fmtCurrency(activitiesData.summary.outstandingAmount, currentFundCurrency)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
              </Grid>

              <Card>
                <CardContent>
                  <TableContainer component={Paper} variant="outlined">
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>Event #</TableCell>
                          <TableCell>Fund</TableCell>
                          <TableCell>Type</TableCell>
                          <TableCell>Date</TableCell>
                          <TableCell>Description</TableCell>
                          <TableCell>Status</TableCell>
                          <TableCell align="right">Total</TableCell>
                          <TableCell align="right">Paid</TableCell>
                          <TableCell align="right">Outstanding</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {activitiesData.activities.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={9} align="center" sx={{ color: 'text.secondary' }}>
                              No capital activities match the current filters
                            </TableCell>
                          </TableRow>
                        ) : (
                          activitiesData.activities.map((a: any) => (
                            <TableRow key={a.id} hover>
                              <TableCell sx={{ fontWeight: 500 }}>{a.eventNumber}</TableCell>
                              <TableCell>{a.fundName}</TableCell>
                              <TableCell>{a.eventType.replace('_', ' ')}</TableCell>
                              <TableCell>{a.eventDate}</TableCell>
                              <TableCell>{a.description}</TableCell>
                              <TableCell>
                                <Chip size="small" label={a.status} color={a.status === 'completed' ? 'success' : a.status === 'approved' ? 'info' : 'default'} />
                              </TableCell>
                              <TableCell align="right">{fmtCurrency(a.totalAmount, a.currency)}</TableCell>
                              <TableCell align="right">{fmtCurrency(a.paidAmount, a.currency)}</TableCell>
                              <TableCell align="right">{fmtCurrency(a.outstandingAmount, a.currency)}</TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </TableContainer>
                </CardContent>
              </Card>
            </Box>
          )}

          {/* 4. COMMITMENTS TAB */}
          {tab === 'commitments' && commitmentsData && (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <Grid container spacing={2}>
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Total Commitments</Typography>
                      <Typography variant="h6" fontWeight={700}>
                        {fmtCurrency(commitmentsData.summary.totalCommitments, currentFundCurrency)}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        {commitmentsData.summary.commitmentCount} commitments
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Total Paid-In</Typography>
                      <Typography variant="h6" fontWeight={700}>
                        {fmtCurrency(commitmentsData.summary.totalPaidIn, currentFundCurrency)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Total Unfunded</Typography>
                      <Typography variant="h6" fontWeight={700}>
                        {fmtCurrency(commitmentsData.summary.totalUnfunded, currentFundCurrency)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Total Distributed</Typography>
                      <Typography variant="h6" fontWeight={700}>
                        {fmtCurrency(commitmentsData.summary.totalDistributed, currentFundCurrency)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
              </Grid>

              <Card>
                <CardContent>
                  <TableContainer component={Paper} variant="outlined">
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>Fund</TableCell>
                          <TableCell>Investor</TableCell>
                          <TableCell>Class</TableCell>
                          <TableCell>Status</TableCell>
                          <TableCell align="right">Commitment</TableCell>
                          <TableCell align="right">Ownership</TableCell>
                          <TableCell align="right">Paid-In</TableCell>
                          <TableCell align="right">Unfunded</TableCell>
                          <TableCell align="right">Distributed</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {commitmentsData.commitments.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={9} align="center" sx={{ color: 'text.secondary' }}>
                              No commitments found
                            </TableCell>
                          </TableRow>
                        ) : (
                          commitmentsData.commitments.map((c: any) => (
                            <TableRow key={c.id} hover>
                              <TableCell>{c.fundName}</TableCell>
                              <TableCell sx={{ fontWeight: 500 }}>{c.investorName}</TableCell>
                              <TableCell>{c.investorClass}</TableCell>
                              <TableCell>
                                <Chip size="small" label={c.status} color={c.status === 'active' ? 'success' : 'default'} />
                              </TableCell>
                              <TableCell align="right">{fmtCurrency(c.commitmentAmount, currentFundCurrency)}</TableCell>
                              <TableCell align="right">{Number(c.ownershipPercentage).toFixed(2)}%</TableCell>
                              <TableCell align="right">{fmtCurrency(c.paidIn, currentFundCurrency)}</TableCell>
                              <TableCell align="right">{fmtCurrency(c.unfundedCommitment, currentFundCurrency)}</TableCell>
                              <TableCell align="right">{fmtCurrency(c.distributed, currentFundCurrency)}</TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </TableContainer>
                </CardContent>
              </Card>
            </Box>
          )}

          {/* 5. FEE SCHEDULE TAB */}
          {tab === 'fees' && feesData && (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <Grid container spacing={2}>
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Total Gross Fees</Typography>
                      <Typography variant="h6" fontWeight={700}>
                        {fmtCurrency(feesData.summary.totalGrossFees, feesData.fund.currency)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Total Net Fees</Typography>
                      <Typography variant="h6" fontWeight={700}>
                        {fmtCurrency(feesData.summary.totalNetFees, feesData.fund.currency)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Paid Fees</Typography>
                      <Typography variant="h6" fontWeight={700} color="success.main">
                        {fmtCurrency(feesData.summary.totalPaidFees, feesData.fund.currency)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <Card>
                    <CardContent>
                      <Typography variant="caption" color="text.secondary">Outstanding Fees</Typography>
                      <Typography variant="h6" fontWeight={700} color="warning.main">
                        {fmtCurrency(feesData.summary.totalOutstandingFees, feesData.fund.currency)}
                      </Typography>
                    </CardContent>
                  </Card>
                </Grid>
              </Grid>

              <Card>
                <CardContent>
                  <Typography variant="h6" fontWeight={600} sx={{ mb: 1.5 }}>
                    Fee Calculations
                  </Typography>
                  <TableContainer component={Paper} variant="outlined">
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>Period</TableCell>
                          <TableCell>Type</TableCell>
                          <TableCell>Basis</TableCell>
                          <TableCell align="right">Basis Amount</TableCell>
                          <TableCell align="right">Rate</TableCell>
                          <TableCell align="right">Net Fee</TableCell>
                          <TableCell align="right">Paid</TableCell>
                          <TableCell>Status</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {feesData.calculations.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={8} align="center" sx={{ color: 'text.secondary' }}>
                              No fee calculations recorded for this fund
                            </TableCell>
                          </TableRow>
                        ) : (
                          feesData.calculations.map((f: any) => (
                            <TableRow key={f.id} hover>
                              <TableCell>{f.periodStartDate} to {f.periodEndDate}</TableCell>
                              <TableCell>{f.feeType}</TableCell>
                              <TableCell>{f.basis}</TableCell>
                              <TableCell align="right">{fmtCurrency(f.basisAmount, feesData.fund.currency)}</TableCell>
                              <TableCell align="right">{(Number(f.feeRate) * 100).toFixed(2)}%</TableCell>
                              <TableCell align="right" sx={{ fontWeight: 600 }}>
                                {fmtCurrency(f.netFeeAmount, feesData.fund.currency)}
                              </TableCell>
                              <TableCell align="right">{fmtCurrency(f.paidAmount, feesData.fund.currency)}</TableCell>
                              <TableCell>
                                <Chip size="small" label={f.status} color={f.status === 'paid' ? 'success' : f.status === 'billed' ? 'info' : 'default'} />
                              </TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </TableContainer>
                </CardContent>
              </Card>

              <Card>
                <CardContent>
                  <Typography variant="h6" fontWeight={600} sx={{ mb: 1.5 }}>
                    Investor Fee Charges ({feesData.investorCharges.length})
                  </Typography>
                  <TableContainer component={Paper} variant="outlined">
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>Investor</TableCell>
                          <TableCell>Period</TableCell>
                          <TableCell>Charge Date</TableCell>
                          <TableCell align="right">Charged</TableCell>
                          <TableCell align="right">Paid</TableCell>
                          <TableCell align="right">Remaining</TableCell>
                          <TableCell>Status</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {feesData.investorCharges.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={7} align="center" sx={{ color: 'text.secondary' }}>
                              No investor fee charges recorded
                            </TableCell>
                          </TableRow>
                        ) : (
                          feesData.investorCharges.map((ch: any) => (
                            <TableRow key={ch.chargeId} hover>
                              <TableCell sx={{ fontWeight: 500 }}>{ch.investorName}</TableCell>
                              <TableCell>{ch.periodStartDate} to {ch.periodEndDate}</TableCell>
                              <TableCell>{ch.chargeDate}</TableCell>
                              <TableCell align="right">{fmtCurrency(ch.chargeAmount, feesData.fund.currency)}</TableCell>
                              <TableCell align="right">{fmtCurrency(ch.paidAmount, feesData.fund.currency)}</TableCell>
                              <TableCell align="right">{fmtCurrency(ch.remainingAmount, feesData.fund.currency)}</TableCell>
                              <TableCell>
                                <Chip size="small" label={ch.status} color={ch.status === 'paid' ? 'success' : 'default'} />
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
          )}
        </>
      )}
    </Box>
  );
};

export default ReportsList;
