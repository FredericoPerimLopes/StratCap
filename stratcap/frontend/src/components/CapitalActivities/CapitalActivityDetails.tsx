import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  ArrowBack as ArrowBackIcon,
  CheckCircle as ApproveIcon,
  Edit as EditIcon,
  MailOutline as DispatchIcon,
} from '@mui/icons-material';
import { capitalActivityAPI, reportAPI } from '../../services/api';
import { approvalPendingMessage } from '../../services/governanceApi';
import { apiErrorMessage, asList, asRecord, formatDateShort, formatMoney, toNumber } from '../../utils/apiData';
import { RootState } from '../../store/store';
import {
  DELIVERY_STATE_COLOR,
  DELIVERY_STATE_LABEL,
  DeliveryState,
  deliveryStateOf,
  isInFlight,
  notificationsAPI,
} from '../../services/notificationsApi';

const STATUS_COLOR: Record<string, 'default' | 'warning' | 'info' | 'success' | 'error'> = {
  draft: 'default',
  pending: 'warning',
  approved: 'info',
  completed: 'success',
  cancelled: 'error',
};

const TYPE_LABEL: Record<string, string> = {
  capital_call: 'Capital Call',
  distribution: 'Distribution',
  equalization: 'Equalization',
  reallocation: 'Reallocation',
};

const Stat: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
  <Box sx={{ flex: '1 1 180px' }}>
    <Typography variant="caption" color="text.secondary">
      {label}
    </Typography>
    <Typography variant="body1" fontWeight={600}>
      {value}
    </Typography>
  </Box>
);

const CapitalActivityDetails: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const activityId = Number(id);

  const [activity, setActivity] = useState<any>(null);
  const [allocations, setAllocations] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [notices, setNotices] = useState<any[]>([]);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const isAdmin = useSelector((state: RootState) => state.auth.user?.role) === 'admin';

  // Delivery state of this activity's queued notices (staff-only endpoint; ignore a 403).
  const loadNotices = useCallback(async () => {
    if (!activityId) return;
    try {
      const res = await reportAPI.getDispatchHistory({ entityType: 'capital_activity', entityId: activityId, limit: 200 });
      setNotices(asList(res.data));
    } catch {
      setNotices([]);
    }
  }, [activityId]);

  useEffect(() => {
    loadNotices();
  }, [loadNotices]);

  const noticesInFlight = notices.some((n) => isInFlight(n));
  useEffect(() => {
    if (!noticesInFlight) return undefined;
    const timer = setInterval(loadNotices, 5000);
    return () => clearInterval(timer);
  }, [noticesInFlight, loadNotices]);

  const handleRetryNotice = async (id: number) => {
    setRetryingId(id);
    setActionError(null);
    try {
      await notificationsAPI.retry(id);
      await loadNotices();
    } catch (err) {
      setActionError(apiErrorMessage(err, 'Failed to retry notice'));
    } finally {
      setRetryingId(null);
    }
  };

  const load = useCallback(async () => {
    if (!activityId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await capitalActivityAPI.getById(activityId);
      // The endpoint answers { activity, allocations }; tolerate a { data } wrapper too.
      const body: any = res.data;
      const payload = body?.activity ? body : asRecord<any>(body) || {};
      setActivity(payload.activity || payload);
      setAllocations(Array.isArray(payload.allocations) ? payload.allocations : []);
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to load capital activity'));
    } finally {
      setLoading(false);
    }
  }, [activityId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleApprove = async () => {
    setApproving(true);
    setActionError(null);
    setActionMessage(null);
    try {
      const response = await capitalActivityAPI.approve(activityId);
      setActionMessage(approvalPendingMessage(response) ?? 'Capital activity approved.');
      await load();
    } catch (err) {
      setActionError(apiErrorMessage(err, 'Failed to approve capital activity'));
    } finally {
      setApproving(false);
    }
  };

  const handleDispatchNotices = async () => {
    setDispatching(true);
    setActionError(null);
    setActionMessage(null);
    try {
      const res = await capitalActivityAPI.dispatchNotices(activityId);
      const data = asRecord<any>(res.data);
      const already = data?.alreadyQueued ? `, ${data.alreadyQueued} already queued or sent` : '';
      setActionMessage(
        `Queued ${data?.queued ?? data?.dispatched ?? 0} PDF notice(s) for delivery${already} (${data?.skipped ?? 0} skipped, ${data?.failed ?? 0} failed). Emails are sent in the background.`
      );
      await Promise.all([load(), loadNotices()]);
    } catch (err) {
      setActionError(apiErrorMessage(err, 'Failed to dispatch PDF notices'));
    } finally {
      setDispatching(false);
    }
  };

  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 400 }}>
        <CircularProgress />
      </Box>
    );
  }

  if (error || !activity) {
    return (
      <Box sx={{ p: 3 }}>
        <Alert severity="error">{error || 'Capital activity not found'}</Alert>
        <Button startIcon={<ArrowBackIcon />} onClick={() => navigate('/capital-activities')} sx={{ mt: 2 }}>
          Back to Capital Activities
        </Button>
      </Box>
    );
  }

  const currency = activity.currency || activity.fund?.currency || 'USD';
  const isCall = activity.eventType === 'capital_call';
  const canApprove = activity.status === 'draft' || activity.status === 'pending';
  const allocated = allocations.reduce(
    (sum, a) => sum + toNumber(isCall ? a.allocationAmount : a.totalDistribution),
    0
  );

  return (
    <Box sx={{ p: 3 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} spacing={2} sx={{ mb: 3 }}>
        <Box>
          <Button startIcon={<ArrowBackIcon />} onClick={() => navigate('/capital-activities')} sx={{ mb: 1 }}>
            Capital Activities
          </Button>
          <Typography variant="h4" fontWeight={700}>
            {activity.eventNumber}
          </Typography>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 1 }}>
            <Chip label={TYPE_LABEL[activity.eventType] || activity.eventType} size="small" variant="outlined" />
            <Chip label={activity.status} size="small" color={STATUS_COLOR[activity.status] || 'default'} />
            {activity.fund?.name && (
              <Typography variant="body2" color="text.secondary">
                {activity.fund.name}
              </Typography>
            )}
          </Stack>
        </Box>
        <Stack direction="row" spacing={1}>
          <Button variant="outlined" startIcon={<EditIcon />} onClick={() => navigate(`/capital-activities/${activityId}/edit`)}>
            Edit
          </Button>
          <Button
            variant="outlined"
            startIcon={<DispatchIcon />}
            disabled={dispatching}
            onClick={handleDispatchNotices}
          >
            {dispatching ? 'Queuing…' : 'Dispatch PDF Notices'}
          </Button>
          <Button
            variant="contained"
            color="success"
            startIcon={<ApproveIcon />}
            disabled={!canApprove || approving}
            onClick={handleApprove}
          >
            {approving ? 'Approving…' : canApprove ? 'Approve' : 'Approved'}
          </Button>
        </Stack>
      </Stack>

      {actionError && <Alert severity="error" sx={{ mb: 2 }}>{actionError}</Alert>}
      {actionMessage && <Alert severity="success" sx={{ mb: 2 }}>{actionMessage}</Alert>}

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="body1" sx={{ mb: 2 }}>
            {activity.description}
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
            <Stat label="Total Amount" value={formatMoney(activity.totalAmount, currency)} />
            {isCall && <Stat label="Base Amount" value={formatMoney(activity.baseAmount, currency)} />}
            {isCall && <Stat label="Fees" value={formatMoney(activity.feeAmount, currency)} />}
            {isCall && <Stat label="Expenses" value={formatMoney(activity.expenseAmount, currency)} />}
            <Stat label="Event Date" value={formatDateShort(activity.eventDate)} />
            {activity.dueDate && <Stat label="Due Date" value={formatDateShort(activity.dueDate)} />}
            {activity.approvedAt && <Stat label="Approved" value={formatDateShort(activity.approvedAt)} />}
          </Box>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
            <Typography variant="h6">Investor Allocations</Typography>
            <Typography variant="body2" color="text.secondary">
              {allocations.length} allocation{allocations.length === 1 ? '' : 's'} · {formatMoney(allocated, currency)} allocated
            </Typography>
          </Stack>
          {allocations.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              No allocations were generated. Allocations are created pro rata from the fund&apos;s active commitments.
            </Typography>
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Investor</TableCell>
                  <TableCell>Class</TableCell>
                  {isCall ? (
                    <>
                      <TableCell align="right">Allocation</TableCell>
                      <TableCell align="right">% of Commitment</TableCell>
                      <TableCell align="right">Paid</TableCell>
                    </>
                  ) : (
                    <>
                      <TableCell align="right">Return of Capital</TableCell>
                      <TableCell align="right">Gain</TableCell>
                      <TableCell align="right">Net Distribution</TableCell>
                    </>
                  )}
                  <TableCell align="right">% of Total</TableCell>
                  <TableCell>Status</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {allocations.map((a) => (
                  <TableRow key={a.id} hover>
                    <TableCell>
                      {a.investorEntity ? (
                        <Button size="small" onClick={() => navigate(`/investors/${a.investorEntity.id}`)}>
                          {a.investorEntity.name}
                        </Button>
                      ) : (
                        `Investor #${a.investorEntityId}`
                      )}
                    </TableCell>
                    <TableCell>{a.investorClass?.name || '—'}</TableCell>
                    {isCall ? (
                      <>
                        <TableCell align="right">{formatMoney(a.allocationAmount, currency)}</TableCell>
                        <TableCell align="right">{(toNumber(a.percentageOfCommitment) * 100).toFixed(2)}%</TableCell>
                        <TableCell align="right">{formatMoney(a.paidAmount, currency)}</TableCell>
                      </>
                    ) : (
                      <>
                        <TableCell align="right">{formatMoney(a.returnOfCapital, currency)}</TableCell>
                        <TableCell align="right">{formatMoney(a.gain, currency)}</TableCell>
                        <TableCell align="right">{formatMoney(a.netDistribution, currency)}</TableCell>
                      </>
                    )}
                    <TableCell align="right">{(toNumber(a.percentageOfTotal) * 100).toFixed(2)}%</TableCell>
                    <TableCell>
                      <Chip label={a.status} size="small" />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {notices.length > 0 && (
        <Card sx={{ mt: 3 }}>
          <CardContent>
            <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
              <Typography variant="h6">Notice Delivery</Typography>
              <Stack direction="row" spacing={1}>
                {(Object.entries(
                  notices.reduce<Record<string, number>>((acc, n) => {
                    const st = deliveryStateOf(n);
                    acc[st] = (acc[st] || 0) + 1;
                    return acc;
                  }, {})
                ) as Array<[DeliveryState, number]>).map(([st, count]) => (
                  <Chip key={st} size="small" variant="outlined" color={DELIVERY_STATE_COLOR[st]} label={`${DELIVERY_STATE_LABEL[st]}: ${count}`} />
                ))}
              </Stack>
            </Stack>
            <Table size="small" aria-label="Notice delivery">
              <TableHead>
                <TableRow>
                  <TableCell>Recipient</TableCell>
                  <TableCell>Queued</TableCell>
                  <TableCell>Sent</TableCell>
                  <TableCell>Status</TableCell>
                  <TableCell align="right">Attempts</TableCell>
                  {isAdmin && <TableCell align="right" />}
                </TableRow>
              </TableHead>
              <TableBody>
                {notices.map((n) => {
                  const st = deliveryStateOf(n);
                  return (
                    <TableRow key={n.id}>
                      <TableCell>{n.channel?.email || `ID #${n.recipientId}`}</TableCell>
                      <TableCell>{formatDateShort(n.createdAt)}</TableCell>
                      <TableCell>{n.sentAt ? formatDateShort(n.sentAt) : '—'}</TableCell>
                      <TableCell>
                        <Tooltip title={n.lastError || n.failureReason || ''}>
                          <Chip size="small" label={DELIVERY_STATE_LABEL[st]} color={DELIVERY_STATE_COLOR[st]} />
                        </Tooltip>
                      </TableCell>
                      <TableCell align="right">{n.attempts ?? '—'}{n.maxAttempts ? ` / ${n.maxAttempts}` : ''}</TableCell>
                      {isAdmin && (
                        <TableCell align="right">
                          {(st === 'failed' || st === 'dead_letter') && (
                            <Button size="small" disabled={retryingId === n.id} onClick={() => handleRetryNotice(n.id)}>
                              {retryingId === n.id ? 'Retrying…' : 'Retry'}
                            </Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </Box>
  );
};

export default CapitalActivityDetails;
