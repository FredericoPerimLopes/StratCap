// One capital call or distribution: what each investor owes or is owed, and where payments are recorded.
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Alert, Box, Button, Chip, LinearProgress, Paper, Table, TableBody, TableCell, TableContainer, TableHead,
  TableRow, Typography,
} from '@mui/material';
import { useSnackbar } from 'notistack';
import { Decimal } from 'decimal.js';
import { capitalActivityAPI } from '../../services/api';
import { useAppSelector } from '../../hooks/redux';
import { errorText, Figures, formatDay, money } from '../CreditFacility/creditShared';
import RecordPaymentDialog, { AllocationRow } from './RecordPaymentDialog';
import RecordHistory from '../admin/RecordHistory';
import { NoticeCell, NoticePdfButton, NoticeWarnings, ReminderButton, useActivityNotices } from '../Notices/ActivityNotices';

type ChipColor = 'success' | 'info' | 'warning' | 'error' | 'default';
const STATUS_COLORS: Record<string, ChipColor> = {
  paid: 'success', completed: 'success', approved: 'info', notified: 'info', partial: 'warning',
  pending: 'warning', defaulted: 'error', cancelled: 'error',
};
const statusChip = (value: string) => <Chip size="small" label={value} color={STATUS_COLORS[value] || 'default'} />;
const cash = (value: Decimal) => money(value.toFixed(2));
const ZERO = new Decimal(0);

// Nothing is owed on a waived call allocation or a cancelled distribution allocation.
const isVoid = (status: string) => status === 'waived' || status === 'cancelled';

const toRow = (a: any, isCall: boolean): AllocationRow => {
  const due = new Decimal((isCall ? a.allocationAmount : a.netDistribution) || 0);
  const paid = isCall ? new Decimal(a.paidAmount || 0) : a.status === 'paid' ? due : ZERO;
  return {
    id: a.id,
    investor: a.investorEntity?.name ?? `Investor ${a.investorEntityId}`,
    investorClass: a.investorClass?.name ?? '',
    due,
    paid,
    outstanding: isVoid(a.status) ? ZERO : Decimal.max(due.sub(paid), ZERO),
    status: a.status,
    lastPaid: isCall ? a.paidDate : a.paymentDate,
    notes: a.notes,
  };
};

const CapitalActivityDetails: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { enqueueSnackbar } = useSnackbar();
  const readOnly = useAppSelector((state) => state.auth.user?.role) === 'viewer';
  const [activity, setActivity] = useState<any>();
  const [rows, setRows] = useState<AllocationRow[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState<AllocationRow>();
  // The management fee inside each allocation's amount due, by allocation id.
  const [fees, setFees] = useState<Record<number, Decimal>>({});
  const canManageMail = ['admin', 'manager'].includes(useAppSelector((state) => state.auth.user?.role) ?? '');
  const mail = useActivityNotices(id, activity?.status);

  const reload = useCallback(async () => {
    try {
      // GET /capital-activities/:id answers { activity, allocations }, not { data }.
      const body: any = (await capitalActivityAPI.getById(Number(id))).data;
      setActivity(body.activity);
      setRows((body.allocations || []).map((a: any) => toRow(a, body.activity.eventType === 'capital_call')));
      setFees(Object.fromEntries((body.allocations || []).map((a: any) => [a.id, new Decimal(a.feeAmount || 0)])));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [id]);

  useEffect(() => {
    reload();
  }, [reload]);

  if (error) return <Alert severity="error">{error}</Alert>;
  if (!activity) return <LinearProgress />;

  const isCall = activity.eventType === 'capital_call';
  const isDistribution = activity.eventType === 'distribution';
  const payments = isCall ? 'payments' : 'payouts';
  const live = rows.filter((row) => !isVoid(row.status));
  const sum = (pick: (row: AllocationRow) => Decimal) => live.reduce((total, row) => total.add(pick(row)), ZERO);
  // The same test the server applies before it lets an activity complete.
  const unsettled = rows.filter((row) => row.status !== 'paid' && row.status !== 'waived').length;
  const approved = activity.status === 'approved';
  const hasFees = isCall && new Decimal(activity.feeAmount || 0).greaterThan(0);
  const feeOf = (row: AllocationRow) => fees[row.id] ?? ZERO;
  const canRecord = approved && !readOnly && (isCall || isDistribution);
  // A distribution allocation whose fees leave nothing to pay still has to be marked paid before completing.
  const isOpen = (row: AllocationRow) =>
    isCall ? row.outstanding.greaterThan(0) : row.status !== 'paid' && !isVoid(row.status);

  const run = async (action: () => Promise<{ data: any }>, done: string) => {
    setBusy(true);
    setNotice('');
    try {
      const { warnings = [] } = (await action()).data as { warnings?: string[] };
      enqueueSnackbar(done, { variant: 'success' });
      if (warnings.length) setNotice(warnings.join('. '));
      await reload();
    } catch (e) {
      setNotice(errorText(e));
    }
    setBusy(false);
  };

  const recorded = (message: string) => {
    setPaying(undefined);
    enqueueSnackbar(message, { variant: 'success' });
    reload();
  };

  let hint = '';
  if (activity.status === 'draft' || activity.status === 'pending') {
    hint = `Approve this ${isCall ? 'capital call' : 'distribution'} before recording ${payments}.`;
  } else if (approved && unsettled) {
    hint = `${unsettled} of ${rows.length} investor allocations are not paid yet. Record the ${payments} before completing.`;
  } else if (approved) {
    hint = 'Every investor allocation is settled. Complete the activity to close it.';
  }

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="flex-start" flexWrap="wrap" gap={2} sx={{ mb: 3 }}>
        <Box>
          <Typography variant="h4" component="h1">
            {activity.eventNumber} {statusChip(activity.status)}
          </Typography>
          <Typography color="textSecondary">
            {isCall ? 'Capital call' : isDistribution ? 'Distribution' : activity.eventType} · {activity.fund?.name} ·{' '}
            {formatDay(activity.eventDate)}
            {activity.dueDate && ` · due ${formatDay(activity.dueDate)}`}
          </Typography>
          <Typography>{activity.description}</Typography>
        </Box>
        <Box display="flex" gap={1}>
          <Button onClick={() => navigate('/capital-activities')}>Back</Button>
          {!readOnly && activity.status === 'draft' && (
            <>
              <Button onClick={() => navigate(`/capital-activities/${id}/edit`)}>Edit</Button>
              <Button
                variant="contained"
                disabled={busy}
                onClick={() => run(() => capitalActivityAPI.approve(activity.id), 'Approved')}
              >
                Approve
              </Button>
            </>
          )}
          {!readOnly && approved && isCall && (
            <ReminderButton
              activityId={activity.id}
              unpaid={rows.filter(isOpen).length}
              onDone={(message) => { setNotice(''); enqueueSnackbar(message, { variant: 'info', autoHideDuration: 10000 }); mail.reload(); }}
              onError={setNotice}
            />
          )}
          {!readOnly && approved && (
            <Button
              variant="contained"
              disabled={busy || unsettled > 0}
              onClick={() => run(() => capitalActivityAPI.complete(activity.id), 'Completed')}
            >
              Complete
            </Button>
          )}
        </Box>
      </Box>

      {notice && <Alert severity="warning" onClose={() => setNotice('')} sx={{ mb: 2 }}>{notice}</Alert>}
      {!notice && <NoticeWarnings notices={mail.notices} isCall={isCall} canManageMail={canManageMail} />}
      {hint && <Alert severity={approved && !unsettled ? 'success' : 'info'} sx={{ mb: 2 }}>{hint}</Alert>}
      {readOnly && approved && <Alert severity="info" sx={{ mb: 2 }}>Your account is read-only, so you cannot record {payments}.</Alert>}

      <Figures
        items={[
          [isCall ? 'Called' : 'To pay out', cash(sum((row) => row.due))],
          [isCall ? 'Received to date' : 'Paid out to date', cash(sum((row) => row.paid))],
          ['Outstanding', cash(sum((row) => row.outstanding))],
          ['Investors paid', `${live.filter((row) => row.status === 'paid').length} of ${live.length}`],
        ]}
      />

      {hasFees && (
        <Alert severity="info" sx={{ mb: 2 }}>
          This call includes {cash(new Decimal(activity.feeAmount))} of management fees billed from Fee Management.
          Each investor&apos;s amount due is its investment amount plus its share of the fee.
        </Alert>
      )}

      <Typography variant="h6" sx={{ mb: 1 }}>Investor allocations</Typography>
      <TableContainer component={Paper}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Investor</TableCell>
              {hasFees && <TableCell align="right">Investment</TableCell>}
              {hasFees && <TableCell align="right">Management fee</TableCell>}
              <TableCell align="right">{isCall ? 'Amount due' : 'Net payout'}</TableCell>
              <TableCell align="right">Paid to date</TableCell>
              <TableCell align="right">Outstanding</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Last payment</TableCell>
              <TableCell>Notes</TableCell>
              <TableCell>Notice</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={hasFees ? 11 : 9} align="center">No investor allocations</TableCell>
              </TableRow>
            )}
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  {row.investor}
                  {row.investorClass && (
                    <Typography variant="caption" color="textSecondary" display="block">{row.investorClass}</Typography>
                  )}
                </TableCell>
                {hasFees && <TableCell align="right">{cash(row.due.sub(feeOf(row)))}</TableCell>}
                {hasFees && <TableCell align="right">{cash(feeOf(row))}</TableCell>}
                <TableCell align="right">{cash(row.due)}</TableCell>
                <TableCell align="right">{cash(row.paid)}</TableCell>
                <TableCell align="right">{cash(row.outstanding)}</TableCell>
                <TableCell>{statusChip(row.status)}</TableCell>
                <TableCell>{row.paid.isZero() ? '-' : formatDay(row.lastPaid)}</TableCell>
                <TableCell sx={{ whiteSpace: 'pre-line' }}>{row.notes}</TableCell>
                <TableCell><NoticeCell entry={mail.forAllocation(row.id)} approved={activity.status !== 'draft' && activity.status !== 'pending'} /></TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                  {(isCall || isDistribution) && (
                    <NoticePdfButton
                      activityId={activity.id}
                      allocationId={row.id}
                      filename={`${activity.eventNumber} notice - ${row.investor}.pdf`}
                      onError={setNotice}
                    />
                  )}
                  {canRecord && isOpen(row) && (
                    <Button size="small" sx={{ whiteSpace: 'nowrap' }} onClick={() => setPaying(row)}>
                      {isCall ? 'Record payment' : 'Record payout'}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <Box sx={{ mt: 3 }}>
        <RecordHistory entityType="capital_activity" entityId={activity.id} refreshKey={`${activity.status}:${activity.updatedAt}`} />
      </Box>

      {paying && (
        <RecordPaymentDialog
          kind={isCall ? 'capital_call' : 'distribution'}
          row={paying}
          onClose={() => {
            // A refusal usually means the page was out of date, so show what the server has now.
            setPaying(undefined);
            reload();
          }}
          onDone={recorded}
        />
      )}
    </Box>
  );
};

export default CapitalActivityDetails;
