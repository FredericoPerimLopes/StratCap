import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  AlertTitle,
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
  Calculate as AccrueIcon,
  CalendarMonth as ScheduleIcon,
  Payments as RepayIcon,
  Refresh as RefreshIcon,
} from '@mui/icons-material';
import { fundAPI, privateCreditAPI } from '../../services/api';
import { apiErrorMessage, asList, asRecord, formatMoney } from '../../utils/apiData';
import { fundAssetClass, pct, prioritizeFunds } from '../../utils/strategy';
import {
  FundSelector,
  KpiCard,
  StrategyChips,
  describeBreach,
  kpiGridSx,
} from '../../components/MultiStrategy/StrategyWidgets';

const isCreditFund = (fund: any) => fundAssetClass(fund) === 'credit';

const todayIso = () => new Date().toISOString().split('T')[0];

const PrivateCreditPage: React.FC = () => {
  const [funds, setFunds] = useState<any[]>([]);
  const [fundsLoading, setFundsLoading] = useState(true);
  const [fundId, setFundId] = useState<number | null>(null);
  const [summary, setSummary] = useState<any | null>(null);
  const [loans, setLoans] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newLoan, setNewLoan] = useState({
    loanCode: '',
    borrowerName: '',
    facilityType: 'senior_secured',
    rateType: 'floating',
    commitmentAmount: '10000000',
    fundedPrincipal: '10000000',
    baseRate: '0.045',
    spread: '0.050',
    pikRate: '0.000',
    floorRate: '0.030',
    dayCountConvention: 'ACT/360',
    originationDate: todayIso(),
    maturityDate: '2030-12-31',
  });

  const [accrueLoan, setAccrueLoan] = useState<any | null>(null);
  const [accrueEndDate, setAccrueEndDate] = useState(todayIso());

  const [repayTarget, setRepayTarget] = useState<any | null>(null);
  const [repayForm, setRepayForm] = useState({ principalAmount: '0', interestAmount: '0', paymentDate: todayIso() });

  const [scheduleData, setScheduleData] = useState<any | null>(null);

  useEffect(() => {
    fundAPI
      .getAll({ limit: 100 })
      .then((res) => {
        const { sorted, defaultId } = prioritizeFunds(asList(res.data), isCreditFund);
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
    const [loansRes, summaryRes] = await Promise.allSettled([
      privateCreditAPI.getLoans({ fundId }),
      privateCreditAPI.getFundSummary(fundId),
    ]);
    if (loansRes.status === 'fulfilled') setLoans(asList(loansRes.value.data));
    else setError(apiErrorMessage(loansRes.reason, 'Failed to load loans'));
    if (summaryRes.status === 'fulfilled') setSummary(asRecord(summaryRes.value.data));
    else setSummary(null);
    setLoading(false);
  }, [fundId]);

  useEffect(() => {
    loadFundData();
  }, [loadFundData]);

  const fund = funds.find((f) => f.id === fundId) || null;
  const currency = fund?.currency || 'USD';
  const breaches: any[] = Array.isArray(summary?.covenantBreaches) ? summary.covenantBreaches : [];
  const money = (v: unknown) => (v === undefined || v === null ? '—' : formatMoney(v, currency, { compact: true }));

  const handleCreateLoan = async () => {
    if (!fundId) return;
    setError(null);
    setActionMsg(null);
    try {
      await privateCreditAPI.createLoan({ ...newLoan, fundId, currency });
      setCreateOpen(false);
      setActionMsg(`Created loan ${newLoan.loanCode}.`);
      setNewLoan((prev) => ({ ...prev, loanCode: '', borrowerName: '' }));
      await loadFundData();
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to create loan'));
    }
  };

  const handleAccrue = async () => {
    if (!accrueLoan) return;
    setError(null);
    setActionMsg(null);
    try {
      const res = await privateCreditAPI.accrueInterest(accrueLoan.id, { endDate: accrueEndDate });
      const data = asRecord<any>(res.data);
      setAccrueLoan(null);
      setActionMsg(
        `Accrued cash ${formatMoney(data?.accrual?.cashInterest || 0, currency)} + PIK ${formatMoney(data?.accrual?.pikInterest || 0, currency)} (GL entry #${data?.journalEntryId ?? 'posted'}).`
      );
      await loadFundData();
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to record accrual'));
    }
  };

  const handleRepay = async () => {
    if (!repayTarget) return;
    setError(null);
    setActionMsg(null);
    try {
      const res = await privateCreditAPI.repayLoan(repayTarget.id, repayForm);
      const data = asRecord<any>(res.data);
      setRepayTarget(null);
      setActionMsg(
        `Recorded repayment of ${formatMoney(data?.repayment?.totalCash || 0, currency)} (GL entry #${data?.journalEntryId ?? 'posted'}).`
      );
      await loadFundData();
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to record repayment'));
    }
  };

  const handleViewSchedule = async (loan: any) => {
    setError(null);
    try {
      const res = await privateCreditAPI.getSchedule(loan.id);
      setScheduleData(asRecord(res.data));
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to build amortization schedule'));
    }
  };

  return (
    <Box sx={{ p: 2 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 2, mb: 2 }}>
        <Box>
          <Typography variant="h4" component="h1" sx={{ fontWeight: 'bold' }}>
            Private Credit Operations
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Direct lending commitments, SOFR/floor cash &amp; PIK accruals, amortization schedules and covenant monitoring.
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
            isPreferred={isCreditFund}
            preferredLabel="Private Credit funds"
            loading={fundsLoading}
          />
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)} disabled={!fundId}>
            Add Loan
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

      {breaches.length > 0 && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          <AlertTitle>Covenant Breaches ({breaches.length})</AlertTitle>
          {breaches.map((b, i) => (
            <Typography key={i} variant="body2">
              {b.loanCode} ({b.borrowerName}): {Array.isArray(b.breaches) ? b.breaches.map(describeBreach).join('; ') : ''}
            </Typography>
          ))}
        </Alert>
      )}

      <Box sx={kpiGridSx}>
        <KpiCard label="Loans" value={summary?.loanCount ?? loans.length} loading={loading} />
        <KpiCard label="Total Commitment" value={money(summary?.totalCommitment)} loading={loading} />
        <KpiCard label="Funded Principal" value={money(summary?.totalFundedPrincipal)} loading={loading} />
        <KpiCard label="PIK Accrued" value={money(summary?.totalPikAccrued)} loading={loading} />
        <KpiCard label="Carrying Value" value={money(summary?.totalCarryingValue)} loading={loading} />
        <KpiCard label="WA All-In Yield" value={pct(summary?.weightedAverageAllInRate)} loading={loading} />
      </Box>

      <Card>
        <CardContent>
          <Typography variant="h6" gutterBottom>
            Loan Facility Book
          </Typography>
          {loans.length === 0 ? (
            <Typography color="text.secondary">No private credit loans for this fund yet.</Typography>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Code</TableCell>
                    <TableCell>Borrower</TableCell>
                    <TableCell>Type</TableCell>
                    <TableCell align="right">Funded</TableCell>
                    <TableCell align="right">PIK</TableCell>
                    <TableCell align="right">All-In Rate</TableCell>
                    <TableCell>Day Count</TableCell>
                    <TableCell>Maturity</TableCell>
                    <TableCell>Covenants</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell align="right">Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {loans.map((loan) => (
                    <TableRow key={loan.id} hover>
                      <TableCell sx={{ fontWeight: 600 }}>{loan.loanCode}</TableCell>
                      <TableCell>{loan.borrowerName}</TableCell>
                      <TableCell>{String(loan.facilityType || '').replace(/_/g, ' ')}</TableCell>
                      <TableCell align="right">{formatMoney(loan.fundedPrincipal, loan.currency || currency)}</TableCell>
                      <TableCell align="right">{formatMoney(loan.pikAccrued, loan.currency || currency)}</TableCell>
                      <TableCell align="right">{pct(loan.allInRate)}</TableCell>
                      <TableCell>{loan.dayCountConvention}</TableCell>
                      <TableCell>{loan.maturityDate}</TableCell>
                      <TableCell>
                        <Chip
                          size="small"
                          color={loan.covenantStatus?.compliant === false ? 'warning' : 'success'}
                          label={loan.covenantStatus?.compliant === false ? 'Breach' : 'Compliant'}
                        />
                      </TableCell>
                      <TableCell>
                        <Chip size="small" label={loan.status} variant="outlined" />
                      </TableCell>
                      <TableCell align="right">
                        <Stack direction="row" spacing={0.5} justifyContent="flex-end">
                          <Tooltip title="Accrue Interest to GL">
                            <IconButton
                              size="small"
                              onClick={() => {
                                setAccrueLoan(loan);
                                setAccrueEndDate(todayIso());
                              }}
                            >
                              <AccrueIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                          <Tooltip title="Record Repayment">
                            <IconButton
                              size="small"
                              onClick={() => {
                                setRepayTarget(loan);
                                setRepayForm({ principalAmount: '0', interestAmount: '0', paymentDate: todayIso() });
                              }}
                            >
                              <RepayIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                          <Tooltip title="Amortization Schedule">
                            <IconButton size="small" onClick={() => handleViewSchedule(loan)}>
                              <ScheduleIcon fontSize="small" />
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

      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>New Private Credit Facility</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 2, pt: 1 }}>
          <TextField
            label="Loan Code"
            size="small"
            value={newLoan.loanCode}
            onChange={(e) => setNewLoan({ ...newLoan, loanCode: e.target.value })}
            sx={{ mt: 1 }}
          />
          <TextField
            label="Borrower Name"
            size="small"
            value={newLoan.borrowerName}
            onChange={(e) => setNewLoan({ ...newLoan, borrowerName: e.target.value })}
          />
          <TextField
            select
            label="Facility Type"
            size="small"
            value={newLoan.facilityType}
            onChange={(e) => setNewLoan({ ...newLoan, facilityType: e.target.value })}
          >
            <MenuItem value="senior_secured">Senior Secured</MenuItem>
            <MenuItem value="unitranche">Unitranche</MenuItem>
            <MenuItem value="mezzanine">Mezzanine</MenuItem>
            <MenuItem value="first_lien">First Lien</MenuItem>
            <MenuItem value="second_lien">Second Lien</MenuItem>
            <MenuItem value="revolver">Revolver</MenuItem>
          </TextField>
          <Stack direction="row" spacing={2}>
            <TextField
              label="Commitment"
              type="number"
              size="small"
              fullWidth
              value={newLoan.commitmentAmount}
              onChange={(e) => setNewLoan({ ...newLoan, commitmentAmount: e.target.value })}
            />
            <TextField
              label="Funded Principal"
              type="number"
              size="small"
              fullWidth
              value={newLoan.fundedPrincipal}
              onChange={(e) => setNewLoan({ ...newLoan, fundedPrincipal: e.target.value })}
            />
          </Stack>
          <Stack direction="row" spacing={2}>
            <TextField
              label="Base Rate (e.g. 0.045)"
              size="small"
              fullWidth
              value={newLoan.baseRate}
              onChange={(e) => setNewLoan({ ...newLoan, baseRate: e.target.value })}
            />
            <TextField
              label="Spread (e.g. 0.0525)"
              size="small"
              fullWidth
              value={newLoan.spread}
              onChange={(e) => setNewLoan({ ...newLoan, spread: e.target.value })}
            />
            <TextField
              label="PIK Rate"
              size="small"
              fullWidth
              value={newLoan.pikRate}
              onChange={(e) => setNewLoan({ ...newLoan, pikRate: e.target.value })}
            />
          </Stack>
          <Stack direction="row" spacing={2}>
            <TextField
              label="Origination Date"
              type="date"
              size="small"
              fullWidth
              InputLabelProps={{ shrink: true }}
              value={newLoan.originationDate}
              onChange={(e) => setNewLoan({ ...newLoan, originationDate: e.target.value })}
            />
            <TextField
              label="Maturity Date"
              type="date"
              size="small"
              fullWidth
              InputLabelProps={{ shrink: true }}
              value={newLoan.maturityDate}
              onChange={(e) => setNewLoan({ ...newLoan, maturityDate: e.target.value })}
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCreateOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleCreateLoan} disabled={!newLoan.loanCode || !newLoan.borrowerName}>
            Create Loan
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(accrueLoan)} onClose={() => setAccrueLoan(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Record Interest Accrual</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {accrueLoan?.loanCode} — {accrueLoan?.borrowerName}
          </Typography>
          <TextField
            label="Accrual End Date"
            type="date"
            size="small"
            fullWidth
            InputLabelProps={{ shrink: true }}
            value={accrueEndDate}
            onChange={(e) => setAccrueEndDate(e.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAccrueLoan(null)}>Cancel</Button>
          <Button variant="contained" onClick={handleAccrue}>
            Post Accrual
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(repayTarget)} onClose={() => setRepayTarget(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Record Loan Repayment</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 2 }}>
          <Typography variant="body2" color="text.secondary">
            {repayTarget?.loanCode} — {repayTarget?.borrowerName}
          </Typography>
          <TextField
            label="Principal Amount"
            type="number"
            size="small"
            value={repayForm.principalAmount}
            onChange={(e) => setRepayForm({ ...repayForm, principalAmount: e.target.value })}
          />
          <TextField
            label="Cash Interest Amount"
            type="number"
            size="small"
            value={repayForm.interestAmount}
            onChange={(e) => setRepayForm({ ...repayForm, interestAmount: e.target.value })}
          />
          <TextField
            label="Payment Date"
            type="date"
            size="small"
            InputLabelProps={{ shrink: true }}
            value={repayForm.paymentDate}
            onChange={(e) => setRepayForm({ ...repayForm, paymentDate: e.target.value })}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRepayTarget(null)}>Cancel</Button>
          <Button variant="contained" onClick={handleRepay}>
            Record Repayment
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(scheduleData)} onClose={() => setScheduleData(null)} maxWidth="md" fullWidth>
        <DialogTitle>
          Amortization Schedule — {scheduleData?.loanCode} ({pct(scheduleData?.annualCashRate)})
        </DialogTitle>
        <DialogContent>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>#</TableCell>
                <TableCell>Payment Date</TableCell>
                <TableCell align="right">Beg. Balance</TableCell>
                <TableCell align="right">Principal</TableCell>
                <TableCell align="right">Interest</TableCell>
                <TableCell align="right">Total Payment</TableCell>
                <TableCell align="right">End. Balance</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {(scheduleData?.schedule || []).map((row: any) => (
                <TableRow key={row.period}>
                  <TableCell>{row.period}</TableCell>
                  <TableCell>{row.paymentDate}</TableCell>
                  <TableCell align="right">{formatMoney(row.beginningBalance, currency)}</TableCell>
                  <TableCell align="right">{formatMoney(row.scheduledPrincipal, currency)}</TableCell>
                  <TableCell align="right">{formatMoney(row.interest, currency)}</TableCell>
                  <TableCell align="right">{formatMoney(row.totalPayment, currency)}</TableCell>
                  <TableCell align="right">{formatMoney(row.endingBalance, currency)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setScheduleData(null)}>Close</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default PrivateCreditPage;
