import React from 'react';
import { Alert, Box, Card, CardContent, Grid, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { ReconSummary } from '../../services/treasuryApi';
import { formatMoney } from '../../utils/apiData';

const BUCKET_LABELS: Record<string, string> = {
  not_yet_due: 'Not yet due',
  '1_30': '1-30 days',
  '31_60': '31-60 days',
  '61_90': '61-90 days',
  over_90: 'Over 90 days',
};

const ReconSummaryPanel: React.FC<{ summary: ReconSummary; currency: string }> = ({ summary, currency }) => (
  <Box sx={{ mb: 2 }}>
    <Grid container spacing={2}>
      {(['matched', 'suggested', 'unmatched', 'ignored'] as const).map((s) => (
        <Grid size={{ xs: 6, md: 3 }} key={s}>
          <Card variant="outlined">
            <CardContent>
              <Typography variant="overline">{s}</Typography>
              <Typography variant="h5">{summary.lines[s].count}</Typography>
              <Typography variant="caption" color="text.secondary">
                in {formatMoney(summary.lines[s].credits, currency)} · out {formatMoney(summary.lines[s].debits, currency)}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
      ))}
    </Grid>
    {summary.statements.breaks.length > 0 && (
      <Alert severity="error" sx={{ mt: 2 }}>
        Statement balance breaks:{' '}
        {summary.statements.breaks.map((b) => `${b.statementIdentifier} (difference ${b.balanceDifference})`).join(', ')}
      </Alert>
    )}
    <Grid container spacing={2} sx={{ mt: 0 }}>
      <Grid size={{ xs: 12, md: 7 }}>
        <Card variant="outlined">
          <CardContent>
            <Typography variant="subtitle1">
              Capital call receivables · {formatMoney(summary.receivables.totalOutstanding, currency)} outstanding at {summary.receivables.asOf}
            </Typography>
            <Table size="small">
              <TableHead>
                <TableRow>
                  {Object.keys(BUCKET_LABELS).map((b) => <TableCell key={b} align="right">{BUCKET_LABELS[b]}</TableCell>)}
                </TableRow>
              </TableHead>
              <TableBody>
                <TableRow>
                  {Object.keys(BUCKET_LABELS).map((b) => (
                    <TableCell key={b} align="right">
                      {formatMoney(summary.receivables.buckets[b]?.amount, currency)}
                      <Typography variant="caption" display="block" color="text.secondary">{summary.receivables.buckets[b]?.count ?? 0} allocation(s)</Typography>
                    </TableCell>
                  ))}
                </TableRow>
              </TableBody>
            </Table>
            <Table size="small" sx={{ mt: 1 }}>
              <TableHead>
                <TableRow>
                  <TableCell>Call</TableCell>
                  <TableCell>Investor</TableCell>
                  <TableCell>Due</TableCell>
                  <TableCell align="right">Days late</TableCell>
                  <TableCell align="right">Outstanding</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {summary.receivables.items.slice(0, 15).map((r) => (
                  <TableRow key={r.allocationId}>
                    <TableCell>{r.eventNumber}</TableCell>
                    <TableCell>{r.investorName}</TableCell>
                    <TableCell>{r.dueDate || '-'}</TableCell>
                    <TableCell align="right">{r.daysPastDue}</TableCell>
                    <TableCell align="right">{formatMoney(r.outstanding, r.currency)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </Grid>
      <Grid size={{ xs: 12, md: 5 }}>
        <Card variant="outlined">
          <CardContent>
            <Typography variant="subtitle1">Unsettled payments · {summary.unsettledPayments.count}</Typography>
            {Object.entries(summary.unsettledPayments.byCurrency).map(([ccy, v]) => (
              <Typography key={ccy} variant="body2">{v.count} × {formatMoney(v.amount, ccy)}</Typography>
            ))}
            <Typography variant="subtitle1" sx={{ mt: 2 }}>Statements in period · {summary.statements.count}</Typography>
            <Typography variant="body2" color="text.secondary">
              {summary.statements.breaks.length} with a balance break, {summary.statements.notProvided} without balances to check
            </Typography>
          </CardContent>
        </Card>
      </Grid>
    </Grid>
  </Box>
);

export default ReconSummaryPanel;
