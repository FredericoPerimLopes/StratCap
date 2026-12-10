// The Commitments tab of a fund: who has committed what, with the dialogs that add and change a commitment.
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Alert, Box, Button, Chip, CircularProgress, IconButton, Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  Tooltip, Typography,
} from '@mui/material';
import { Add as AddIcon, Edit as EditIcon } from '@mui/icons-material';
import { formatDay } from '../CreditFacility/creditShared';
import { fractionToPercent } from '../../utils/rates';
import CommitmentDialog, { CommitmentWithTerms } from './CommitmentDialog';
import { StatusChip, money, total, useCanWrite, useCommitments } from './commitmentShared';

const sideLetterBadges = (row: CommitmentWithTerms): Array<{ label: string; color: 'secondary' | 'info' | 'warning' }> => {
  const badges: Array<{ label: string; color: 'secondary' | 'info' | 'warning' }> = [];
  const fo = row.feeOverrides;
  const sl = row.sideLetterTerms;
  if (fo?.feeWaived) {
    badges.push({ label: 'Fee waived', color: 'warning' });
  } else {
    if (fo?.managementFeeRate) badges.push({ label: `Fee ${fractionToPercent(fo.managementFeeRate)}%`, color: 'info' });
    if (fo?.postPeriodFeeRate) badges.push({ label: `Post-fee ${fractionToPercent(fo.postPeriodFeeRate)}%`, color: 'info' });
    if (fo?.feeDiscount && Number(fo.feeDiscount) > 0) {
      badges.push({ label: `${fractionToPercent(fo.feeDiscount)}% fee disc.`, color: 'info' });
    }
  }
  if (sl?.carriedInterestRate) badges.push({ label: `Carry ${fractionToPercent(sl.carriedInterestRate)}%`, color: 'secondary' });
  if (sl?.preferredReturnRate) badges.push({ label: `Pref ${fractionToPercent(sl.preferredReturnRate)}%`, color: 'secondary' });
  if (sl?.catchUpRate) badges.push({ label: `Catch-up ${fractionToPercent(sl.catchUpRate)}%`, color: 'secondary' });
  if (badges.length === 0 && sl?.notes) badges.push({ label: 'Side letter', color: 'secondary' });
  return badges;
};

interface Props {
  fund: { id: number; name: string; status: string; currency?: string; targetSize: string; hardCap?: string | null };
}

const FundCommitments: React.FC<Props> = ({ fund }) => {
  const { rows, error, reload } = useCommitments({ fundId: fund.id });
  const canWrite = useCanWrite();
  // undefined: no dialog. null: the add dialog. A row: the edit dialog for it.
  const [editing, setEditing] = useState<CommitmentWithTerms | null>();
  const cash = (value: string | number) => money(value, fund.currency);

  const sorted = [...(rows || [])].sort((a, b) => (a.investorEntity?.name || '').localeCompare(b.investorEntity?.name || ''));
  // A terminated commitment no longer counts towards the fund, so it stays out of the totals.
  const open = sorted.filter((row) => row.status !== 'terminated');
  const committed = total(open, 'commitmentAmount');
  const closed = fund.status === 'closed';

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 2, mb: 2 }}>
        <Box>
          <Typography variant="h6">Commitments</Typography>
          <Typography variant="body2" color="text.secondary">
            {`${cash(committed)} committed against a target of ${cash(fund.targetSize)}`}
            {fund.hardCap ? ` and a hard cap of ${cash(fund.hardCap)} (${cash(Math.max(Number(fund.hardCap) - committed, 0))} still open)` : ''}
          </Typography>
        </Box>
        {canWrite && (
          <Tooltip title={closed ? 'This fund is closed and takes no new commitments' : ''}>
            <span>
              <Button variant="contained" startIcon={<AddIcon />} disabled={closed} onClick={() => setEditing(null)}>
                Add commitment
              </Button>
            </span>
          </Tooltip>
        )}
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {!rows && !error && (
        <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
          <CircularProgress size={32} />
        </Box>
      )}

      {rows && rows.length === 0 && (
        <Alert severity="info">
          No investor has committed to this fund yet.{canWrite && !closed ? ' Use Add commitment to record the first one.' : ''}
        </Alert>
      )}

      {rows && rows.length > 0 && (
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Investor</TableCell>
                <TableCell>Class</TableCell>
                <TableCell>Committed on</TableCell>
                <TableCell align="right">Commitment</TableCell>
                <TableCell align="right">Called</TableCell>
                <TableCell align="right">Paid in</TableCell>
                <TableCell align="right">Unfunded</TableCell>
                <TableCell>Status</TableCell>
                {canWrite && <TableCell align="right">Actions</TableCell>}
              </TableRow>
            </TableHead>
            <TableBody>
              {sorted.map((rawRow) => {
                const row = rawRow as CommitmentWithTerms;
                const badges = sideLetterBadges(row);
                return (
                <TableRow key={row.id} hover sx={row.status === 'terminated' ? { opacity: 0.6 } : undefined}>
                  <TableCell>
                    <Link to={`/investors/${row.investorEntityId}`}>{row.investorEntity?.name || `Investor ${row.investorEntityId}`}</Link>
                    {badges.length > 0 && (
                      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
                        {badges.map((b) => (
                          <Tooltip key={b.label} title={row.sideLetterTerms?.notes || 'Side-letter / fee override'}>
                            <Chip label={b.label} size="small" color={b.color} variant="outlined" sx={{ height: 20, fontSize: '0.7rem' }} />
                          </Tooltip>
                        ))}
                      </Box>
                    )}
                  </TableCell>
                  <TableCell>{row.investorClass?.name || '-'}</TableCell>
                  <TableCell>{formatDay(row.commitmentDate)}</TableCell>
                  <TableCell align="right">{cash(row.commitmentAmount)}</TableCell>
                  <TableCell align="right">{cash(row.calledAmount)}</TableCell>
                  <TableCell align="right">{cash(row.capitalCalled)}</TableCell>
                  <TableCell align="right">{cash(row.unfundedCommitment)}</TableCell>
                  <TableCell><StatusChip status={row.status} /></TableCell>
                  {canWrite && (
                    <TableCell align="right">
                      <Tooltip title="Edit amount, status, or side letter">
                        <IconButton size="small" aria-label={`Edit commitment of ${row.investorEntity?.name}`} onClick={() => setEditing(row)}>
                          <EditIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </TableCell>
                  )}
                </TableRow>
                );
              })}
              <TableRow sx={{ '& td': { fontWeight: 'bold', borderBottom: 0 } }}>
                <TableCell colSpan={3}>
                  {`Total of ${open.length} open commitment${open.length === 1 ? '' : 's'}`}
                  {open.length < sorted.length ? ` (${sorted.length - open.length} terminated left out)` : ''}
                </TableCell>
                <TableCell align="right">{cash(committed)}</TableCell>
                <TableCell align="right">{cash(total(open, 'calledAmount'))}</TableCell>
                <TableCell align="right">{cash(total(open, 'capitalCalled'))}</TableCell>
                <TableCell align="right">{cash(total(open, 'unfundedCommitment'))}</TableCell>
                <TableCell colSpan={canWrite ? 2 : 1} />
              </TableRow>
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {editing !== undefined && (
        <CommitmentDialog
          fund={fund}
          commitment={editing || undefined}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            reload();
          }}
        />
      )}
    </Box>
  );
};

export default FundCommitments;
