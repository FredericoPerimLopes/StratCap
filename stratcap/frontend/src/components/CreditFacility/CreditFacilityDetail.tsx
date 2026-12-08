import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Alert, Box, Button, Chip, LinearProgress, Paper, Table, TableBody, TableCell, TableContainer, TableHead,
  TableRow, Typography,
} from '@mui/material';
import { useSnackbar } from 'notistack';
import api from '../../services/api';
import { formatPercentage } from '../../utils/formatters';
import ActionDialog, { Action } from './ActionDialog';
import { errorText, Figures, formatDay, money, today, useFacility } from './creditShared';

const STATUS_COLORS: Record<string, 'success' | 'info' | 'warning' | 'default'> = {
  funded: 'success', completed: 'success', approved: 'info', pending: 'warning',
};
const status = (value: string) => <Chip size="small" label={value} color={STATUS_COLORS[value] || 'default'} />;
const percent = (fraction?: string | null) => formatPercentage(Number(fraction || 0) * 100);

const History: React.FC<{ title: string; columns: string[]; rows: React.ReactNode[][] }> = ({ title, columns, rows }) => (
  <Box sx={{ mb: 3 }}>
    <Typography variant="h6" sx={{ mb: 1 }}>{title}</Typography>
    <TableContainer component={Paper}>
      <Table size="small">
        <TableHead>
          <TableRow>{columns.map((c) => <TableCell key={c}>{c}</TableCell>)}</TableRow>
        </TableHead>
        <TableBody>
          {rows.map((cells, row) => (
            <TableRow key={row}>{cells.map((cell, i) => <TableCell key={columns[i]}>{cell}</TableCell>)}</TableRow>
          ))}
          {rows.length === 0 && (
            <TableRow><TableCell colSpan={columns.length} align="center">None yet</TableCell></TableRow>
          )}
        </TableBody>
      </Table>
    </TableContainer>
  </Box>
);

const CreditFacilityDetail: React.FC = () => {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const { enqueueSnackbar } = useSnackbar();
  const { facility, position, error, reload } = useFacility(id);
  const [drawdowns, setDrawdowns] = useState<any[]>([]);
  const [paydowns, setPaydowns] = useState<any[]>([]);
  const [action, setAction] = useState<Action>();

  const loadHistory = useCallback(async () => {
    try {
      const [draws, pays] = await Promise.all([
        api.get(`/credit-facilities/${id}/drawdowns`),
        api.get(`/credit-facilities/${id}/paydowns`),
      ]);
      setDrawdowns(draws.data.data);
      setPaydowns(pays.data.data);
    } catch (e) {
      enqueueSnackbar(errorText(e), { variant: 'error' });
    }
  }, [id, enqueueSnackbar]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  if (error) return <Alert severity="error">{error}</Alert>;
  if (!facility || !position) return <LinearProgress />;

  const done = (message: string) => {
    setAction(undefined);
    enqueueSnackbar(message, { variant: 'success' });
    reload();
    loadHistory();
  };

  const approve = async (drawdownId: number) => {
    try {
      const response = await api.post(`/credit-facilities/drawdowns/${drawdownId}/approve`, {});
      done(response.data.message);
    } catch (e) {
      enqueueSnackbar(errorText(e), { variant: 'error' });
    }
  };

  const step = (label: string, onClick: () => void) => <Button key={label} size="small" onClick={onClick}>{label}</Button>;

  const drawdownSteps = (d: any) => {
    const url = `/credit-facilities/drawdowns/${d.id}`;
    const amount = money(d.drawdownAmount);
    const cancel = step('Cancel', () => setAction({ title: `Cancel the ${amount} drawdown?`, url: `${url}/cancel` }));
    if (d.status === 'pending') {
      return [
        step('Approve', () => approve(d.id)),
        step('Reject', () => setAction({
          title: `Reject the ${amount} drawdown`,
          url: `${url}/reject`,
          fields: [{ name: 'reason', label: 'Reason', required: true }],
        })),
        cancel,
      ];
    }
    if (d.status === 'approved') {
      return [
        step('Fund', () => setAction({
          title: `Fund the ${amount} drawdown`,
          url: `${url}/fund`,
          fields: [
            { name: 'fundingDate', label: 'Funding date', type: 'date', required: true, initial: today() },
            { name: 'fundingReference', label: 'Reference' },
          ],
        })),
        cancel,
      ];
    }
    return null;
  };

  const paydownSteps = (p: any) => {
    if (p.status !== 'pending') return null;
    const url = `/credit-facilities/paydowns/${p.id}`;
    const amount = money(p.paydownAmount);
    return [
      step('Process', () => setAction({
        title: `Process the ${amount} payment dated ${formatDay(p.paymentDate)}`,
        url: `${url}/process`,
        fields: [{ name: 'paymentReference', label: 'Reference' }],
      })),
      step('Cancel', () => setAction({ title: `Cancel the ${amount} payment?`, url: `${url}/cancel` })),
    ];
  };

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="flex-start" flexWrap="wrap" gap={2} sx={{ mb: 3 }}>
        <Box>
          <Typography variant="h4" component="h1">{facility.facilityName}</Typography>
          <Typography color="textSecondary">
            {facility.fund?.name} · {facility.lender} · {facility.facilityStatus} · {percent(facility.interestRate)} interest ·{' '}
            {percent(facility.commitmentFeeRate)} commitment fee · {formatDay(facility.effectiveDate)} to{' '}
            {formatDay(facility.maturityDate)}
          </Typography>
        </Box>
        <Box display="flex" gap={1}>
          <Button onClick={() => navigate('/credit-facilities')}>Back</Button>
          {facility.facilityStatus !== 'terminated' && (
            <Button onClick={() => navigate(`/credit-facilities/${id}/edit`)}>Edit</Button>
          )}
          <Button variant="outlined" onClick={() => navigate(`/credit-facilities/${id}/paydown`)}>Make Payment</Button>
          <Button
            variant="contained"
            disabled={facility.facilityStatus !== 'active'}
            onClick={() => navigate(`/credit-facilities/${id}/drawdown`)}
          >
            Request Drawdown
          </Button>
        </Box>
      </Box>

      <Figures
        items={[
          ['Commitment', money(position.totalCommitment)],
          ['Outstanding', money(position.outstandingBalance)],
          ['Available', money(position.availableAmount)],
          ['Interest due', money(position.interestDue)],
          ['Fees due', money(position.feesDue)],
          ['Total owed', money(position.totalOwed)],
        ]}
      />

      <History
        title="Drawdowns"
        columns={['Requested', 'Amount', 'Purpose', 'Status', 'Funded', '']}
        rows={drawdowns.map((d) => [
          formatDay(d.requestDate),
          money(d.drawdownAmount),
          d.rejectionReason ? `${d.purpose} (rejected: ${d.rejectionReason})` : d.purpose,
          status(d.status),
          formatDay(d.fundingDate),
          drawdownSteps(d),
        ])}
      />

      <History
        title="Payments"
        columns={['Payment date', 'Amount', 'Fees', 'Interest', 'Principal', 'Status', '']}
        rows={paydowns.map((p) => [
          formatDay(p.paymentDate),
          money(p.paydownAmount),
          money(p.feesAmount),
          money(p.interestAmount),
          money(p.principalAmount),
          status(p.status),
          paydownSteps(p),
        ])}
      />

      {(facility.upfrontFees?.length ?? 0) > 0 && (
        <History
          title="Upfront fees"
          columns={['Date', 'Charged on', 'Basis', 'Rate', 'Amount']}
          rows={facility.upfrontFees!.map((f) => [
            formatDay(f.date),
            f.reason === 'close' ? 'Commitment at close' : 'Commitment increase',
            money(f.basis),
            percent(f.rate),
            money(f.amount),
          ])}
        />
      )}

      {action && <ActionDialog action={action} onClose={() => setAction(undefined)} onDone={done} />}
    </Box>
  );
};

export default CreditFacilityDetail;
