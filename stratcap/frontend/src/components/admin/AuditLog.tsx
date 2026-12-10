import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Card, CardContent, Chip, Grid, MenuItem, Table, TableBody, TableCell, TableContainer, TableHead,
  TablePagination, TableRow, TextField, Typography,
} from '@mui/material';
import { useSelector } from 'react-redux';
import { RootState } from '../../store/store';
import { adminUsersAPI, auditAPI, AuditRow, hasRole } from '../../services/accessApi';
import { formatWhen, recordName, sentFields, usePreferences, who, words } from './auditFormat';

interface Filters {
  userId: string;
  entityType: string;
  entityId: string;
  from: string;
  to: string;
}
const NO_FILTERS: Filters = { userId: '', entityType: '', entityId: '', from: '', to: '' };

/** Every write the API accepted: who, when, what record, and what was sent. For managers and administrators. */
const AuditLog: React.FC = () => {
  const role = useSelector((state: RootState) => state.auth.user?.role);
  const preferences = usePreferences();
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [page, setPage] = useState(0);
  const [limit, setLimit] = useState<number | null>(null);
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState(0);
  const [entityTypes, setEntityTypes] = useState<string[]>([]);
  const [people, setPeople] = useState<Array<{ id: number; name: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const rowsPerPage = limit ?? Number(preferences.rowsPerPage) ?? 25;

  // Only administrators may list users; a manager filters by the people who appear in the log.
  useEffect(() => {
    if (!hasRole(role, 'admin')) return;
    adminUsersAPI.list()
      .then((users) => setPeople(users.map((user) => ({ id: user.id, name: `${user.firstName} ${user.lastName} (${user.email})` }))))
      .catch(() => undefined);
  }, [role]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const reply = await auditAPI.search({
        userId: filters.userId ? Number(filters.userId) : undefined,
        entityType: filters.entityType || undefined,
        entityId: filters.entityId ? Number(filters.entityId) : undefined,
        from: filters.from ? new Date(`${filters.from}T00:00:00`).toISOString() : undefined,
        to: filters.to ? new Date(`${filters.to}T23:59:59.999`).toISOString() : undefined,
        page: page + 1,
        limit: rowsPerPage,
      });
      setRows(reply.data);
      setTotal(reply.pagination.total);
      setEntityTypes(reply.entityTypes);
      if (!hasRole(role, 'admin')) {
        setPeople((known) => {
          const seen = new Map(known.map((person) => [person.id, person]));
          reply.data.forEach((row) => row.user && seen.set(row.user.id, { id: row.user.id, name: `${who(row)} (${row.user.email})` }));
          return [...seen.values()];
        });
      }
    } catch (err: any) {
      setError(err.message || 'The audit log could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [filters, page, rowsPerPage, role]);

  useEffect(() => { load(); }, [load]);

  const change = (field: keyof Filters) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setFilters((current) => ({ ...current, [field]: event.target.value }));
    setPage(0);
  };

  if (!hasRole(role, 'manager')) {
    return <Alert severity="warning" sx={{ m: 3 }}>The audit log is open to managers and administrators.</Alert>;
  }

  return (
    <Box sx={{ p: 3 }}>
      <Typography variant="h4" gutterBottom>Audit Log</Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>
        Every change the system accepted. Passwords, codes and tokens are never kept.
      </Typography>

      <Card sx={{ mb: 3 }}>
        <CardContent>
          <Grid container spacing={2} alignItems="center">
            <Grid size={{ xs: 12, md: 3 }}>
              <TextField select fullWidth size="small" label="User" value={filters.userId} onChange={change('userId')}
                slotProps={{ htmlInput: { 'data-testid': 'audit-filter-user' } }}>
                <MenuItem value="">Anyone</MenuItem>
                {people.map((person) => <MenuItem key={person.id} value={String(person.id)}>{person.name}</MenuItem>)}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 2 }}>
              <TextField select fullWidth size="small" label="Record type" value={filters.entityType} onChange={change('entityType')}
                slotProps={{ htmlInput: { 'data-testid': 'audit-filter-type' } }}>
                <MenuItem value="">Any</MenuItem>
                {entityTypes.map((type) => <MenuItem key={type} value={type}>{words(type)}</MenuItem>)}
              </TextField>
            </Grid>
            <Grid size={{ xs: 6, md: 2 }}>
              <TextField fullWidth size="small" label="Record number" value={filters.entityId}
                onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
                  setFilters((current) => ({ ...current, entityId: event.target.value.replace(/\D/g, '') }));
                  setPage(0);
                }} />
            </Grid>
            <Grid size={{ xs: 6, md: 2 }}>
              <TextField fullWidth size="small" type="date" label="From" value={filters.from} onChange={change('from')}
                slotProps={{ inputLabel: { shrink: true } }} />
            </Grid>
            <Grid size={{ xs: 6, md: 2 }}>
              <TextField fullWidth size="small" type="date" label="To" value={filters.to} onChange={change('to')}
                slotProps={{ inputLabel: { shrink: true } }} />
            </Grid>
            <Grid size={{ xs: 6, md: 1 }}>
              <Button onClick={() => { setFilters(NO_FILTERS); setPage(0); }}>Clear</Button>
            </Grid>
          </Grid>
        </CardContent>
      </Card>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      <Card>
        <TableContainer>
          <Table size="small" data-testid="audit-table">
            <TableHead>
              <TableRow>
                <TableCell>When</TableCell>
                <TableCell>Who</TableCell>
                <TableCell>Action</TableCell>
                <TableCell>Record</TableCell>
                <TableCell>Sent</TableCell>
                <TableCell>Request</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} hover>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatWhen(row.timestamp, preferences.dateFormat)}</TableCell>
                  <TableCell>{who(row)}</TableCell>
                  <TableCell><Chip size="small" label={words(row.action)} /></TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{recordName(row)}</TableCell>
                  <TableCell sx={{ color: 'text.secondary', wordBreak: 'break-word', maxWidth: 420 }}>{sentFields(row)}</TableCell>
                  <TableCell sx={{ color: 'text.secondary', fontFamily: 'monospace', fontSize: 12 }}>
                    {row.metadata?.method} {row.metadata?.path} → {row.metadata?.statusCode}
                  </TableCell>
                </TableRow>
              ))}
              {!loading && rows.length === 0 && (
                <TableRow><TableCell colSpan={6} align="center" sx={{ py: 4, color: 'text.secondary' }}>Nothing matches these filters.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
        <TablePagination
          component="div"
          count={total}
          page={page}
          onPageChange={(_event, next) => setPage(next)}
          rowsPerPage={rowsPerPage}
          rowsPerPageOptions={[10, 25, 50, 100]}
          onRowsPerPageChange={(event) => { setLimit(Number(event.target.value)); setPage(0); }}
        />
      </Card>
    </Box>
  );
};

export default AuditLog;
