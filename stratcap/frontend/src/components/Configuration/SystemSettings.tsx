import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Grid,
  IconButton,
  InputAdornment,
  MenuItem,
  Switch,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Edit as EditIcon, Refresh as RefreshIcon, Search as SearchIcon } from '@mui/icons-material';
import { useSnackbar } from 'notistack';
import { configurationAPI } from '../../services/api';
import { apiErrorMessage, asList, formatDateShort } from '../../utils/apiData';

type DataType = 'string' | 'number' | 'boolean' | 'json' | 'array';

export interface SystemSetting {
  id?: number;
  key: string;
  value: any;
  category: string;
  dataType: DataType;
  description?: string;
  isRequired?: boolean;
  isPublic?: boolean;
  version?: number;
  updatedAt?: string;
  validationRules?: { min?: number; max?: number; pattern?: string; enum?: any[] };
}

const CATEGORY_COLOR: Record<string, 'primary' | 'error' | 'info' | 'success' | 'warning' | 'secondary' | 'default'> = {
  general: 'primary',
  security: 'error',
  notification: 'info',
  integration: 'secondary',
  reporting: 'success',
  compliance: 'warning',
  performance: 'default',
};

const RISK_COLOR: Record<string, 'default' | 'info' | 'warning' | 'error'> = {
  low: 'default',
  medium: 'info',
  high: 'warning',
  critical: 'error',
};

/** Accept either a list of setting rows or a `{ key: value }` map, whichever the API returns. */
export const normaliseSettings = (payload: any): SystemSetting[] => {
  const list = asList<any>(payload?.data?.settings ?? payload?.settings ?? payload?.data?.configurations ?? payload);
  if (list.length > 0) {
    return list
      .map((row) => ({
        ...row,
        key: row.key ?? row.configKey,
        value: row.value ?? row.configValue,
        category: row.category || 'general',
        dataType: (row.dataType || 'string') as DataType,
      }))
      .filter((row) => row.key);
  }
  const map = payload?.data && typeof payload.data === 'object' && !Array.isArray(payload.data) ? payload.data : null;
  if (!map) return [];
  return Object.entries(map).map(([key, value]) => ({
    key,
    value,
    category: 'general',
    dataType: (typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : typeof value === 'object' ? 'json' : 'string') as DataType,
  }));
};

const displayValue = (s: SystemSetting): string => {
  if (s.value === null || s.value === undefined) return '—';
  if (s.dataType === 'json' || s.dataType === 'array' || typeof s.value === 'object') return JSON.stringify(s.value);
  return String(s.value);
};

const toEditText = (s: SystemSetting): string => {
  if (s.dataType === 'json' || s.dataType === 'array' || typeof s.value === 'object') return JSON.stringify(s.value ?? null, null, 2);
  return s.value === null || s.value === undefined ? '' : String(s.value);
};

/** Convert the edited text back to the setting's data type; throws with a readable message. */
const parseEditText = (s: SystemSetting, text: string): any => {
  switch (s.dataType) {
    case 'number': {
      const n = Number(text);
      if (text.trim() === '' || !Number.isFinite(n)) throw new Error('Enter a number.');
      if (s.validationRules?.min !== undefined && n < s.validationRules.min) throw new Error(`Must be at least ${s.validationRules.min}.`);
      if (s.validationRules?.max !== undefined && n > s.validationRules.max) throw new Error(`Must be at most ${s.validationRules.max}.`);
      return n;
    }
    case 'boolean':
      return text === 'true';
    case 'json':
    case 'array': {
      try {
        const parsed = JSON.parse(text);
        if (s.dataType === 'array' && !Array.isArray(parsed)) throw new Error('Enter a JSON array.');
        return parsed;
      } catch (e: any) {
        throw new Error(e?.message?.startsWith('Enter') ? e.message : 'Enter valid JSON.');
      }
    }
    default:
      if (s.isRequired && !text.trim()) throw new Error('A value is required.');
      return text;
  }
};

const SettingsTab: React.FC = () => {
  const { enqueueSnackbar } = useSnackbar();
  const [settings, setSettings] = useState<SystemSetting[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');

  const [editing, setEditing] = useState<SystemSetting | null>(null);
  const [editText, setEditText] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await configurationAPI.getSystem();
      setSettings(normaliseSettings(res.data));
    } catch (err) {
      setSettings([]);
      setError(apiErrorMessage(err, 'Failed to load system settings'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const categories = useMemo(() => Array.from(new Set(settings.map((s) => s.category))).sort(), [settings]);

  const filtered = settings.filter((s) => {
    if (category !== 'all' && s.category !== category) return false;
    if (search) {
      const q = search.toLowerCase();
      return s.key.toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q);
    }
    return true;
  });

  const openEdit = (s: SystemSetting) => {
    setEditing(s);
    setEditText(toEditText(s));
    setEditError(null);
  };

  const save = async (setting: SystemSetting, value: any) => {
    setSaving(true);
    setEditError(null);
    try {
      await configurationAPI.updateSystemKey(setting.key, {
        configKey: setting.key,
        configValue: value,
        category: setting.category,
        dataType: setting.dataType,
      });
      enqueueSnackbar(`Saved ${setting.key}`, { variant: 'success' });
      setEditing(null);
      await load();
    } catch (err) {
      const message = apiErrorMessage(err, `Failed to save ${setting.key}`);
      if (editing) setEditError(message);
      else enqueueSnackbar(message, { variant: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const submitEdit = () => {
    if (!editing) return;
    try {
      save(editing, parseEditText(editing, editText));
    } catch (e: any) {
      setEditError(e.message);
    }
  };

  return (
    <Box>
      <Grid container spacing={2} alignItems="center" sx={{ mb: 2 }}>
        <Grid size={{ xs: 12, md: 5 }}>
          <TextField
            fullWidth
            size="small"
            label="Search settings"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            }}
          />
        </Grid>
        <Grid size={{ xs: 12, md: 3 }}>
          <TextField select fullWidth size="small" label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
            <MenuItem value="all">All Categories</MenuItem>
            {categories.map((c) => (
              <MenuItem key={c} value={c} sx={{ textTransform: 'capitalize' }}>
                {c}
              </MenuItem>
            ))}
          </TextField>
        </Grid>
        <Grid size={{ xs: 12, md: 2 }}>
          <Button fullWidth variant="outlined" startIcon={<RefreshIcon />} onClick={load} disabled={loading}>
            Reload
          </Button>
        </Grid>
      </Grid>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}

      <TableContainer>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Setting</TableCell>
              <TableCell>Category</TableCell>
              <TableCell>Value</TableCell>
              <TableCell>Version</TableCell>
              <TableCell>Updated</TableCell>
              <TableCell align="right">Edit</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={6} align="center" sx={{ py: 4 }}>
                  <CircularProgress size={28} />
                </TableCell>
              </TableRow>
            ) : filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} align="center" sx={{ py: 4 }}>
                  <Typography color="text.secondary">{settings.length === 0 ? 'No system settings are stored yet.' : 'No settings match these filters.'}</Typography>
                </TableCell>
              </TableRow>
            ) : (
              filtered.map((s) => (
                <TableRow key={s.key} hover>
                  <TableCell>
                    <Typography variant="body2" sx={{ fontFamily: 'monospace', fontWeight: 600 }}>
                      {s.key}
                      {s.isRequired && <Chip label="required" size="small" variant="outlined" sx={{ ml: 1 }} />}
                    </Typography>
                    {s.description && (
                      <Typography variant="caption" color="text.secondary">
                        {s.description}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell>
                    <Chip size="small" label={s.category} color={CATEGORY_COLOR[s.category] || 'default'} sx={{ textTransform: 'capitalize' }} />
                  </TableCell>
                  <TableCell sx={{ maxWidth: 320 }}>
                    {s.dataType === 'boolean' ? (
                      <Switch
                        size="small"
                        checked={s.value === true || s.value === 'true'}
                        disabled={saving}
                        onChange={(e) => save(s, e.target.checked)}
                        inputProps={{ 'aria-label': s.key }}
                      />
                    ) : (
                      <Typography variant="body2" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>
                        {displayValue(s)}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell>{s.version ?? '—'}</TableCell>
                  <TableCell>{s.updatedAt ? formatDateShort(s.updatedAt) : '—'}</TableCell>
                  <TableCell align="right">
                    {s.dataType !== 'boolean' && (
                      <Tooltip title="Edit value">
                        <IconButton size="small" onClick={() => openEdit(s)} aria-label={`Edit ${s.key}`}>
                          <EditIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableContainer>

      <Dialog open={!!editing} onClose={() => !saving && setEditing(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Edit {editing?.key}</DialogTitle>
        <DialogContent>
          {editing?.description && (
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {editing.description}
            </Typography>
          )}
          {editError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {editError}
            </Alert>
          )}
          {editing?.validationRules?.enum ? (
            <TextField select fullWidth label="Value" value={editText} onChange={(e) => setEditText(e.target.value)} sx={{ mt: 1 }}>
              {editing.validationRules.enum.map((opt: any) => (
                <MenuItem key={String(opt)} value={String(opt)}>
                  {String(opt)}
                </MenuItem>
              ))}
            </TextField>
          ) : (
            <TextField
              autoFocus
              fullWidth
              label={`Value (${editing?.dataType})`}
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              type={editing?.dataType === 'number' ? 'number' : 'text'}
              multiline={editing?.dataType === 'json' || editing?.dataType === 'array'}
              minRows={editing?.dataType === 'json' || editing?.dataType === 'array' ? 4 : undefined}
              sx={{ mt: 1 }}
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditing(null)} disabled={saving}>
            Cancel
          </Button>
          <Button variant="contained" onClick={submitEdit} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

const AuditLogsTab: React.FC = () => {
  const [logs, setLogs] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [entityType, setEntityType] = useState('');
  const [action, setAction] = useState('');
  const [riskLevel, setRiskLevel] = useState('');
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [expanded, setExpanded] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await configurationAPI.getAuditLogs({
        page: page + 1,
        limit: rowsPerPage,
        ...(entityType ? { entityType } : {}),
        ...(action ? { action } : {}),
        ...(riskLevel ? { riskLevel } : {}),
      });
      const body: any = res.data;
      const list = asList(body?.data?.logs ?? body?.logs ?? body);
      const pagination = body?.pagination ?? body?.data?.pagination;
      setLogs(list);
      setTotal(Number(pagination?.total ?? list.length));
    } catch (err) {
      setLogs([]);
      setTotal(0);
      setError(apiErrorMessage(err, 'Failed to load audit logs'));
    } finally {
      setLoading(false);
    }
  }, [page, rowsPerPage, entityType, action, riskLevel]);

  useEffect(() => {
    load();
  }, [load]);

  const entityTypes = useMemo(() => Array.from(new Set(logs.map((l) => l.entityType).filter(Boolean))).sort(), [logs]);

  return (
    <Box>
      <Grid container spacing={2} alignItems="center" sx={{ mb: 2 }}>
        <Grid size={{ xs: 12, md: 3 }}>
          <TextField
            fullWidth
            size="small"
            label="Entity type"
            value={entityType}
            onChange={(e) => {
              setEntityType(e.target.value);
              setPage(0);
            }}
            placeholder="e.g. SystemConfiguration"
            inputProps={{ list: 'audit-entity-types' }}
          />
          <datalist id="audit-entity-types">
            {entityTypes.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </Grid>
        <Grid size={{ xs: 12, md: 3 }}>
          <TextField select fullWidth size="small" label="Action" value={action} onChange={(e) => { setAction(e.target.value); setPage(0); }}>
            <MenuItem value="">All Actions</MenuItem>
            {['create', 'update', 'delete', 'approve', 'reject', 'view', 'export', 'login', 'logout', 'access_denied'].map((a) => (
              <MenuItem key={a} value={a}>
                {a.replace('_', ' ')}
              </MenuItem>
            ))}
          </TextField>
        </Grid>
        <Grid size={{ xs: 12, md: 3 }}>
          <TextField select fullWidth size="small" label="Risk" value={riskLevel} onChange={(e) => { setRiskLevel(e.target.value); setPage(0); }}>
            <MenuItem value="">All Levels</MenuItem>
            {['low', 'medium', 'high', 'critical'].map((r) => (
              <MenuItem key={r} value={r}>
                {r}
              </MenuItem>
            ))}
          </TextField>
        </Grid>
        <Grid size={{ xs: 12, md: 2 }}>
          <Button fullWidth variant="outlined" startIcon={<RefreshIcon />} onClick={load} disabled={loading}>
            Reload
          </Button>
        </Grid>
      </Grid>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}

      <TableContainer>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>When</TableCell>
              <TableCell>User</TableCell>
              <TableCell>Action</TableCell>
              <TableCell>Entity</TableCell>
              <TableCell>Description</TableCell>
              <TableCell>Risk</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={6} align="center" sx={{ py: 4 }}>
                  <CircularProgress size={28} />
                </TableCell>
              </TableRow>
            ) : logs.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} align="center" sx={{ py: 4 }}>
                  <Typography color="text.secondary">No audit log entries match these filters.</Typography>
                </TableCell>
              </TableRow>
            ) : (
              logs.map((log) => {
                const when = log.timestamp || log.createdAt;
                const user = log.user ? `${log.user.firstName || ''} ${log.user.lastName || ''}`.trim() || log.user.email : log.userId ? `User #${log.userId}` : '—';
                const hasDetail = (log.changes && log.changes.length) || log.oldValues || log.newValues;
                return (
                  <React.Fragment key={log.id}>
                    <TableRow hover sx={{ cursor: hasDetail ? 'pointer' : 'default' }} onClick={() => hasDetail && setExpanded(expanded === log.id ? null : log.id)}>
                      <TableCell sx={{ whiteSpace: 'nowrap' }}>{when ? new Date(when).toLocaleString() : '—'}</TableCell>
                      <TableCell>{user}</TableCell>
                      <TableCell>
                        <Chip size="small" variant="outlined" label={String(log.action || '—').replace('_', ' ')} />
                      </TableCell>
                      <TableCell>
                        {log.entityType || '—'}
                        {log.entityId ? ` #${log.entityId}` : ''}
                      </TableCell>
                      <TableCell>{log.description || (log.changes?.length ? `Changed: ${log.changes.join(', ')}` : '—')}</TableCell>
                      <TableCell>
                        <Chip size="small" color={RISK_COLOR[log.riskLevel] || 'default'} label={log.riskLevel || 'low'} />
                      </TableCell>
                    </TableRow>
                    {expanded === log.id && (
                      <TableRow>
                        <TableCell colSpan={6} sx={{ bgcolor: 'action.hover' }}>
                          <Grid container spacing={2}>
                            <Grid size={{ xs: 12, md: 6 }}>
                              <Typography variant="caption" color="text.secondary">Before</Typography>
                              <pre style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap' }}>{JSON.stringify(log.oldValues ?? null, null, 2)}</pre>
                            </Grid>
                            <Grid size={{ xs: 12, md: 6 }}>
                              <Typography variant="caption" color="text.secondary">After</Typography>
                              <pre style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap' }}>{JSON.stringify(log.newValues ?? null, null, 2)}</pre>
                            </Grid>
                          </Grid>
                        </TableCell>
                      </TableRow>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableContainer>
      <TablePagination
        component="div"
        count={total}
        page={page}
        rowsPerPage={rowsPerPage}
        rowsPerPageOptions={[10, 25, 50, 100]}
        onPageChange={(_, p) => setPage(p)}
        onRowsPerPageChange={(e) => {
          setRowsPerPage(Number(e.target.value));
          setPage(0);
        }}
      />
    </Box>
  );
};

const SystemSettings: React.FC = () => {
  const [tab, setTab] = useState(0);
  const [showHelp, setShowHelp] = useState(false);

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h4">System Settings</Typography>
          <Typography variant="body2" color="text.secondary">
            Organization-wide configuration stored in the database. Every change is versioned and audited.
          </Typography>
        </Box>
        <FormControlLabel control={<Switch size="small" checked={showHelp} onChange={(e) => setShowHelp(e.target.checked)} />} label="Show help" />
      </Box>
      {showHelp && (
        <Alert severity="info" sx={{ mb: 2 }}>
          Boolean settings save as soon as you toggle them. Other settings open an editor that checks the value against the
          setting&apos;s type and limits before saving. The Audit Logs tab lists who changed what, and when.
        </Alert>
      )}
      <Card>
        <Box sx={{ borderBottom: 1, borderColor: 'divider', px: 2 }}>
          <Tabs value={tab} onChange={(_, v) => setTab(v)} aria-label="System settings sections">
            <Tab label="Settings" />
            <Tab label="Audit Logs" />
          </Tabs>
        </Box>
        <CardContent>{tab === 0 ? <SettingsTab /> : <AuditLogsTab />}</CardContent>
      </Card>
    </Box>
  );
};

export default SystemSettings;
