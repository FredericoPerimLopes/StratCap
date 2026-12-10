import React, { useEffect, useState } from 'react';
import {
  Alert, Box, Card, CardContent, Chip, CircularProgress, IconButton, Table, TableBody, TableCell, TableHead, TableRow,
  Tooltip, Typography,
} from '@mui/material';
import { Refresh as RefreshIcon } from '@mui/icons-material';
import { auditAPI, AuditRow } from '../../services/accessApi';
import { formatWhen, sentFields, usePreferences, who, words } from './auditFormat';

interface RecordHistoryProps {
  /** The record's type as the audit trail names it, such as `capital_activity` or `fund`. */
  entityType: string;
  entityId: number;
  /** Change this to load again after the page has written to the record. */
  refreshKey?: unknown;
}

/** Who did what to one record, newest first, from the audit trail. Drop it onto any record page. */
const RecordHistory: React.FC<RecordHistoryProps> = ({ entityType, entityId, refreshKey }) => {
  const { dateFormat } = usePreferences();
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let current = true;
    setError(null);
    auditAPI.history(entityType, entityId)
      .then((loaded) => current && setRows(loaded))
      .catch((err: any) => current && setError(err.message || 'The history could not be loaded.'));
    return () => { current = false; };
  }, [entityType, entityId, refreshKey, reloads]);

  return (
    <Card data-testid="record-history">
      <CardContent>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
          <Typography variant="h6">History</Typography>
          <Tooltip title="Load again">
            <IconButton size="small" aria-label="Reload history" onClick={() => setReloads((count) => count + 1)}>
              <RefreshIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Box>
        {error && <Alert severity="error">{error}</Alert>}
        {!error && rows === null && <CircularProgress size={20} />}
        {!error && rows?.length === 0 && (
          <Typography color="text.secondary">No changes have been recorded for this record yet.</Typography>
        )}
        {!error && rows && rows.length > 0 && (
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>When</TableCell>
                <TableCell>Who</TableCell>
                <TableCell>Action</TableCell>
                <TableCell>Sent</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatWhen(row.timestamp, dateFormat)}</TableCell>
                  <TableCell>{who(row)}</TableCell>
                  <TableCell><Chip size="small" label={words(row.action)} /></TableCell>
                  <TableCell sx={{ color: 'text.secondary', wordBreak: 'break-word' }}>{sentFields(row)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
};

export default RecordHistory;
