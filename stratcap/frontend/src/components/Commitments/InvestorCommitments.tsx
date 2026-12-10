// The commitments one investor holds, fund by fund. They are added and changed on the fund's Commitments tab.
import React from 'react';
import { Link } from 'react-router-dom';
import {
  Alert, Card, CardContent, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography,
} from '@mui/material';
import { StatusChip, money, useCommitments } from './commitmentShared';

const InvestorCommitments: React.FC<{ investorId: number }> = ({ investorId }) => {
  const { rows, error } = useCommitments({ investorEntityId: investorId });

  return (
    <Card sx={{ mt: 2 }}>
      <CardContent>
        <Typography variant="h6" sx={{ mb: 2 }}>Commitments</Typography>
        {error && <Alert severity="error">{error}</Alert>}
        {rows && rows.length === 0 && (
          <Alert severity="info">
            This investor has no commitments. Add one from the Commitments tab of a fund.
          </Alert>
        )}
        {rows && rows.length > 0 && (
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Fund</TableCell>
                  <TableCell>Class</TableCell>
                  <TableCell align="right">Commitment</TableCell>
                  <TableCell align="right">Called</TableCell>
                  <TableCell align="right">Paid in</TableCell>
                  <TableCell align="right">Unfunded</TableCell>
                  <TableCell>Status</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.map((row) => {
                  const cash = (value: string) => money(value, row.fund?.currency);
                  return (
                    <TableRow key={row.id} hover sx={row.status === 'terminated' ? { opacity: 0.6 } : undefined}>
                      <TableCell>
                        <Link to={`/funds/${row.fundId}`}>{row.fund?.name || `Fund ${row.fundId}`}</Link>
                      </TableCell>
                      <TableCell>{row.investorClass?.name || '-'}</TableCell>
                      <TableCell align="right">{cash(row.commitmentAmount)}</TableCell>
                      <TableCell align="right">{cash(row.calledAmount)}</TableCell>
                      <TableCell align="right">{cash(row.capitalCalled)}</TableCell>
                      <TableCell align="right">{cash(row.unfundedCommitment)}</TableCell>
                      <TableCell><StatusChip status={row.status} /></TableCell>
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

export default InvestorCommitments;
