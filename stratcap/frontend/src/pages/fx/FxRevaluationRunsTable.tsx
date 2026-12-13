import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
  Button,
  Chip,
  Link,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
} from '@mui/material';
import { RevaluationRun } from '../../services/fxFeedsApi';
import { formatMoney } from '../../utils/apiData';

const JournalLink: React.FC<{ entry?: RevaluationRun['journalEntry'] }> = ({ entry }) =>
  entry ? (
    <Link component={RouterLink} to={`/general-ledger/journal-entries/${entry.id}/edit`}>
      {entry.entryNumber}
    </Link>
  ) : (
    <>—</>
  );

interface Props {
  runs: RevaluationRun[];
  canWrite: boolean;
  busy: boolean;
  onReverse: (run: RevaluationRun) => void;
}

const FxRevaluationRunsTable: React.FC<Props> = ({ runs, canWrite, busy, onReverse }) => (
  <TableContainer>
    <Table size="small">
      <TableHead>
        <TableRow>
          <TableCell>Period end</TableCell>
          <TableCell>Status</TableCell>
          <TableCell align="right">Gain</TableCell>
          <TableCell align="right">Loss</TableCell>
          <TableCell align="right">Net</TableCell>
          <TableCell>Journal entry</TableCell>
          <TableCell>Reversal</TableCell>
          <TableCell />
        </TableRow>
      </TableHead>
      <TableBody>
        {runs.length === 0 && (
          <TableRow>
            <TableCell colSpan={8} align="center">
              No revaluation runs for this fund.
            </TableCell>
          </TableRow>
        )}
        {runs.map((run) => {
          const autoReversed = run.status === 'posted' && Boolean(run.reversalJournalEntry);
          return (
            <TableRow key={run.id}>
              <TableCell>{run.periodEndDate}</TableCell>
              <TableCell>
                <Chip
                  size="small"
                  label={autoReversed ? `posted · auto-reverses ${run.reversalDate}` : run.status}
                  color={run.status === 'posted' ? 'success' : 'default'}
                />
              </TableCell>
              <TableCell align="right">{formatMoney(run.totalGain, run.functionalCurrency)}</TableCell>
              <TableCell align="right">{formatMoney(run.totalLoss, run.functionalCurrency)}</TableCell>
              <TableCell align="right">{formatMoney(run.netGainLoss, run.functionalCurrency)}</TableCell>
              <TableCell>
                <JournalLink entry={run.journalEntry} />
              </TableCell>
              <TableCell>
                <JournalLink entry={run.reversalJournalEntry} />
                {run.reversalDate ? ` (${run.reversalDate})` : ''}
              </TableCell>
              <TableCell align="right">
                {canWrite && run.status === 'posted' && !autoReversed && (
                  <Button size="small" color="warning" disabled={busy} onClick={() => onReverse(run)}>
                    Reverse
                  </Button>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  </TableContainer>
);

export default FxRevaluationRunsTable;
