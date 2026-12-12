import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Add as AddIcon, Delete as DeleteIcon } from '@mui/icons-material';
import { RedemptionBatchPayload, RedemptionBatchResult, hedgeFundAPI } from '../../services/api';
import { apiErrorMessage, asRecord, formatMoney, toNumber, todayISO } from '../../utils/apiData';
import { pct } from '../../utils/strategy';

interface NamedRecord {
  id: number;
  name?: string;
  code?: string;
  fundGatePct?: string | number | null;
  investorGatePct?: string | number | null;
}

interface RequestRow {
  key: number;
  investorEntityId: string;
  requestedAmount: string;
  waiveLockUp: boolean;
  waiveNotice: boolean;
}

interface Props {
  open: boolean;
  fundId: number;
  currency: string;
  shareClasses: NamedRecord[];
  investors: NamedRecord[];
  onClose: () => void;
  onProcessed: (result: RedemptionBatchResult) => void;
}

let rowKey = 0;
const newRow = (): RequestRow => ({ key: ++rowKey, investorEntityId: '', requestedAmount: '', waiveLockUp: false, waiveNotice: false });

/** Submit one dealing date's redemption requests together so the fund-level gate is applied pro rata. */
const BatchRedemptionDialog: React.FC<Props> = ({ open, fundId, currency, shareClasses, investors, onClose, onProcessed }) => {
  const [shareClassId, setShareClassId] = useState('');
  const [requestDate, setRequestDate] = useState(todayISO());
  const [settlementDate, setSettlementDate] = useState(todayISO());
  const [rows, setRows] = useState<RequestRow[]>([newRow()]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setShareClassId(shareClasses[0] ? String(shareClasses[0].id) : '');
    setRequestDate(todayISO());
    setSettlementDate(todayISO());
    setRows([newRow(), newRow()]);
    setError(null);
  }, [open, shareClasses]);

  const shareClass = shareClasses.find((c) => c.id === Number(shareClassId));
  const total = useMemo(() => rows.reduce((sum, r) => sum + toNumber(r.requestedAmount), 0), [rows]);

  const updateRow = (key: number, patch: Partial<RequestRow>) =>
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const submit = async () => {
    if (!shareClassId) return setError('Choose a share class');
    if (!settlementDate) return setError('Settlement / dealing date is required');
    if (requestDate && settlementDate < requestDate) return setError('Settlement date cannot be before the request date');
    const filled = rows.filter((r) => r.investorEntityId || r.requestedAmount.trim());
    if (filled.length === 0) return setError('Add at least one redemption request');
    const incomplete = filled.find((r) => !r.investorEntityId || !(toNumber(r.requestedAmount) > 0));
    if (incomplete) return setError('Every request needs an investor and an amount greater than zero');
    const ids = filled.map((r) => r.investorEntityId);
    if (new Set(ids).size !== ids.length) return setError('Each investor can appear only once per batch');

    const payload: RedemptionBatchPayload = {
      shareClassId: Number(shareClassId),
      settlementDate,
      requests: filled.map((r) => ({
        investorEntityId: Number(r.investorEntityId),
        requestedAmount: r.requestedAmount.trim(),
        ...(r.waiveLockUp ? { waiveLockUp: true } : {}),
        ...(r.waiveNotice ? { waiveNotice: true } : {}),
      })),
    };
    if (requestDate) payload.requestDate = requestDate;

    setBusy(true);
    setError(null);
    try {
      const res = await hedgeFundAPI.processRedemptionBatch(fundId, payload);
      onProcessed(asRecord<RedemptionBatchResult>(res.data) ?? {});
    } catch (err) {
      setError(apiErrorMessage(err, 'Batch redemption was rejected'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={() => !busy && onClose()} maxWidth="md" fullWidth>
      <DialogTitle>Process Batch Redemption Gate</DialogTitle>
      <DialogContent dividers>
        <DialogContentText sx={{ mb: 2 }}>
          Redemptions on the same dealing date are processed together. If they exceed the class fund-level gate, each request
          is cut back pro rata and the remainder is carried as gated.
        </DialogContentText>
        {error && (
          <Alert severity="error" sx={{ mb: 2 }} role="alert">
            <AlertTitle>Batch not processed</AlertTitle>
            {error}
          </Alert>
        )}
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, gap: 2, mb: 2 }}>
          <TextField select size="small" label="Share Class *" value={shareClassId} onChange={(e) => setShareClassId(e.target.value)}>
            {shareClasses.map((c) => (
              <MenuItem key={c.id} value={String(c.id)}>
                {c.name} ({c.code})
              </MenuItem>
            ))}
          </TextField>
          <TextField
            size="small"
            type="date"
            label="Request Date"
            InputLabelProps={{ shrink: true }}
            value={requestDate}
            onChange={(e) => setRequestDate(e.target.value)}
          />
          <TextField
            size="small"
            type="date"
            label="Settlement / Dealing Date *"
            InputLabelProps={{ shrink: true }}
            value={settlementDate}
            onChange={(e) => setSettlementDate(e.target.value)}
          />
        </Box>
        {shareClass && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {shareClass.code} gates: fund {shareClass.fundGatePct ? pct(shareClass.fundGatePct, 0) : 'none'} · investor{' '}
            {shareClass.investorGatePct ? pct(shareClass.investorGatePct, 0) : 'none'}
          </Typography>
        )}

        <Table size="small" aria-label="Redemption requests">
          <TableHead>
            <TableRow>
              <TableCell sx={{ width: '40%' }}>Investor</TableCell>
              <TableCell>Requested ({currency})</TableCell>
              <TableCell align="center">Waive Lock-Up</TableCell>
              <TableCell align="center">Waive Notice</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((r, i) => (
              <TableRow key={r.key}>
                <TableCell>
                  <TextField
                    select
                    fullWidth
                    size="small"
                    label={`Investor ${i + 1}`}
                    value={r.investorEntityId}
                    onChange={(e) => updateRow(r.key, { investorEntityId: e.target.value })}
                  >
                    {investors.length === 0 && (
                      <MenuItem value="" disabled>
                        No investors found
                      </MenuItem>
                    )}
                    {investors.map((inv) => (
                      <MenuItem key={inv.id} value={String(inv.id)}>
                        {inv.name || `Investor #${inv.id}`}
                      </MenuItem>
                    ))}
                  </TextField>
                </TableCell>
                <TableCell>
                  <TextField
                    fullWidth
                    size="small"
                    type="number"
                    label="Amount"
                    value={r.requestedAmount}
                    onChange={(e) => updateRow(r.key, { requestedAmount: e.target.value })}
                  />
                </TableCell>
                <TableCell align="center">
                  <Checkbox
                    checked={r.waiveLockUp}
                    onChange={(e) => updateRow(r.key, { waiveLockUp: e.target.checked })}
                    inputProps={{ 'aria-label': `Waive lock-up for request ${i + 1}` }}
                  />
                </TableCell>
                <TableCell align="center">
                  <Checkbox
                    checked={r.waiveNotice}
                    onChange={(e) => updateRow(r.key, { waiveNotice: e.target.checked })}
                    inputProps={{ 'aria-label': `Waive notice for request ${i + 1}` }}
                  />
                </TableCell>
                <TableCell align="right">
                  <Tooltip title="Remove request">
                    <span>
                      <IconButton
                        size="small"
                        aria-label={`Remove request ${i + 1}`}
                        onClick={() => setRows((prev) => prev.filter((x) => x.key !== r.key))}
                        disabled={rows.length === 1}
                      >
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mt: 1 }}>
          <Button size="small" startIcon={<AddIcon />} onClick={() => setRows((prev) => [...prev, newRow()])}>
            Add Request
          </Button>
          <Typography variant="body2">
            Total requested: <strong>{formatMoney(total, currency)}</strong>
          </Typography>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" color="warning" onClick={submit} disabled={busy || shareClasses.length === 0}>
          {busy ? 'Processing…' : 'Process Batch'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default BatchRedemptionDialog;
