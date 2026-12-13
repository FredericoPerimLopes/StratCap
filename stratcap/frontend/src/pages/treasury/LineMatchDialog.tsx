import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert, Box, Button, Card, CardContent, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Divider, Table,
  TableBody, TableCell, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import {
  AllocationCandidate, InstructionCandidate, MatchTarget, StatementLine, errorText, reconciliationAPI,
} from '../../services/treasuryApi';
import { formatMoney } from '../../utils/apiData';

interface Props {
  line: StatementLine | null;
  canEdit: boolean;
  onClose: () => void;
  onChanged: () => void;
}

const cents = (v: string) => Math.round(parseFloat(v || '0') * 100);

/** Review suggestions with their reasons, confirm one, match manually, unmatch or ignore. */
const LineMatchDialog: React.FC<Props> = ({ line, canEdit, onClose, onChanged }) => {
  const [allocations, setAllocations] = useState<AllocationCandidate[]>([]);
  const [instructions, setInstructions] = useState<InstructionCandidate[]>([]);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPicked({});
    setReason('');
    setError(null);
    if (!line || !canEdit || line.matchStatus === 'matched' || line.matchStatus === 'ignored') return;
    reconciliationAPI
      .candidates(line.id)
      .then((c) => {
        setAllocations(c.allocations.filter((a) => a.currency === line.currency));
        setInstructions(c.instructions.filter((i) => i.currency === line.currency));
      })
      .catch((e) => setError(errorText(e)));
  }, [line, canEdit]);

  const pickedTotal = useMemo(() => Object.values(picked).reduce((s, v) => s + cents(v), 0), [picked]);
  if (!line) return null;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (key: string, defaultAmount: string) => {
    const next = { ...picked };
    if (key in next) delete next[key];
    else next[key] = defaultAmount;
    setPicked(next);
  };

  const manualTargets = (): MatchTarget[] =>
    Object.entries(picked).map(([key, amount]) => {
      const [type, id] = key.split(':');
      return type === 'a'
        ? { targetType: 'capital_allocation', targetId: Number(id), amount }
        : { targetType: 'payment_instruction', targetId: Number(id), amount, action: line.direction === 'debit' ? 'settle' : 'return' };
    });

  const remaining = cents(line.amount) - pickedTotal;
  const reasonOk = reason.trim().length >= 3;

  return (
    <Dialog open onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>
        Bank line {line.id} · {line.direction === 'credit' ? 'in' : 'out'} {formatMoney(line.amount, line.currency)} · {line.bookingDate}
      </DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <Typography variant="body2" sx={{ mb: 1 }}>
          {[line.counterpartyName, line.remittanceInfo, line.reference, line.endToEndId && `E2E ${line.endToEndId}`].filter(Boolean).join(' · ') || 'No reference text'}
        </Typography>
        {line.matchStatus === 'matched' && (
          <Alert severity="success" sx={{ mb: 2 }}>
            Matched to {line.matchedTargetType?.replace('_', ' ')} {line.matchedTargetId}. {(line.matchReasons || []).join('; ')}
          </Alert>
        )}
        {line.matchStatus === 'ignored' && <Alert severity="info" sx={{ mb: 2 }}>Ignored: {line.ignoredReason}</Alert>}

        {line.matchStatus === 'suggested' && (line.suggestions || []).map((s, i) => (
          <Card variant="outlined" key={i} sx={{ mb: 1 }}>
            <CardContent sx={{ pb: '12px !important' }}>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <Box>
                  <Chip size="small" label={`${s.confidence}%`} color={s.confidence >= 80 ? 'success' : s.confidence >= 50 ? 'warning' : 'default'} sx={{ mr: 1 }} />
                  {s.targets.map((t) => `${t.label || `${t.targetType} ${t.targetId}`} (${formatMoney(t.amount, line.currency)})`).join(' + ')}
                </Box>
                {canEdit && <Button size="small" variant="contained" disabled={busy} onClick={() => run(() => reconciliationAPI.confirm(line.id, i))}>Confirm</Button>}
              </Box>
              <Box component="ul" sx={{ m: 0, mt: 1, pl: 3 }}>
                {s.reasons.map((r) => <li key={r}><Typography variant="caption">{r}</Typography></li>)}
              </Box>
            </CardContent>
          </Card>
        ))}

        {canEdit && (line.matchStatus === 'unmatched' || line.matchStatus === 'suggested') && (
          <>
            <Divider sx={{ my: 2 }} />
            <Typography variant="subtitle2">Match manually</Typography>
            <Typography variant="caption" color="text.secondary">
              Pick one or more targets; the amounts must add up to the line. An allocation never takes more than it has outstanding.
            </Typography>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell padding="checkbox" />
                  <TableCell>Target</TableCell>
                  <TableCell align="right">Open</TableCell>
                  <TableCell align="right">Apply</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {line.direction === 'credit' && allocations.map((a) => {
                  const key = `a:${a.allocationId}`;
                  return (
                    <TableRow key={key}>
                      <TableCell padding="checkbox"><Checkbox checked={key in picked} onChange={() => toggle(key, (Math.min(cents(a.outstanding), Math.max(remaining, 0)) / 100).toFixed(2))} /></TableCell>
                      <TableCell>{a.eventNumber} · {a.investorName}{a.dueDate ? ` · due ${a.dueDate}` : ''}</TableCell>
                      <TableCell align="right">{formatMoney(a.outstanding, a.currency)}</TableCell>
                      <TableCell align="right" sx={{ width: 160 }}>
                        {key in picked && <TextField size="small" value={picked[key]} onChange={(e) => setPicked({ ...picked, [key]: e.target.value })} />}
                      </TableCell>
                    </TableRow>
                  );
                })}
                {instructions.map((p) => {
                  const key = `p:${p.instructionId}`;
                  return (
                    <TableRow key={key}>
                      <TableCell padding="checkbox"><Checkbox checked={key in picked} onChange={() => toggle(key, p.amount)} /></TableCell>
                      <TableCell>Payment {p.endToEndId} · {p.beneficiaryName} · {p.status}{line.direction === 'credit' ? ' (record return)' : ''}</TableCell>
                      <TableCell align="right">{formatMoney(p.amount, p.currency)}</TableCell>
                      <TableCell align="right">{key in picked ? formatMoney(picked[key], p.currency) : ''}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <Typography variant="body2" color={remaining === 0 ? 'success.main' : 'warning.main'} sx={{ mt: 1 }}>
              Applied {formatMoney(pickedTotal / 100, line.currency)} of {formatMoney(line.amount, line.currency)}
            </Typography>
          </>
        )}

        {canEdit && (
          <>
            <Divider sx={{ my: 2 }} />
            <TextField
              label={line.matchStatus === 'matched' ? 'Reason to unmatch' : 'Reason (ignore / dismiss)'}
              size="small" fullWidth value={reason} onChange={(e) => setReason(e.target.value)}
              helperText="Unmatching reverses what the match recorded, or is refused with the reason if it cannot be reversed cleanly."
            />
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
        {canEdit && line.matchStatus !== 'unmatched' && (
          <Button color="warning" disabled={busy || !reasonOk} onClick={() => run(() => reconciliationAPI.unmatch(line.id, reason))}>
            {line.matchStatus === 'matched' ? 'Unmatch' : line.matchStatus === 'ignored' ? 'Un-ignore' : 'Dismiss suggestions'}
          </Button>
        )}
        {canEdit && (line.matchStatus === 'unmatched' || line.matchStatus === 'suggested') && (
          <>
            <Button disabled={busy || !reasonOk} onClick={() => run(() => reconciliationAPI.ignore(line.id, reason))}>Ignore</Button>
            <Button variant="contained" disabled={busy || remaining !== 0 || pickedTotal === 0} onClick={() => run(() => reconciliationAPI.match(line.id, manualTargets()))}>
              Match
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
};

export default LineMatchDialog;
