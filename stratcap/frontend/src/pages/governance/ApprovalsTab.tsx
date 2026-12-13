import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  IconButton,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Refresh as RefreshIcon } from '@mui/icons-material';
import { ApprovalRequestView, governanceAPI } from '../../services/governanceApi';
import { apiErrorMessage } from '../../utils/apiData';
import RequestDetailDrawer from './RequestDetailDrawer';
import { actionLabel, formatAmount, formatDateTime, STATUS_COLORS } from './governanceFormat';

const STATUSES = ['', 'pending', 'executed', 'rejected', 'cancelled', 'expired', 'failed'];

const RequestTable: React.FC<{
  rows: ApprovalRequestView[];
  showMaker: boolean;
  empty: string;
  onOpen: (id: number) => void;
}> = ({ rows, showMaker, empty, onOpen }) => (
  <TableContainer>
    <Table size="small">
      <TableHead>
        <TableRow>
          <TableCell>#</TableCell>
          <TableCell>Action</TableCell>
          <TableCell>Summary</TableCell>
          <TableCell align="right">Amount</TableCell>
          {showMaker && <TableCell>Requested by</TableCell>}
          <TableCell>Status</TableCell>
          <TableCell>Approvals</TableCell>
          <TableCell>Expires</TableCell>
          <TableCell />
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.length === 0 ? (
          <TableRow>
            <TableCell colSpan={showMaker ? 9 : 8}>
              <Typography variant="body2" color="text.secondary">{empty}</Typography>
            </TableCell>
          </TableRow>
        ) : (
          rows.map((r) => (
            <TableRow key={r.id} hover>
              <TableCell>{r.id}</TableCell>
              <TableCell>{actionLabel(r.actionType)}</TableCell>
              <TableCell sx={{ maxWidth: 320 }}>{r.summary}</TableCell>
              <TableCell align="right">{formatAmount(r.amount)}</TableCell>
              {showMaker && <TableCell>{r.maker.name}</TableCell>}
              <TableCell><Chip size="small" label={r.status} color={STATUS_COLORS[r.status]} /></TableCell>
              <TableCell>{r.approvalsReceived}/{r.requiredApprovals}</TableCell>
              <TableCell>{formatDateTime(r.expiresAt)}</TableCell>
              <TableCell>
                <Button size="small" onClick={() => onOpen(r.id)}>
                  {r.canDecide ? 'Review' : 'Details'}
                </Button>
              </TableCell>
            </TableRow>
          ))
        )}
      </TableBody>
    </Table>
  </TableContainer>
);

const ApprovalsTab: React.FC = () => {
  const [inbox, setInbox] = useState<ApprovalRequestView[]>([]);
  const [mine, setMine] = useState<ApprovalRequestView[]>([]);
  const [mineTotal, setMineTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [inboxRows, mineRows] = await Promise.all([
        governanceAPI.inbox(),
        governanceAPI.mine({ status: status || undefined, page: page + 1, limit: rowsPerPage }),
      ]);
      setInbox(inboxRows);
      setMine(mineRows.data);
      setMineTotal(mineRows.pagination.total);
    } catch (e) {
      setError(apiErrorMessage(e, 'Failed to load approvals'));
    }
  }, [status, page, rowsPerPage]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <Stack spacing={2}>
      {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
      {message && <Alert severity="success" onClose={() => setMessage(null)}>{message}</Alert>}

      <Card>
        <CardContent>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
            <Typography variant="h6">Awaiting my approval ({inbox.length})</Typography>
            <Tooltip title="Refresh">
              <IconButton onClick={load} aria-label="Refresh approvals"><RefreshIcon /></IconButton>
            </Tooltip>
          </Stack>
          <RequestTable rows={inbox} showMaker empty="Nothing is waiting for you." onOpen={setOpenId} />
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
            <Typography variant="h6">My requests</Typography>
            <Box sx={{ minWidth: 180 }}>
              <TextField
                select
                size="small"
                fullWidth
                label="Status"
                value={status}
                onChange={(e) => { setStatus(e.target.value); setPage(0); }}
              >
                {STATUSES.map((s) => (
                  <MenuItem key={s || 'all'} value={s}>{s || 'All'}</MenuItem>
                ))}
              </TextField>
            </Box>
          </Stack>
          <RequestTable rows={mine} showMaker={false} empty="You have not submitted any approval requests." onOpen={setOpenId} />
          <TablePagination
            component="div"
            count={mineTotal}
            page={page}
            rowsPerPage={rowsPerPage}
            onPageChange={(_, p) => setPage(p)}
            onRowsPerPageChange={(e) => { setRowsPerPage(Number(e.target.value)); setPage(0); }}
            rowsPerPageOptions={[10, 25, 50]}
          />
        </CardContent>
      </Card>

      <RequestDetailDrawer
        requestId={openId}
        onClose={() => setOpenId(null)}
        onChanged={(msg) => { setMessage(msg); load(); }}
      />
    </Stack>
  );
};

export default ApprovalsTab;
