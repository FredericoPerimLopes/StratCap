// The transfers an investor is a party to, in or out, with the steps that take a draft to completion.
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Alert, Box, Button, Card, CardContent, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography,
} from '@mui/material';
import { SwapHoriz as TransferIcon } from '@mui/icons-material';
import { Transfer, transferApi } from '../../services/closesApi';
import { useCanWrite } from '../Commitments/commitmentShared';
import { errorText, formatDay } from '../CreditFacility/creditShared';
import { StatusChip, money } from '../closings/closingShared';

interface Props {
  investorId: number;
  /** Called when a transfer completed, so the commitments shown beside this list can be read again. */
  onMoved?: () => void;
}

const InvestorTransfers: React.FC<Props> = ({ investorId, onMoved }) => {
  const canWrite = useCanWrite();
  const [rows, setRows] = useState<Transfer[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      setRows(await transferApi.list({ investorEntityId: investorId }));
    } catch (e) {
      setError(errorText(e));
    }
  }, [investorId]);

  useEffect(() => {
    reload();
  }, [reload]);

  const run = async (work: () => Promise<Transfer>) => {
    setBusy(true);
    setError('');
    try {
      const transfer = await work();
      if (transfer.status === 'completed') {
        onMoved?.();
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      reload();
    }
  };

  const complete = (transfer: Transfer) => {
    const text = `Complete the transfer of ${money(transfer.transferAmount, transfer.fund?.currency)} from ${transfer.transferor?.name} to ${transfer.transferee?.name}? ` +
      'The commitment, paid-in capital, distributions and unfunded commitment move now.';
    if (window.confirm(text)) {
      run(() => transferApi.complete(transfer.id));
    }
  };

  return (
    <Card sx={{ mt: 2 }} data-testid="investor-transfers">
      <CardContent>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
          <Typography variant="h6">Transfers</Typography>
          {canWrite && (
            <Button component={Link} to={`/investors/transfer/new?investorId=${investorId}`} variant="outlined" startIcon={<TransferIcon />}>
              Transfer a commitment
            </Button>
          )}
        </Box>
        {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}
        {rows && rows.length === 0 && (
          <Alert severity="info">No commitment has been transferred to or from this investor.</Alert>
        )}
        {rows && rows.length > 0 && (
          <TableContainer>
            <Table size="small" aria-label="Transfers">
              <TableHead>
                <TableRow>
                  <TableCell>Effective</TableCell>
                  <TableCell>Fund</TableCell>
                  <TableCell>Transfer</TableCell>
                  <TableCell align="right">Commitment</TableCell>
                  <TableCell align="right">Share of holding</TableCell>
                  <TableCell align="right">Paid in moved</TableCell>
                  <TableCell align="right">Distributions moved</TableCell>
                  <TableCell>Status</TableCell>
                  {canWrite && <TableCell align="right">Actions</TableCell>}
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.map((transfer) => {
                  const cash = (value: string | number) => money(value, transfer.fund?.currency);
                  const out = transfer.transferorId === investorId;
                  const other = out ? transfer.transferee : transfer.transferor;
                  const result = transfer.metadata?.result;
                  return (
                    <TableRow key={transfer.id} hover sx={transfer.status === 'cancelled' ? { opacity: 0.6 } : undefined}>
                      <TableCell>{formatDay(transfer.effectiveDate)}</TableCell>
                      <TableCell><Link to={`/funds/${transfer.fundId}`}>{transfer.fund?.name || `Fund ${transfer.fundId}`}</Link></TableCell>
                      <TableCell>
                        {out ? 'Out to ' : 'In from '}
                        {other ? <Link to={`/investors/${other.id}`}>{other.name}</Link> : 'another investor'}
                      </TableCell>
                      <TableCell align="right">{cash(transfer.transferAmount)}</TableCell>
                      <TableCell align="right">{`${(Number(transfer.transferPercentage) * 100).toFixed(2)}%`}</TableCell>
                      <TableCell align="right">{result ? cash(result.capitalCalled) : '-'}</TableCell>
                      <TableCell align="right">{result ? cash(result.capitalReturned) : '-'}</TableCell>
                      <TableCell><StatusChip status={transfer.status} /></TableCell>
                      {canWrite && (
                        <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                          {transfer.status === 'draft' && (
                            <Button size="small" disabled={busy} onClick={() => run(() => transferApi.approve(transfer.id))}>Approve</Button>
                          )}
                          {transfer.status === 'approved' && (
                            <Button size="small" disabled={busy} onClick={() => complete(transfer)}>Complete</Button>
                          )}
                          {(transfer.status === 'draft' || transfer.status === 'approved') && (
                            <Button size="small" color="error" disabled={busy} onClick={() => run(() => transferApi.cancel(transfer.id))}>Cancel</Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </CardContent>
    </Card>
  );
};

export default InvestorTransfers;
