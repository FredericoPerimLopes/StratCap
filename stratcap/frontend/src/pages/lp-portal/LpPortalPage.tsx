import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  CircularProgress,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Lock as LockIcon,
  Receipt as K1Icon,
  Refresh as RefreshIcon,
  Summarize as IlpaIcon,
  Visibility as PreviewIcon,
} from '@mui/icons-material';
import { LpPortalCommitment, LpPortalOverview, lpPortalAPI } from '../../services/api';
import { apiErrorMessage, formatDateShort, formatMoney, toNumber } from '../../utils/apiData';
import { pick } from '../../utils/strategy';
import { KpiCard } from '../../components/MultiStrategy/StrategyWidgets';
import { IlpaStatementDialog, K1PackageDialog } from './StatementDialogs';
import { CapitalNoticesTab, HedgePositionsTab, InvestorDocumentsTab } from './LpPortalTabs';
import { LP_PORTAL_EXTRA_TABS } from './lpPortalExtraTabs';
import { fundCurrency, fundName, hasValue, recordFrom, text } from './lpPortalUtils';

const kpiGrid = {
  display: 'grid',
  gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', md: 'repeat(3, 1fr)', lg: 'repeat(5, 1fr)' },
  gap: 2,
  mb: 3,
} as const;

interface DialogTarget {
  kind: 'ilpa' | 'k1';
  fundId: number;
  label: string;
  currency: string;
}

const commitmentFundId = (c: LpPortalCommitment) => Number(c.fundId ?? pick(c.fund, 'id'));

const LpPortalPage: React.FC = () => {
  const [selectedInvestorId, setSelectedInvestorId] = useState<number | undefined>(undefined);
  const [overview, setOverview] = useState<LpPortalOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState(0);
  const [dialog, setDialog] = useState<DialogTarget | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await lpPortalAPI.getOverview(selectedInvestorId);
      setOverview(recordFrom(res.data) as LpPortalOverview | null);
    } catch (err) {
      setOverview(null);
      setError(apiErrorMessage(err, 'Failed to load the LP portal'));
    } finally {
      setLoading(false);
    }
  }, [selectedInvestorId]);

  useEffect(() => {
    load();
  }, [load]);

  const investor = overview?.investor ?? null;
  const availableInvestors = Array.isArray(overview?.availableInvestors) ? overview.availableInvestors : [];
  const gpPreview = availableInvestors.length > 0;
  // GP preview scopes every call to the chosen LP; a locked LP lets the server scope from the session.
  const scopeId = selectedInvestorId ?? (gpPreview && investor ? investor.id : undefined);
  const summary = overview?.summary;
  const commitments = Array.isArray(overview?.commitments) ? overview.commitments : [];
  const transactions = Array.isArray(overview?.recentTransactions) ? overview.recentTransactions : [];
  const currency = text(pick(summary, 'currency') ?? (commitments[0] ? fundCurrency(commitments[0]) : undefined), 'USD');
  const money = (v: unknown) => (hasValue(v) ? formatMoney(v, currency) : '—');

  return (
    <Box sx={{ p: 2 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 2, mb: 2 }}>
        <Box>
          <Typography variant="h4" component="h1" sx={{ fontWeight: 'bold' }}>
            LP Portal
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Commitments, capital notices, hedge fund positions, ILPA statements, K-1s and documents for one limited partner.
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          {gpPreview ? (
            <>
              <Chip icon={<PreviewIcon />} label="GP preview" color="info" variant="outlined" />
              <FormControl size="small" sx={{ minWidth: 260 }}>
                <InputLabel id="lp-portal-investor-label">Limited Partner</InputLabel>
                <Select
                  labelId="lp-portal-investor-label"
                  label="Limited Partner"
                  value={scopeId !== undefined ? String(scopeId) : ''}
                  onChange={(e) => setSelectedInvestorId(e.target.value ? Number(e.target.value) : undefined)}
                >
                  {availableInvestors.map((inv) => (
                    <MenuItem key={inv.id} value={String(inv.id)}>
                      {inv.name}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </>
          ) : (
            investor && <Chip icon={<LockIcon />} label={`Signed in as ${investor.name}`} color="primary" />
          )}
          <Tooltip title="Refresh">
            <span>
              <IconButton onClick={load} disabled={loading} aria-label="Refresh LP portal">
                <RefreshIcon />
              </IconButton>
            </span>
          </Tooltip>
        </Box>
      </Box>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {!loading && !error && !investor && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {gpPreview ? 'Choose a limited partner to preview their portal.' : 'No investor is linked to this account yet.'}
        </Alert>
      )}

      <Box sx={kpiGrid}>
        <KpiCard
          label="Total Commitment"
          value={money(summary?.totalCommitment)}
          hint={summary ? `${summary.activeFundsCount ?? 0} active fund${summary.activeFundsCount === 1 ? '' : 's'}` : undefined}
          loading={loading}
        />
        <KpiCard
          label="Capital Called"
          value={money(summary?.totalCalled)}
          hint={summary && toNumber(summary.totalCommitment) > 0 ? `${((toNumber(summary.totalCalled) / toNumber(summary.totalCommitment)) * 100).toFixed(1)}% of commitment` : undefined}
          loading={loading}
        />
        <KpiCard label="Capital Returned" value={money(summary?.totalReturned)} loading={loading} />
        <KpiCard label="Unfunded Commitment" value={money(summary?.unfunded)} loading={loading} />
        <KpiCard label="Hedge Fund NAV" value={money(summary?.hedgeNav)} loading={loading} />
      </Box>

      {(investor || gpPreview) && (
        <Card>
          <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
            <Tabs value={tab} onChange={(_, v) => setTab(v)} variant="scrollable" aria-label="LP portal sections">
              <Tab label="Portfolio & ILPA / K-1 Statements" />
              <Tab label="Capital Notices" />
              <Tab label="Hedge Fund Positions & HWM" />
              <Tab label="Investor Documents" />
              {LP_PORTAL_EXTRA_TABS.map((t) => <Tab key={t.key} label={t.label} />)}
            </Tabs>
          </Box>
          <Box sx={{ p: 2 }}>
            {tab === 0 && (
              <Box>
                <Typography variant="h6" gutterBottom>Fund Commitments</Typography>
                <TableContainer component={Paper} variant="outlined" sx={{ mb: 3 }}>
                  <Table size="small" aria-label="Investor commitments">
                    <TableHead>
                      <TableRow>
                        <TableCell>Fund</TableCell>
                        <TableCell align="right">Commitment</TableCell>
                        <TableCell align="right">Called</TableCell>
                        <TableCell align="right">Returned</TableCell>
                        <TableCell align="right">Unfunded</TableCell>
                        <TableCell>Status</TableCell>
                        <TableCell align="right">Statements</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {loading ? (
                        <TableRow>
                          <TableCell colSpan={7} align="center" sx={{ py: 4 }}><CircularProgress size={28} /></TableCell>
                        </TableRow>
                      ) : commitments.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={7} align="center" sx={{ py: 4 }}>
                            <Typography color="text.secondary">No fund commitments for this investor.</Typography>
                          </TableCell>
                        </TableRow>
                      ) : (
                        commitments.map((c) => {
                          const cur = fundCurrency(c, currency);
                          const fid = commitmentFundId(c);
                          const label = fundName(c);
                          return (
                            <TableRow key={c.id} hover>
                              <TableCell>{label}</TableCell>
                              <TableCell align="right">{formatMoney(pick(c, 'commitmentAmount', 'amount'), cur)}</TableCell>
                              <TableCell align="right">{formatMoney(pick(c, 'capitalCalled', 'calledAmount', 'totalCalled'), cur)}</TableCell>
                              <TableCell align="right">{formatMoney(pick(c, 'capitalReturned', 'distributedAmount', 'totalReturned'), cur)}</TableCell>
                              <TableCell align="right">{formatMoney(pick(c, 'unfundedCommitment', 'unfundedAmount', 'unfunded'), cur)}</TableCell>
                              <TableCell>{text(c.status)}</TableCell>
                              <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                                <Button size="small" startIcon={<IlpaIcon />} disabled={!fid} onClick={() => setDialog({ kind: 'ilpa', fundId: fid, label, currency: cur })}>
                                  View ILPA Statement
                                </Button>
                                <Button size="small" color="secondary" startIcon={<K1Icon />} disabled={!fid} onClick={() => setDialog({ kind: 'k1', fundId: fid, label, currency: cur })}>
                                  Schedule K-1
                                </Button>
                              </TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </TableContainer>

                <Typography variant="h6" gutterBottom>Recent Transactions</Typography>
                <TableContainer component={Paper} variant="outlined">
                  <Table size="small" aria-label="Recent transactions">
                    <TableHead>
                      <TableRow>
                        <TableCell>Date</TableCell>
                        <TableCell>Fund</TableCell>
                        <TableCell>Type</TableCell>
                        <TableCell>Description</TableCell>
                        <TableCell align="right">Amount</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {!loading && transactions.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={5} align="center" sx={{ py: 3 }}>
                            <Typography color="text.secondary">No recent transactions.</Typography>
                          </TableCell>
                        </TableRow>
                      ) : (
                        transactions.map((t, i) => (
                          <TableRow key={text(t.id, String(i))} hover>
                            <TableCell>{formatDateShort(text(pick(t, 'transactionDate', 'date', 'createdAt'), '') || null)}</TableCell>
                            <TableCell>{fundName(t)}</TableCell>
                            <TableCell sx={{ textTransform: 'capitalize' }}>{text(pick(t, 'transactionType', 'type')).replace(/_/g, ' ')}</TableCell>
                            <TableCell>{text(pick(t, 'description'))}</TableCell>
                            <TableCell align="right">{formatMoney(pick(t, 'amount'), fundCurrency(t, currency))}</TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </TableContainer>
              </Box>
            )}
            {tab === 1 && <CapitalNoticesTab investorEntityId={scopeId} currency={currency} />}
            {tab === 2 && <HedgePositionsTab investorEntityId={scopeId} currency={currency} />}
            {tab === 3 && <InvestorDocumentsTab investorEntityId={scopeId} />}
            {tab >= 4 && LP_PORTAL_EXTRA_TABS[tab - 4]?.render({ investorEntityId: scopeId, currency })}
          </Box>
        </Card>
      )}

      <IlpaStatementDialog
        open={dialog?.kind === 'ilpa'}
        fundId={dialog?.fundId ?? null}
        fundLabel={dialog?.label ?? ''}
        currency={dialog?.currency ?? currency}
        investorEntityId={scopeId}
        onClose={() => setDialog(null)}
      />
      <K1PackageDialog
        open={dialog?.kind === 'k1'}
        fundId={dialog?.fundId ?? null}
        fundLabel={dialog?.label ?? ''}
        currency={dialog?.currency ?? currency}
        investorEntityId={scopeId}
        onClose={() => setDialog(null)}
      />
    </Box>
  );
};

export default LpPortalPage;
