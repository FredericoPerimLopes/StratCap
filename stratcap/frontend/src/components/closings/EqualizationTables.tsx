// The true-up of a later close, call by call and investor by investor: a preview while the
// close is a draft, and what was recorded once it is finalized.
import React from 'react';
import { Link } from 'react-router-dom';
import { Alert, Box, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from '@mui/material';
import { Equalization } from '../../services/closesApi';
import { formatDay } from '../CreditFacility/creditShared';
import { StatusChip, money, rateAsPercent } from './closingShared';

const ROLE: Record<string, string> = { new: 'New at this close', increase: 'Increase at this close', existing: 'Already in the fund' };

const EqualizationTables: React.FC<{ equalization: Equalization; currency?: string }> = ({ equalization, currency }) => {
  const cash = (value: string | number) => money(value, currency);
  const draft = equalization.status === 'draft';
  const { activities } = equalization;
  const nothing = Number(equalization.catchUp) === 0 && Number(equalization.interest) === 0;

  return (
    <Box data-testid="equalization">
      <Typography variant="subtitle1" sx={{ fontWeight: 'bold', mt: 3 }}>
        {draft ? 'Equalization preview' : 'Equalization'}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        {`Commitments go from ${cash(equalization.totalCommitmentsBefore)} to ${cash(equalization.totalCommitmentsAfter)}. `}
        {nothing
          ? 'No capital was paid in before this close, so there is nothing to true up.'
          : `Catch-up contributions of ${cash(equalization.catchUp)} and equalization interest of ${cash(equalization.interest)} ` +
            `(${rateAsPercent(equalization.rate)}% a year, simple, from each call's date to ${formatDay(equalization.closingDate)}) ` +
            `${draft ? 'would be' : 'were'} called from the investors of this close and passed on to the investors already in the fund.`}
      </Typography>

      {activities && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {activities.call && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
              <Link to={`/capital-activities/${activities.call.id}`}>{`Equalization capital call ${activities.call.eventNumber}`}</Link>
              {cash(activities.call.totalAmount)}
              <StatusChip status={activities.call.status} />
            </Box>
          )}
          {activities.distribution && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Link to={`/capital-activities/${activities.distribution.id}`}>{`Equalization distribution ${activities.distribution.eventNumber}`}</Link>
              {cash(activities.distribution.totalAmount)}
              <StatusChip status={activities.distribution.status} />
            </Box>
          )}
          Each one is approved, paid and completed from Capital Activities like any other call or distribution.
        </Alert>
      )}

      {equalization.calls.length > 0 && (
        <TableContainer sx={{ mb: 2 }}>
          <Table size="small" aria-label="True-up by capital call">
            <TableHead>
              <TableRow>
                <TableCell>Earlier capital call</TableCell>
                <TableCell>Interest from</TableCell>
                <TableCell align="right">Days</TableCell>
                {draft && <TableCell align="right">Paid in on the call</TableCell>}
                <TableCell align="right">Catch-up</TableCell>
                <TableCell align="right">Interest</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {equalization.calls.map((call) => (
                <TableRow key={call.id}>
                  <TableCell><Link to={`/capital-activities/${call.id}`}>{call.eventNumber}</Link></TableCell>
                  <TableCell>{formatDay(call.interestFrom)}</TableCell>
                  <TableCell align="right">{call.days}</TableCell>
                  {draft && <TableCell align="right">{call.paidIn === null ? '-' : cash(call.paidIn)}</TableCell>}
                  <TableCell align="right">{cash(call.catchUp)}</TableCell>
                  <TableCell align="right">{cash(call.interest)}</TableCell>
                </TableRow>
              ))}
              <TableRow sx={{ '& td': { fontWeight: 'bold', borderBottom: 0 } }}>
                <TableCell colSpan={draft ? 4 : 3}>Total</TableCell>
                <TableCell align="right">{cash(equalization.catchUp)}</TableCell>
                <TableCell align="right">{cash(equalization.interest)}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {equalization.investors.length > 0 && (
        <TableContainer>
          <Table size="small" aria-label="True-up by investor">
            <TableHead>
              <TableRow>
                <TableCell>Investor</TableCell>
                <TableCell>In this close</TableCell>
                {draft && <TableCell align="right">Commitment after</TableCell>}
                {draft && <TableCell align="right">Paid in now</TableCell>}
                <TableCell align="right">Catch-up to pay</TableCell>
                <TableCell align="right">Interest to pay</TableCell>
                <TableCell align="right">Capital returned</TableCell>
                <TableCell align="right">Interest received</TableCell>
                {draft && <TableCell align="right">Paid in after</TableCell>}
                {draft && <TableCell align="right">Called after</TableCell>}
              </TableRow>
            </TableHead>
            <TableBody>
              {equalization.investors.map((row) => (
                <TableRow key={row.commitmentId}>
                  <TableCell>
                    <Link to={`/investors/${row.investorEntityId}`}>{row.investorName || `Investor ${row.investorEntityId}`}</Link>
                  </TableCell>
                  <TableCell>{ROLE[row.role]}</TableCell>
                  {draft && <TableCell align="right">{cash(row.commitmentAfter || 0)}</TableCell>}
                  {draft && <TableCell align="right">{cash(row.paidInBefore || 0)}</TableCell>}
                  <TableCell align="right">{cash(row.catchUp)}</TableCell>
                  <TableCell align="right">{cash(row.interestCharged)}</TableCell>
                  <TableCell align="right">{cash(row.refund)}</TableCell>
                  <TableCell align="right">{cash(row.interestReceived)}</TableCell>
                  {draft && <TableCell align="right">{cash(row.paidInAfter || 0)}</TableCell>}
                  {draft && <TableCell align="right">{`${Number(row.calledPercentAfter || 0).toFixed(4)}%`}</TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {draft && !nothing && (
        <Typography variant="caption" color="text.secondary">
          Interest is not capital: it does not count towards paid-in capital or reduce unfunded commitment.
        </Typography>
      )}
    </Box>
  );
};

export default EqualizationTables;
