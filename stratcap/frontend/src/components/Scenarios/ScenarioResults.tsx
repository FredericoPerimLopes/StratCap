import React, { useState } from 'react';
import {
  Alert, Box, Card, CardContent, Collapse, IconButton, Paper, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, Typography,
} from '@mui/material';
import { KeyboardArrowDown, KeyboardArrowRight } from '@mui/icons-material';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatDay, money, multiple, Period, rate, ratio, Result, Terms, timing } from './scenarioShared';

// Two series, told apart by hue: who received the distribution.
const LP_COLOR = '#257de0';
const GP_COLOR = '#f47230';
const TIER_LABELS = {
  return_of_capital: 'Return of capital',
  preferred_return: 'Preferred return',
  catch_up: 'GP catch-up',
  carry_split: 'Carry split',
};

const compact = (value: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 }).format(value);

const Figures: React.FC<{ items: [string, string, string?][] }> = ({ items }) => (
  <Box display="flex" flexWrap="wrap" gap={2} sx={{ mb: 3 }}>
    {items.map(([label, value, note]) => (
      <Card key={label} sx={{ flex: '1 1 170px' }}>
        <CardContent>
          <Typography variant="body2" color="textSecondary" gutterBottom>{label}</Typography>
          <Typography variant="h6">{value}</Typography>
          {note && <Typography variant="caption" color="textSecondary">{note}</Typography>}
        </CardContent>
      </Card>
    ))}
  </Box>
);

const PeriodRow: React.FC<{ period: Period }> = ({ period }) => {
  const [open, setOpen] = useState(false);
  const hasSteps = period.steps.length > 0;
  const showDeal = period.steps.some((s) => s.deal);
  return (
    <>
      <TableRow hover>
        <TableCell padding="checkbox">
          {hasSteps && (
            <IconButton size="small" aria-label={`How ${formatDay(period.date)} was calculated`} onClick={() => setOpen(!open)}>
              {open ? <KeyboardArrowDown /> : <KeyboardArrowRight />}
            </IconButton>
          )}
        </TableCell>
        <TableCell>{formatDay(period.date)}</TableCell>
        <TableCell align="right">{Number(period.contributions) ? money(period.contributions) : '-'}</TableCell>
        <TableCell align="right">{Number(period.distributions) ? money(period.distributions) : '-'}</TableCell>
        <TableCell align="right">{money(period.lp.returnOfCapital)}</TableCell>
        <TableCell align="right">{money(period.lp.preferredReturn)}</TableCell>
        <TableCell align="right">{money(period.lp.profitShare)}</TableCell>
        <TableCell align="right"><strong>{money(period.lp.total)}</strong></TableCell>
        <TableCell align="right">{money(period.gp.catchUp)}</TableCell>
        <TableCell align="right">{money(period.gp.carry)}</TableCell>
        <TableCell align="right"><strong>{money(period.gp.total)}</strong></TableCell>
      </TableRow>
      {hasSteps && (
        <TableRow>
          <TableCell colSpan={11} sx={{ py: 0, borderBottom: open ? undefined : 'none' }}>
            <Collapse in={open} unmountOnExit>
              <Table size="small" sx={{ my: 1 }}>
                <TableHead>
                  <TableRow>
                    {showDeal && <TableCell>Deal</TableCell>}
                    <TableCell>Step</TableCell>
                    <TableCell align="right">Amount</TableCell>
                    <TableCell align="right">LPs</TableCell>
                    <TableCell align="right">GP</TableCell>
                    <TableCell>How</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {period.steps.map((step, i) => (
                    <TableRow key={i}>
                      {showDeal && <TableCell>{step.deal}</TableCell>}
                      <TableCell>{TIER_LABELS[step.tier]}{step.hurdle > 0 ? ` (hurdle ${step.hurdle})` : ''}</TableCell>
                      <TableCell align="right">{money(step.amount)}</TableCell>
                      <TableCell align="right">{money(step.lp)}</TableCell>
                      <TableCell align="right">{money(step.gp)}</TableCell>
                      <TableCell sx={{ color: 'text.secondary' }}>{step.basis}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Collapse>
          </TableCell>
        </TableRow>
      )}
    </>
  );
};

const ScenarioResults: React.FC<{ terms: Terms; result: Result }> = ({ terms, result }) => {
  const { totals, metrics, milestones, ending, clawback } = result;
  const periods = result.periods ?? [];
  const distributions = periods
    .filter((p) => Number(p.distributions) > 0)
    .map((p) => ({ date: formatDay(p.date), LPs: Number(p.lp.total), GP: Number(p.gp.total) }));
  const unpaid = ending.unpaidPreferred.map(Number);

  if (periods.length === 0) {
    return <Alert severity="info">Add a contribution and a distribution to see who gets what, and when.</Alert>;
  }

  return (
    <Box>
      <Figures
        items={[
          ['To LPs', money(totals.lp), `${multiple(metrics.lpMultiple)} of ${money(totals.contributions)} contributed`],
          ['To the GP', money(totals.gp), `${ratio(metrics.gpShareOfProfit)} of ${money(totals.profit)} profit`],
          ['LP IRR after carry', ratio(metrics.lpIrr)],
          ...(clawback
            ? [['Clawback exposure', money(clawback.exposure), `Whole-fund carry would be ${money(clawback.wholeFundGp)}`] as [string, string, string]]
            : []),
        ]}
      />

      <Typography variant="h6" sx={{ mb: 1 }}>How long the waterfall takes</Typography>
      <Figures
        items={[
          ['Capital returned', timing(milestones.capitalReturned)],
          ...terms.hurdles.map((h, i): [string, string, string?] => [
            `${rate(h.rate)} hurdle cleared`,
            timing(milestones.hurdlesCleared[i]),
            !milestones.hurdlesCleared[i] && unpaid[i] > 0 ? `${money(unpaid[i])} still owed at ${formatDay(ending.asOf)}` : undefined,
          ]),
          ...(Number(terms.hurdles[0].catchUp) > 0
            ? [['GP caught up', timing(milestones.catchUpComplete)] as [string, string]]
            : []),
          ['First carry paid', timing(milestones.firstCarry)],
        ]}
      />
      {Number(ending.unreturnedCapital) > 0 && (
        <Alert severity="warning" sx={{ mb: 3 }}>
          {money(ending.unreturnedCapital)} of capital is still unreturned at {formatDay(ending.asOf)}, the last cash flow in this scenario.
        </Alert>
      )}

      {distributions.length > 0 && (
        <>
          <Typography variant="h6" sx={{ mb: 1 }}>Distributions to LPs and the GP</Typography>
          <Paper sx={{ p: 2, mb: 3, height: 320 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={distributions} barCategoryGap="30%">
                <CartesianGrid vertical={false} stroke="#e5e7eb" />
                <XAxis dataKey="date" tickLine={false} axisLine={{ stroke: '#d1d5db' }} tick={{ fill: '#666666', fontSize: 12 }} />
                <YAxis tickFormatter={compact} tickLine={false} axisLine={false} tick={{ fill: '#666666', fontSize: 12 }} width={64} />
                <Tooltip formatter={(value: number) => money(value)} cursor={{ fill: 'rgba(0, 0, 0, 0.04)' }} />
                <Legend />
                <Bar dataKey="LPs" stackId="who" fill={LP_COLOR} stroke="#ffffff" strokeWidth={2} maxBarSize={48} />
                <Bar dataKey="GP" stackId="who" fill={GP_COLOR} stroke="#ffffff" strokeWidth={2} radius={[4, 4, 0, 0]} maxBarSize={48} />
              </BarChart>
            </ResponsiveContainer>
          </Paper>
        </>
      )}

      <Typography variant="h6" sx={{ mb: 1 }}>Cash flows</Typography>
      <TableContainer component={Paper}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell />
              <TableCell>Date</TableCell>
              <TableCell align="right">Contributed</TableCell>
              <TableCell align="right">Distributed</TableCell>
              <TableCell align="right">LP capital</TableCell>
              <TableCell align="right">LP preferred</TableCell>
              <TableCell align="right">LP share</TableCell>
              <TableCell align="right">LP total</TableCell>
              <TableCell align="right">GP catch-up</TableCell>
              <TableCell align="right">GP carry</TableCell>
              <TableCell align="right">GP total</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {periods.map((period) => <PeriodRow key={period.date} period={period} />)}
            <TableRow>
              <TableCell />
              <TableCell><strong>Total</strong></TableCell>
              <TableCell align="right"><strong>{money(totals.contributions)}</strong></TableCell>
              <TableCell align="right"><strong>{money(totals.distributions)}</strong></TableCell>
              <TableCell align="right">{money(totals.returnOfCapital)}</TableCell>
              <TableCell align="right">{money(totals.preferredReturn)}</TableCell>
              <TableCell align="right">{money(totals.lpProfitShare)}</TableCell>
              <TableCell align="right"><strong>{money(totals.lp)}</strong></TableCell>
              <TableCell align="right">{money(totals.catchUp)}</TableCell>
              <TableCell align="right">{money(totals.carry)}</TableCell>
              <TableCell align="right"><strong>{money(totals.gp)}</strong></TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  );
};

export default ScenarioResults;
