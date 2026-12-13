import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  FormControlLabel,
  MenuItem,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { fxRevaluationAPI, RevaluationPreview, RevaluationRun } from '../../services/fxFeedsApi';
import { apiErrorMessage, formatMoney } from '../../utils/apiData';
import FxRevaluationRunsTable from './FxRevaluationRunsTable';

/** Last day of the previous calendar month, the usual period end to revalue. */
const lastMonthEnd = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0)).toISOString().slice(0, 10);
};

interface Props {
  funds: { id: number; name: string; currency?: string }[];
  canWrite: boolean;
}

const FxRevaluationPanel: React.FC<Props> = ({ funds, canWrite }) => {
  const [fundId, setFundId] = useState<number | ''>('');
  const [periodEndDate, setPeriodEndDate] = useState(lastMonthEnd());
  const [autoReverse, setAutoReverse] = useState(true);
  const [preview, setPreview] = useState<RevaluationPreview | null>(null);
  const [runs, setRuns] = useState<RevaluationRun[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ severity: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setFundId((curr) => curr || funds[0]?.id || '');
  }, [funds]);

  const loadRuns = useCallback(async () => {
    if (!fundId) return;
    try {
      const res = await fxRevaluationAPI.listRuns({ fundId: Number(fundId) });
      setRuns(res.data.data);
    } catch (err) {
      setMessage({ severity: 'error', text: apiErrorMessage(err, 'Failed to load revaluation runs') });
    }
  }, [fundId]);

  useEffect(() => {
    setPreview(null);
    loadRuns();
  }, [loadRuns]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (err) {
      setMessage({ severity: 'error', text: apiErrorMessage(err, 'FX revaluation request failed') });
    } finally {
      setBusy(false);
    }
  };

  const handlePreview = () =>
    run(async () => {
      const res = await fxRevaluationAPI.preview({ fundId: Number(fundId), periodEndDate });
      setPreview(res.data.data);
    });

  const handlePost = () =>
    run(async () => {
      const res = await fxRevaluationAPI.post({ fundId: Number(fundId), periodEndDate, autoReverse });
      const posted = res.data.data;
      setMessage({
        severity: 'success',
        text: `Posted ${posted.journalEntry?.entryNumber}: net ${formatMoney(posted.netGainLoss, posted.functionalCurrency)}${
          posted.reversalDate ? `, auto-reverses on ${posted.reversalDate}` : ''
        }.`,
      });
      setPreview(null);
      await loadRuns();
    });

  const handleReverse = (target: RevaluationRun) => {
    const reason = window.prompt(`Reverse the ${target.periodEndDate} revaluation? Reason:`, 'Revaluation reversed');
    if (reason === null) return;
    run(async () => {
      const res = await fxRevaluationAPI.reverse(target.id, { reason });
      setMessage({ severity: 'success', text: `Reversed with ${res.data.data.reversalJournalEntry?.entryNumber}.` });
      await loadRuns();
    });
  };

  const ccy = preview?.functionalCurrency || 'USD';

  return (
    <Card sx={{ mb: 3 }}>
      <CardContent>
        <Typography variant="h6" gutterBottom>
          Period-end FX Revaluation
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Remeasures foreign-currency cash, receivables, payables and debt at the closing rate and posts the
          unrealized gain/loss to P&amp;L (4900 / 5900). Translation to a reporting currency (CTA 3200) is separate.
        </Typography>

        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} alignItems={{ md: 'center' }} sx={{ mb: 2 }}>
          <TextField
            select
            label="Fund"
            size="small"
            sx={{ minWidth: 260 }}
            value={fundId}
            onChange={(e) => setFundId(Number(e.target.value))}
          >
            {funds.map((f) => (
              <MenuItem key={f.id} value={f.id}>
                {f.name} ({f.currency || 'USD'})
              </MenuItem>
            ))}
          </TextField>
          <TextField
            label="Period end"
            type="date"
            size="small"
            InputLabelProps={{ shrink: true }}
            value={periodEndDate}
            onChange={(e) => {
              setPeriodEndDate(e.target.value);
              setPreview(null);
            }}
          />
          <Button variant="outlined" onClick={handlePreview} disabled={!fundId || !periodEndDate || busy}>
            Preview
          </Button>
          {canWrite && (
            <>
              <FormControlLabel
                control={<Switch checked={autoReverse} onChange={(e) => setAutoReverse(e.target.checked)} />}
                label="Auto-reverse next day"
              />
              <Button variant="contained" onClick={handlePost} disabled={!preview?.canPost || busy}>
                Post
              </Button>
            </>
          )}
        </Stack>

        {message && (
          <Alert severity={message.severity} sx={{ mb: 2 }} onClose={() => setMessage(null)}>
            {message.text}
          </Alert>
        )}

        {preview && (
          <Box sx={{ mb: 3 }}>
            {preview.missingPairs.length > 0 && (
              <Alert severity="error" sx={{ mb: 1 }}>
                Missing closing rate on or before {preview.periodEndDate}: {preview.missingPairs.join(', ')}
              </Alert>
            )}
            {preview.stalePairs.length > 0 && (
              <Alert severity="error" sx={{ mb: 1 }}>
                Stale closing rate (max {preview.maxRateAgeDays} days): {preview.stalePairs.join('; ')}
              </Alert>
            )}
            {preview.warnings.map((w) => (
              <Alert key={w} severity="warning" sx={{ mb: 1 }}>
                {w}
              </Alert>
            ))}
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Account</TableCell>
                    <TableCell>Ccy</TableCell>
                    <TableCell align="right">Foreign balance</TableCell>
                    <TableCell align="right">Carrying ({ccy})</TableCell>
                    <TableCell align="right">Closing rate</TableCell>
                    <TableCell>Rate source / date</TableCell>
                    <TableCell align="right">Remeasured ({ccy})</TableCell>
                    <TableCell align="right">Gain / (loss)</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {preview.lines.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={8} align="center">
                        No foreign-currency monetary balances at this date.
                      </TableCell>
                    </TableRow>
                  )}
                  {preview.lines.map((l) => (
                    <TableRow key={`${l.accountId}-${l.currency}`}>
                      <TableCell>
                        {l.accountNumber} — {l.accountName}
                      </TableCell>
                      <TableCell>{l.currency}</TableCell>
                      <TableCell align="right">{formatMoney(l.foreignBalance, l.currency)}</TableCell>
                      <TableCell align="right">{formatMoney(l.carryingAmount, ccy)}</TableCell>
                      <TableCell align="right">{l.closingRate ?? '—'}</TableCell>
                      <TableCell>
                        {l.status === 'missing_rate' ? (
                          <Chip size="small" color="error" label="missing" />
                        ) : (
                          <>
                            {l.rateSource} · {l.rateType} · {l.rateDate}
                            {l.status === 'stale_rate' && <Chip size="small" color="error" label="stale" sx={{ ml: 1 }} />}
                          </>
                        )}
                      </TableCell>
                      <TableCell align="right">{l.remeasuredAmount === null ? '—' : formatMoney(l.remeasuredAmount, ccy)}</TableCell>
                      <TableCell align="right" sx={{ color: Number(l.gainLoss) < 0 ? 'error.main' : 'success.main', fontWeight: 600 }}>
                        {l.gainLoss === null ? '—' : formatMoney(l.gainLoss, ccy)}
                      </TableCell>
                    </TableRow>
                  ))}
                  <TableRow>
                    <TableCell colSpan={7} align="right" sx={{ fontWeight: 600 }}>
                      Gain {formatMoney(preview.totalGain, ccy)} · Loss {formatMoney(preview.totalLoss, ccy)} · Net
                    </TableCell>
                    <TableCell align="right" sx={{ fontWeight: 700 }}>
                      {formatMoney(preview.netGainLoss, ccy)}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </TableContainer>
            <Typography variant="caption" color="text.secondary">
              {preview.roundingRule}
            </Typography>
          </Box>
        )}

        <Typography variant="subtitle2" gutterBottom>
          Run history
        </Typography>
        <FxRevaluationRunsTable runs={runs} canWrite={canWrite} busy={busy} onReverse={handleReverse} />
      </CardContent>
    </Card>
  );
};

export default FxRevaluationPanel;
