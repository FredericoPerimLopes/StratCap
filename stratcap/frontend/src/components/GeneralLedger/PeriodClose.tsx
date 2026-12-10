// Closing a month on a fund's books. Once closed, nothing can be posted to the fund dated on or
// before the month's last day until the month is reopened.
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, Paper, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { FundPicker, LedgerHeader, errorText, formatDay, ledgerApi, useCanWrite, useLedgerFund } from './ledgerShared';

interface Period { id: number; periodEnd: string; status: 'closed' | 'reopened'; closedAt: string; reopenedAt?: string | null }

const lastMonth = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
};

const PeriodClose: React.FC = () => {
  const canWrite = useCanWrite();
  const { funds, fundId, setFundId } = useLedgerFund(false);
  const [month, setMonth] = useState(lastMonth());
  const [state, setState] = useState<{ closedThrough: string | null; periods: Period[] }>({ closedThrough: null, periods: [] });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    if (!fundId) return;
    try {
      setState(await ledgerApi.periods(fundId));
    } catch (err) {
      setError(errorText(err));
    }
  }, [fundId]);
  useEffect(() => { setError(''); setNotice(''); load(); }, [load]);

  const act = async (work: () => Promise<string>) => {
    try {
      setError('');
      setNotice(await work());
      await load();
    } catch (err) {
      setNotice('');
      setError(errorText(err));
    }
  };

  const close = () => act(async () => {
    const result = await ledgerApi.closePeriod(fundId as number, month);
    const accruals = result.interestAccrualsPosted;
    return `Closed through ${formatDay(result.closedThrough)}.${accruals ? ` Interest was accrued on ${accruals} credit facilit${accruals === 1 ? 'y' : 'ies'} first.` : ''}`;
  });
  const reopen = (periodEnd: string) => act(async () => {
    await ledgerApi.reopenPeriod(fundId as number, periodEnd.slice(0, 7));
    return `Reopened ${periodEnd.slice(0, 7)}.`;
  });

  return (
    <Box>
      <LedgerHeader title="Period close" />
      <Paper variant="outlined" sx={{ p: 2, mb: 2, display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <FundPicker funds={funds} value={fundId} onChange={setFundId} />
        <TextField size="small" type="month" label="Month to close" name="month" value={month} onChange={(e) => setMonth(e.target.value)} InputLabelProps={{ shrink: true }} />
        {canWrite && <Button variant="contained" disabled={!fundId || !month} onClick={close}>Close month</Button>}
        <Typography variant="body2" sx={{ ml: 'auto' }} data-testid="closed-through">
          {state.closedThrough ? `Books closed through ${formatDay(state.closedThrough)}` : 'Every period is open'}
        </Typography>
      </Paper>

      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Closing a month stops every posting dated on or before its last day, including the automatic ones: a payment or approval dated in a
        closed month is refused until the month is reopened. Draft entries dated in the month must be posted or deleted first, and interest
        on the fund's credit facilities is accrued through the month end.
      </Typography>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }}>{notice}</Alert>}

      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Month</TableCell>
              <TableCell>Closed through</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Closed on</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {state.periods.map((period) => (
              <TableRow key={period.id}>
                <TableCell>{period.periodEnd.slice(0, 7)}</TableCell>
                <TableCell>{formatDay(period.periodEnd)}</TableCell>
                <TableCell><Chip size="small" label={period.status} color={period.status === 'closed' ? 'primary' : 'default'} /></TableCell>
                <TableCell>{formatDay(period.closedAt)}</TableCell>
                <TableCell align="right">
                  {canWrite && period.status === 'closed' && period.periodEnd === state.closedThrough && (
                    <Button size="small" onClick={() => reopen(period.periodEnd)}>Reopen</Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {!state.periods.length && (
              <TableRow><TableCell colSpan={5} align="center" sx={{ py: 4, color: 'text.secondary' }}>No month has been closed for this fund</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  );
};

export default PeriodClose;
