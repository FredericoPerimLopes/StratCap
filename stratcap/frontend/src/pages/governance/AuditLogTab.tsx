import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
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
import { Download as DownloadIcon, VerifiedUser as VerifyIcon } from '@mui/icons-material';
import { AuditFilters, auditAPI, AuditLogRow, ChainVerification } from '../../services/governanceApi';
import { apiErrorMessage } from '../../utils/apiData';
import { formatDateTime } from './governanceFormat';

const ACTIONS = ['', 'create', 'update', 'delete', 'approve', 'reject', 'view', 'export', 'login', 'logout', 'access_denied'];

const FILTER_FIELDS: Array<{ key: keyof AuditFilters; label: string; type?: string }> = [
  { key: 'startDate', label: 'From', type: 'date' },
  { key: 'endDate', label: 'To', type: 'date' },
  { key: 'userId', label: 'User id' },
  { key: 'entityType', label: 'Entity type' },
  { key: 'entityId', label: 'Entity id' },
  { key: 'fundId', label: 'Fund id' },
];

const ChainStatus: React.FC<{ result: ChainVerification | null; loading: boolean }> = ({ result, loading }) => {
  if (loading) return <Alert severity="info" icon={<CircularProgress size={18} />}>Verifying hash chain...</Alert>;
  if (!result) return null;
  if (!result.ok && result.firstBrokenLink) {
    const b = result.firstBrokenLink;
    return (
      <Alert severity="error">
        Chain broken at sequence {b.chainSeq}{b.auditLogId ? ` (audit log #${b.auditLogId})` : ''}: {b.detail}.{' '}
        {result.checkedRows} rows verified before the break.
      </Alert>
    );
  }
  return (
    <Alert severity="success">
      Chain intact: {result.checkedRows} rows verified
      {result.head ? `, head #${result.head.chainSeq} ${result.head.hash.slice(0, 16)}...` : ''}.
      {result.legacyUnchainedRows > 0 && ` ${result.legacyUnchainedRows} rows predate the chain and are not covered.`}
      {result.unchainedRowsAfterChainStart > 0 && ` Warning: ${result.unchainedRowsAfterChainStart} rows were written without a chain link.`}
    </Alert>
  );
};

const AuditLogTab: React.FC = () => {
  const [filters, setFilters] = useState<AuditFilters>({});
  const [applied, setApplied] = useState<AuditFilters>({});
  const [rows, setRows] = useState<AuditLogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [error, setError] = useState<string | null>(null);
  const [verification, setVerification] = useState<ChainVerification | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const result = await auditAPI.logs(applied, page + 1, rowsPerPage);
      setRows(result.data);
      setTotal(result.pagination.total);
    } catch (e) {
      setError(apiErrorMessage(e, 'Failed to load audit log'));
    }
  }, [applied, page, rowsPerPage]);

  useEffect(() => {
    load();
  }, [load]);

  const verify = async () => {
    setVerifying(true);
    try {
      setVerification(await auditAPI.verify());
    } catch (e) {
      setError(apiErrorMessage(e, 'Verification failed'));
    } finally {
      setVerifying(false);
    }
  };

  useEffect(() => {
    verify();
  }, []);

  const download = async (format: 'csv' | 'jsonl') => {
    setExporting(format);
    try {
      await auditAPI.exportFile(applied, format);
    } catch (e) {
      setError(apiErrorMessage(e, 'Export failed'));
    } finally {
      setExporting(null);
    }
  };

  return (
    <Stack spacing={2}>
      <Stack direction="row" spacing={1} alignItems="flex-start">
        <Box sx={{ flexGrow: 1 }}><ChainStatus result={verification} loading={verifying} /></Box>
        <Button startIcon={<VerifyIcon />} onClick={verify} disabled={verifying}>Verify chain</Button>
      </Stack>
      {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}

      <Card>
        <CardContent>
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} flexWrap="wrap" useFlexGap sx={{ mb: 2 }}>
            {FILTER_FIELDS.map((f) => (
              <TextField
                key={f.key}
                size="small"
                label={f.label}
                type={f.type ?? 'text'}
                value={filters[f.key] ?? ''}
                onChange={(e) => setFilters((prev) => ({ ...prev, [f.key]: e.target.value }))}
                InputLabelProps={f.type === 'date' ? { shrink: true } : undefined}
                sx={{ width: 150 }}
              />
            ))}
            <TextField
              select
              size="small"
              label="Action"
              value={filters.action ?? ''}
              onChange={(e) => setFilters((prev) => ({ ...prev, action: e.target.value }))}
              sx={{ width: 150 }}
            >
              {ACTIONS.map((a) => <MenuItem key={a || 'all'} value={a}>{a || 'All'}</MenuItem>)}
            </TextField>
            <Button variant="contained" onClick={() => { setApplied(filters); setPage(0); }}>Apply</Button>
            <Button onClick={() => { setFilters({}); setApplied({}); setPage(0); }}>Clear</Button>
            <Box sx={{ flexGrow: 1 }} />
            <Tooltip title="Export every row matching the applied filters, with hashes">
              <span>
                <Button startIcon={<DownloadIcon />} disabled={!!exporting} onClick={() => download('csv')}>CSV</Button>
                <Button startIcon={<DownloadIcon />} disabled={!!exporting} onClick={() => download('jsonl')}>JSONL</Button>
              </span>
            </Tooltip>
          </Stack>

          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Seq</TableCell>
                  <TableCell>Time</TableCell>
                  <TableCell>User</TableCell>
                  <TableCell>Action</TableCell>
                  <TableCell>Entity</TableCell>
                  <TableCell>Fund</TableCell>
                  <TableCell>Description</TableCell>
                  <TableCell>Hash</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8}><Typography variant="body2" color="text.secondary">No audit rows match.</Typography></TableCell>
                  </TableRow>
                ) : rows.map((r) => (
                  <TableRow key={r.id} hover>
                    <TableCell>{r.chainSeq ?? <Tooltip title="Written before the hash chain started"><span>legacy</span></Tooltip>}</TableCell>
                    <TableCell>{formatDateTime(r.timestamp)}</TableCell>
                    <TableCell>{r.user ? r.user.email : `#${r.userId}`}</TableCell>
                    <TableCell>{r.action}</TableCell>
                    <TableCell>{r.entityType} #{r.entityId}</TableCell>
                    <TableCell>{r.fundId ?? '—'}</TableCell>
                    <TableCell sx={{ maxWidth: 320, wordBreak: 'break-word' }}>{r.description}</TableCell>
                    <TableCell>
                      {r.hash ? (
                        <Tooltip title={`hash ${r.hash} / prev ${r.prevHash}`}>
                          <Typography variant="caption" sx={{ fontFamily: 'monospace' }}>{r.hash.slice(0, 10)}…</Typography>
                        </Tooltip>
                      ) : '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <TablePagination
            component="div"
            count={total}
            page={page}
            rowsPerPage={rowsPerPage}
            onPageChange={(_, p) => setPage(p)}
            onRowsPerPageChange={(e) => { setRowsPerPage(Number(e.target.value)); setPage(0); }}
            rowsPerPageOptions={[25, 50, 100, 200]}
          />
        </CardContent>
      </Card>
    </Stack>
  );
};

export default AuditLogTab;
