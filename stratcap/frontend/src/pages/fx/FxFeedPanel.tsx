import React, { useCallback, useEffect, useState } from 'react';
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
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import { Sync as SyncIcon } from '@mui/icons-material';
import { fxFeedsAPI, FxFeedRun, FxFeedStatus } from '../../services/fxFeedsApi';
import { apiErrorMessage } from '../../utils/apiData';

const statusColor = (status: string): 'success' | 'error' | 'warning' | 'default' =>
  status === 'success' ? 'success' : status === 'failed' ? 'error' : status === 'running' ? 'warning' : 'default';

const fmtTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : '—');

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <Box>
    <Typography variant="caption" color="text.secondary">
      {label}
    </Typography>
    <Typography variant="body2" component="div" sx={{ fontWeight: 600 }}>
      {children}
    </Typography>
  </Box>
);

interface Props {
  canWrite: boolean;
  onRatesChanged: () => void;
}

const FxFeedPanel: React.FC<Props> = ({ canWrite, onRatesChanged }) => {
  const [status, setStatus] = useState<FxFeedStatus | null>(null);
  const [runs, setRuns] = useState<FxFeedRun[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState<{ severity: 'success' | 'warning' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [statusRes, runsRes] = await Promise.all([fxFeedsAPI.getStatus(), fxFeedsAPI.listRuns({ limit: 10 })]);
      setStatus(statusRes.data.data);
      setRuns(runsRes.data.data.runs);
    } catch (err) {
      setMessage({ severity: 'error', text: apiErrorMessage(err, 'Failed to load FX feed status') });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSync = async () => {
    setSyncing(true);
    setMessage(null);
    try {
      const res = await fxFeedsAPI.syncNow();
      const result = res.data.success ? res.data.data : res.data.details;
      const run = result.run;
      if (result.status === 'success' && run) {
        setMessage({
          severity: 'success',
          text: `Rates for ${run.rateDate}: ${run.insertedCount} new, ${run.updatedCount} updated, ${run.unchangedCount} unchanged, ${run.protectedCount} kept (manual).`,
        });
        onRatesChanged();
      } else if (result.status === 'skipped') {
        setMessage({ severity: 'warning', text: result.reason || 'Another sync is already running.' });
      } else {
        setMessage({ severity: 'error', text: `Sync failed: ${result.reason || run?.error || 'unknown error'}` });
      }
      await load();
    } catch (err) {
      setMessage({ severity: 'error', text: apiErrorMessage(err, 'FX feed sync failed') });
    } finally {
      setSyncing(false);
    }
  };

  const provider = status?.availableProviders.find((p) => p.id === status.provider);

  return (
    <Card sx={{ mb: 3 }}>
      <CardContent>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'center' }} sx={{ mb: 2 }}>
          <Typography variant="h6" sx={{ flexGrow: 1 }}>
            Automated Rate Feed
          </Typography>
          {canWrite && (
            <Button
              variant="contained"
              startIcon={syncing ? <CircularProgress size={16} color="inherit" /> : <SyncIcon />}
              onClick={handleSync}
              disabled={syncing || !status?.providerConfigured}
            >
              Sync now
            </Button>
          )}
        </Stack>

        {message && (
          <Alert severity={message.severity} sx={{ mb: 2 }} onClose={() => setMessage(null)}>
            {message.text}
          </Alert>
        )}

        {status && (
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(6, 1fr)' }, gap: 2, mb: 2 }}>
            <Field label="Provider">{provider ? `${provider.label} (${provider.anchorCurrency}-based)` : status.provider}</Field>
            <Field label="Scheduler">
              <Chip
                size="small"
                label={status.scheduler.running ? `On, every ${status.intervalMinutes} min` : status.enabled ? 'Enabled, not running' : 'Off'}
                color={status.scheduler.running ? 'success' : 'default'}
              />
            </Field>
            <Field label="Last run">
              {status.lastRun ? (
                <Chip size="small" label={`${status.lastRun.status} · ${fmtTime(status.lastRun.startedAt)}`} color={statusColor(status.lastRun.status)} />
              ) : (
                'Never'
              )}
            </Field>
            <Field label="Last rate date">{status.lastRateDate || '—'}</Field>
            <Field label="Next run">{fmtTime(status.scheduler.nextRunAt)}</Field>
            <Field label="Pairs">
              {status.baseCurrencies.join(', ')} → {status.currencies.join(', ')}
            </Field>
          </Box>
        )}

        <Typography variant="subtitle2" gutterBottom>
          Run history
        </Typography>
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Started</TableCell>
                <TableCell>Trigger</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Rate date</TableCell>
                <TableCell align="right">New</TableCell>
                <TableCell align="right">Updated</TableCell>
                <TableCell align="right">Unchanged</TableCell>
                <TableCell align="right">Kept manual</TableCell>
                <TableCell>Error</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {runs.length === 0 && (
                <TableRow>
                  <TableCell colSpan={9} align="center">
                    No feed runs yet.
                  </TableCell>
                </TableRow>
              )}
              {runs.map((run) => (
                <TableRow key={run.id}>
                  <TableCell>{fmtTime(run.startedAt)}</TableCell>
                  <TableCell>{run.trigger}</TableCell>
                  <TableCell>
                    <Chip size="small" label={run.status} color={statusColor(run.status)} />
                  </TableCell>
                  <TableCell>{run.rateDate || '—'}</TableCell>
                  <TableCell align="right">{run.insertedCount}</TableCell>
                  <TableCell align="right">{run.updatedCount}</TableCell>
                  <TableCell align="right">{run.unchangedCount}</TableCell>
                  <TableCell align="right">
                    <Tooltip title={(run.details?.protectedPairs || []).join(', ')}>
                      <span>{run.protectedCount}</span>
                    </Tooltip>
                  </TableCell>
                  <TableCell sx={{ maxWidth: 320, color: 'error.main' }}>{run.error || ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </CardContent>
    </Card>
  );
};

export default FxFeedPanel;
