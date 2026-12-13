import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  Drawer,
  List,
  ListItem,
  ListItemText,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { ApprovalRequestView, governanceAPI } from '../../services/governanceApi';
import { apiErrorMessage } from '../../utils/apiData';
import { actionLabel, formatAmount, formatDateTime, STATUS_COLORS } from './governanceFormat';

interface Props {
  requestId: number | null;
  onClose: () => void;
  /** Called after approve / reject / cancel so lists can refresh. */
  onChanged: (message: string) => void;
}

const RequestDetailDrawer: React.FC<Props> = ({ requestId, onClose, onChanged }) => {
  const [request, setRequest] = useState<ApprovalRequestView | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState('');

  useEffect(() => {
    if (requestId === null) return;
    setLoading(true);
    setError(null);
    setComment('');
    governanceAPI
      .detail(requestId)
      .then(setRequest)
      .catch((e) => setError(apiErrorMessage(e, 'Failed to load approval request')))
      .finally(() => setLoading(false));
  }, [requestId]);

  const act = async (kind: 'approve' | 'reject' | 'cancel') => {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      const result = await governanceAPI[kind](request.id, comment || undefined);
      const status = result?.data?.status;
      setRequest(result?.data ?? request);
      if (kind === 'approve' && status === 'failed') {
        setError(`Approved, but execution failed: ${result.data.executionError}`);
        onChanged(`Request #${request.id} failed on execution`);
        return;
      }
      const verb = kind === 'approve' ? (status === 'executed' ? 'approved and executed' : 'approved') : kind === 'reject' ? 'rejected' : 'cancelled';
      onChanged(`Request #${request.id} ${verb}`);
    } catch (e) {
      setError(apiErrorMessage(e, `Failed to ${kind} request`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer anchor="right" open={requestId !== null} onClose={onClose} PaperProps={{ sx: { width: { xs: '100%', sm: 520 } } }}>
      <Box sx={{ p: 3 }}>
        {loading && <CircularProgress size={28} />}
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {request && !loading && (
          <Stack spacing={2}>
            <Stack direction="row" spacing={1} alignItems="center">
              <Typography variant="h6">Request #{request.id}</Typography>
              <Chip size="small" label={request.status} color={STATUS_COLORS[request.status]} />
            </Stack>
            <Typography variant="subtitle1">{actionLabel(request.actionType)}</Typography>
            <Typography variant="body2">{request.summary}</Typography>
            <Box>
              <Typography variant="body2"><strong>Amount:</strong> {formatAmount(request.amount)}</Typography>
              <Typography variant="body2"><strong>Target:</strong> {request.entityType} #{request.entityId}{request.fundId ? ` (fund ${request.fundId})` : ''}</Typography>
              <Typography variant="body2"><strong>Requested by:</strong> {request.maker.name} on {formatDateTime(request.createdAt)}</Typography>
              <Typography variant="body2"><strong>Approvals:</strong> {request.approvalsReceived} / {request.requiredApprovals} ({request.approverRoles.join(', ')})</Typography>
              <Typography variant="body2"><strong>Expires:</strong> {formatDateTime(request.expiresAt)}</Typography>
              {request.executedAt && <Typography variant="body2"><strong>Executed:</strong> {formatDateTime(request.executedAt)}</Typography>}
            </Box>
            {request.executionError && <Alert severity="error">Execution error: {request.executionError}</Alert>}

            <Divider />
            <Typography variant="subtitle2">Payload (sensitive fields masked)</Typography>
            <Box component="pre" sx={{ m: 0, p: 1.5, bgcolor: 'grey.100', borderRadius: 1, fontSize: 12, overflowX: 'auto' }}>
              {JSON.stringify(request.payload ?? {}, null, 2)}
            </Box>
            <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
              Payload SHA-256: {request.payloadHash}
            </Typography>

            <Divider />
            <Typography variant="subtitle2">Decisions</Typography>
            {request.decisions.length === 0 ? (
              <Typography variant="body2" color="text.secondary">No decisions yet.</Typography>
            ) : (
              <List dense disablePadding>
                {request.decisions.map((d) => (
                  <ListItem key={`${d.userId}-${d.at}`} disableGutters>
                    <ListItemText
                      primary={`${d.user?.name ?? `User ${d.userId}`} (${d.role}) ${d.decision}`}
                      secondary={`${formatDateTime(d.at)}${d.comment ? ` - "${d.comment}"` : ''}`}
                    />
                  </ListItem>
                ))}
              </List>
            )}

            {(request.canDecide || request.canCancel) && (
              <>
                <Divider />
                <TextField
                  label="Comment"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  multiline
                  minRows={2}
                  inputProps={{ maxLength: 1000 }}
                />
                <Stack direction="row" spacing={1}>
                  {request.canDecide && (
                    <>
                      <Button variant="contained" color="success" disabled={busy} onClick={() => act('approve')}>Approve</Button>
                      <Button variant="outlined" color="error" disabled={busy} onClick={() => act('reject')}>Reject</Button>
                    </>
                  )}
                  {request.canCancel && (
                    <Button variant="text" disabled={busy} onClick={() => act('cancel')}>Cancel request</Button>
                  )}
                </Stack>
              </>
            )}
            <Button onClick={onClose}>Close</Button>
          </Stack>
        )}
      </Box>
    </Drawer>
  );
};

export default RequestDetailDrawer;
