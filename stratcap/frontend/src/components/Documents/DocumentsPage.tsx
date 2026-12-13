import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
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
import {
  CheckCircle as ApproveIcon,
  Cancel as RejectIcon,
  CloudUpload as UploadIcon,
  Delete as DeleteIcon,
  Download as DownloadIcon,
  Refresh as RefreshIcon,
  Search as SearchIcon,
} from '@mui/icons-material';
import { useSnackbar } from 'notistack';
import {
  commitmentAPI,
  DOCUMENT_ACCESS_LEVELS,
  DOCUMENT_CATEGORIES,
  DOCUMENT_ENTITY_TYPES,
  DOCUMENT_STATUSES,
  documentAPI,
  fundAPI,
  investorAPI,
} from '../../services/api';
import { apiErrorMessage, asList, formatDateShort } from '../../utils/apiData';

const STATUS_COLOR: Record<string, 'default' | 'info' | 'success' | 'error' | 'warning'> = {
  pending: 'warning',
  processing: 'info',
  approved: 'success',
  rejected: 'error',
  archived: 'default',
};

const label = (v: string) => v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export const formatFileSize = (bytes: unknown): string => {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

/** Pull the server's error text out of a blob error response (downloads use responseType: 'blob'). */
const blobErrorMessage = async (err: any, fallback: string): Promise<string> => {
  const data = err?.response?.data;
  if (data instanceof Blob) {
    try {
      const parsed = JSON.parse(await data.text());
      return parsed.error || parsed.message || fallback;
    } catch {
      return fallback;
    }
  }
  return apiErrorMessage(err, fallback);
};

const EMPTY_UPLOAD = {
  file: null as File | null,
  category: 'legal',
  entityType: 'fund',
  entityId: '',
  accessLevel: 'internal',
  requiresApproval: true,
};

/** Entity pickers for the types the app already has lists for; others take a numeric ID. */
const useEntityOptions = () => {
  const [options, setOptions] = useState<Record<string, Array<{ id: number; name: string }>>>({});
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fundAPI.getAll({ limit: 100 }).then((r) => asList(r.data)).catch(() => []),
      investorAPI.getAll({ limit: 100 }).then((r) => asList(r.data)).catch(() => []),
      commitmentAPI.getAll({ limit: 100 }).then((r) => asList(r.data)).catch(() => []),
    ]).then(([funds, investors, commitments]) => {
      if (cancelled) return;
      setOptions({
        fund: funds.map((f: any) => ({ id: Number(f.id), name: f.name })),
        investor: investors.map((i: any) => ({ id: Number(i.id), name: i.name })),
        commitment: commitments.map((c: any) => ({
          id: Number(c.id),
          name: `${c.investorEntity?.name || `Investor #${c.investorEntityId}`} → ${c.fund?.name || `Fund #${c.fundId}`}`,
        })),
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return options;
};

const DocumentsPage: React.FC = () => {
  const { enqueueSnackbar } = useSnackbar();
  const location = useLocation();
  const entityOptions = useEntityOptions();

  const [tab, setTab] = useState(location.pathname.endsWith('/approvals') ? 1 : 0);
  const [documents, setDocuments] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [category, setCategory] = useState('');
  const [entityType, setEntityType] = useState('');
  const [status, setStatus] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);

  const [uploadOpen, setUploadOpen] = useState(location.pathname.endsWith('/upload'));
  const [upload, setUpload] = useState(EMPTY_UPLOAD);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const [decision, setDecision] = useState<{ doc: any; decision: 'approve' | 'reject' } | null>(null);
  const [comments, setComments] = useState('');
  const [deleting, setDeleting] = useState<any | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 350);
    return () => clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === 1) {
        const res = await documentAPI.getPendingApprovals({
          ...(category ? { category } : {}),
          ...(entityType ? { entityType } : {}),
        });
        const list = asList(res.data);
        setDocuments(list);
        setTotal(list.length);
      } else {
        const res = await documentAPI.list({
          page: page + 1,
          limit: rowsPerPage,
          ...(category ? { category } : {}),
          ...(entityType ? { entityType } : {}),
          ...(status ? { status } : {}),
          ...(search ? { textSearch: search } : {}),
        });
        const body: any = res.data;
        const list = asList(body?.data?.documents ?? body);
        setDocuments(list);
        setTotal(Number(body?.data?.pagination?.total ?? body?.pagination?.total ?? list.length));
      }
    } catch (err) {
      setDocuments([]);
      setTotal(0);
      setError(apiErrorMessage(err, 'Failed to load documents'));
    } finally {
      setLoading(false);
    }
  }, [tab, page, rowsPerPage, category, entityType, status, search]);

  useEffect(() => {
    load();
  }, [load]);

  const entityName = useMemo(() => {
    const map = new Map<string, string>();
    Object.entries(entityOptions).forEach(([type, list]) => list.forEach((e) => map.set(`${type}:${e.id}`, e.name)));
    return (type: string, id: number) => map.get(`${type}:${id}`) || `${label(type)} #${id}`;
  }, [entityOptions]);

  // ---- Upload -------------------------------------------------------------
  const openUpload = () => {
    setUpload(EMPTY_UPLOAD);
    setUploadError(null);
    setUploadOpen(true);
  };

  const canUpload = !!upload.file && Number(upload.entityId) > 0;

  const handleUpload = async () => {
    if (!upload.file || !canUpload) return;
    setUploading(true);
    setUploadError(null);
    try {
      const form = new FormData();
      form.append('document', upload.file);
      form.append('category', upload.category);
      form.append('entityType', upload.entityType);
      form.append('entityId', String(Number(upload.entityId)));
      form.append('accessLevel', upload.accessLevel);
      form.append('requiresApproval', String(upload.requiresApproval));
      await documentAPI.upload(form);
      enqueueSnackbar(`Uploaded ${upload.file.name}`, { variant: 'success' });
      setUploadOpen(false);
      setPage(0);
      await load();
    } catch (err) {
      setUploadError(apiErrorMessage(err, 'Upload failed'));
    } finally {
      setUploading(false);
    }
  };

  // ---- Row actions --------------------------------------------------------
  const handleDownload = async (doc: any) => {
    setBusyId(doc.id);
    try {
      const res = await documentAPI.download(doc.id);
      const url = window.URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.originalName || doc.fileName || `document-${doc.id}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      enqueueSnackbar(await blobErrorMessage(err, 'Download failed'), { variant: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const submitDecision = async () => {
    if (!decision) return;
    if (decision.decision === 'reject' && !comments.trim()) return;
    setBusyId(decision.doc.id);
    try {
      await documentAPI.approve(decision.doc.id, {
        decision: decision.decision,
        ...(comments.trim() ? { comments: comments.trim() } : {}),
      });
      enqueueSnackbar(`${decision.decision === 'approve' ? 'Approved' : 'Rejected'} ${decision.doc.originalName}`, { variant: 'success' });
      setDecision(null);
      setComments('');
      await load();
    } catch (err) {
      enqueueSnackbar(apiErrorMessage(err, `Failed to ${decision.decision} document`), { variant: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const submitDelete = async () => {
    if (!deleting) return;
    setBusyId(deleting.id);
    try {
      await documentAPI.delete(deleting.id, deleteReason.trim() || undefined);
      enqueueSnackbar(`Deleted ${deleting.originalName}`, { variant: 'success' });
      setDeleting(null);
      setDeleteReason('');
      await load();
    } catch (err) {
      enqueueSnackbar(apiErrorMessage(err, 'Delete failed'), { variant: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const pickList = entityOptions[upload.entityType];

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h4">Documents</Typography>
          <Typography variant="body2" color="text.secondary">
            Subscription, KYC/AML, legal and financial documents attached to funds, investors and commitments.
          </Typography>
        </Box>
        <Button variant="contained" startIcon={<UploadIcon />} onClick={openUpload}>
          Upload Document
        </Button>
      </Box>

      <Card sx={{ mb: 3 }}>
        <Box sx={{ borderBottom: 1, borderColor: 'divider', px: 2 }}>
          <Tabs
            value={tab}
            onChange={(_, v) => {
              setTab(v);
              setPage(0);
            }}
            aria-label="Document views"
          >
            <Tab label="All Documents" />
            <Tab label="Pending My Approval" />
          </Tabs>
        </Box>
        <CardContent>
          <Grid container spacing={2} alignItems="center">
            <Grid size={{ xs: 12, md: 3 }}>
              <TextField
                fullWidth
                size="small"
                label="Search"
                placeholder="File name or text"
                value={searchInput}
                disabled={tab === 1}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  setPage(0);
                }}
                InputProps={{
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon fontSize="small" />
                    </InputAdornment>
                  ),
                }}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 2 }}>
              <TextField select fullWidth size="small" label="Category" value={category} onChange={(e) => { setCategory(e.target.value); setPage(0); }}>
                <MenuItem value="">All Categories</MenuItem>
                {DOCUMENT_CATEGORIES.map((c) => (
                  <MenuItem key={c} value={c}>
                    {c.length <= 3 ? c.toUpperCase() : label(c)}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 2 }}>
              <TextField select fullWidth size="small" label="Entity Type" value={entityType} onChange={(e) => { setEntityType(e.target.value); setPage(0); }}>
                <MenuItem value="">All Entities</MenuItem>
                {DOCUMENT_ENTITY_TYPES.map((t) => (
                  <MenuItem key={t} value={t}>
                    {label(t)}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 2 }}>
              <TextField
                select
                fullWidth
                size="small"
                label="Status"
                value={tab === 1 ? 'pending' : status}
                disabled={tab === 1}
                onChange={(e) => {
                  setStatus(e.target.value);
                  setPage(0);
                }}
              >
                <MenuItem value="">All Statuses</MenuItem>
                {DOCUMENT_STATUSES.map((s) => (
                  <MenuItem key={s} value={s}>
                    {label(s)}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 3 }} sx={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="outlined" startIcon={<RefreshIcon />} onClick={load} disabled={loading}>
                Reload
              </Button>
            </Grid>
          </Grid>
        </CardContent>
      </Card>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}

      <Card>
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Document</TableCell>
                <TableCell>Category</TableCell>
                <TableCell>Linked To</TableCell>
                <TableCell>Access</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Uploaded</TableCell>
                <TableCell align="right">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={7} align="center" sx={{ py: 4 }}>
                    <CircularProgress size={28} />
                  </TableCell>
                </TableRow>
              ) : documents.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} align="center" sx={{ py: 5 }}>
                    <Typography color="text.secondary">
                      {tab === 1 ? 'Nothing is waiting for approval.' : 'No documents match these filters.'}
                    </Typography>
                  </TableCell>
                </TableRow>
              ) : (
                documents.map((doc) => {
                  const pending = doc.status === 'pending';
                  const busy = busyId === doc.id;
                  return (
                    <TableRow key={doc.id} hover>
                      <TableCell>
                        <Typography variant="body2" fontWeight={600}>
                          {doc.originalName || doc.fileName}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {formatFileSize(doc.fileSize)}
                          {doc.version > 1 ? ` · v${doc.version}` : ''}
                          {doc.mimeType ? ` · ${doc.mimeType}` : ''}
                        </Typography>
                      </TableCell>
                      <TableCell>{doc.category?.length <= 3 ? doc.category.toUpperCase() : label(doc.category || '—')}</TableCell>
                      <TableCell>{doc.entityType ? entityName(doc.entityType, Number(doc.entityId)) : '—'}</TableCell>
                      <TableCell>
                        <Chip size="small" variant="outlined" label={label(doc.accessLevel || 'internal')} />
                      </TableCell>
                      <TableCell>
                        <Chip size="small" color={STATUS_COLOR[doc.status] || 'default'} label={label(doc.status || '—')} />
                        {doc.status === 'rejected' && doc.rejectionReason && (
                          <Typography variant="caption" color="error" display="block">
                            {doc.rejectionReason}
                          </Typography>
                        )}
                      </TableCell>
                      <TableCell>{formatDateShort(doc.createdAt)}</TableCell>
                      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                        {busy && <CircularProgress size={16} sx={{ mr: 1, verticalAlign: 'middle' }} />}
                        <Tooltip title="Download">
                          <span>
                            <IconButton size="small" onClick={() => handleDownload(doc)} disabled={busy} aria-label={`Download ${doc.originalName}`}>
                              <DownloadIcon fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                        {pending && (
                          <>
                            <Tooltip title="Approve">
                              <span>
                                <IconButton size="small" color="success" disabled={busy} onClick={() => { setComments(''); setDecision({ doc, decision: 'approve' }); }} aria-label={`Approve ${doc.originalName}`}>
                                  <ApproveIcon fontSize="small" />
                                </IconButton>
                              </span>
                            </Tooltip>
                            <Tooltip title="Reject">
                              <span>
                                <IconButton size="small" color="error" disabled={busy} onClick={() => { setComments(''); setDecision({ doc, decision: 'reject' }); }} aria-label={`Reject ${doc.originalName}`}>
                                  <RejectIcon fontSize="small" />
                                </IconButton>
                              </span>
                            </Tooltip>
                          </>
                        )}
                        <Tooltip title="Delete">
                          <span>
                            <IconButton size="small" disabled={busy} onClick={() => { setDeleteReason(''); setDeleting(doc); }} aria-label={`Delete ${doc.originalName}`}>
                              <DeleteIcon fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </TableContainer>
        {tab === 0 && (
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
        )}
      </Card>

      {/* Upload dialog */}
      <Dialog open={uploadOpen} onClose={() => !uploading && setUploadOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Upload Document</DialogTitle>
        <DialogContent>
          {uploadError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {uploadError}
            </Alert>
          )}
          <Grid container spacing={2} sx={{ mt: 0.5 }}>
            <Grid size={12}>
              <Button component="label" variant="outlined" startIcon={<UploadIcon />} fullWidth sx={{ justifyContent: 'flex-start', textTransform: 'none' }}>
                {upload.file ? `${upload.file.name} (${formatFileSize(upload.file.size)})` : 'Choose a file (PDF, Office, image or text, up to 50 MB)'}
                <input
                  hidden
                  type="file"
                  name="document"
                  data-testid="document-file-input"
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.png,.jpg,.jpeg"
                  onChange={(e) => setUpload((u) => ({ ...u, file: e.target.files?.[0] || null }))}
                />
              </Button>
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField select fullWidth label="Category" value={upload.category} onChange={(e) => setUpload((u) => ({ ...u, category: e.target.value }))}>
                {DOCUMENT_CATEGORIES.map((c) => (
                  <MenuItem key={c} value={c}>
                    {c.length <= 3 ? c.toUpperCase() : label(c)}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField select fullWidth label="Access Level" value={upload.accessLevel} onChange={(e) => setUpload((u) => ({ ...u, accessLevel: e.target.value }))}>
                {DOCUMENT_ACCESS_LEVELS.map((a) => (
                  <MenuItem key={a} value={a}>
                    {label(a)}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField
                select
                fullWidth
                label="Attach To"
                value={upload.entityType}
                onChange={(e) => setUpload((u) => ({ ...u, entityType: e.target.value, entityId: '' }))}
              >
                {DOCUMENT_ENTITY_TYPES.map((t) => (
                  <MenuItem key={t} value={t}>
                    {label(t)}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              {pickList ? (
                <TextField
                  select
                  fullWidth
                  label={label(upload.entityType)}
                  value={upload.entityId}
                  onChange={(e) => setUpload((u) => ({ ...u, entityId: e.target.value }))}
                  helperText={pickList.length === 0 ? `No ${upload.entityType}s exist yet` : undefined}
                >
                  {pickList.map((e) => (
                    <MenuItem key={e.id} value={String(e.id)}>
                      {e.name}
                    </MenuItem>
                  ))}
                </TextField>
              ) : (
                <TextField
                  fullWidth
                  label={`${label(upload.entityType)} ID`}
                  type="number"
                  value={upload.entityId}
                  inputProps={{ min: 1 }}
                  onChange={(e) => setUpload((u) => ({ ...u, entityId: e.target.value }))}
                />
              )}
            </Grid>
            <Grid size={12}>
              <FormControlLabel
                control={<Switch checked={upload.requiresApproval} onChange={(e) => setUpload((u) => ({ ...u, requiresApproval: e.target.checked }))} />}
                label="Requires approval before it is final"
              />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setUploadOpen(false)} disabled={uploading}>
            Cancel
          </Button>
          <Button variant="contained" onClick={handleUpload} disabled={!canUpload || uploading} startIcon={uploading ? <CircularProgress size={16} /> : <UploadIcon />}>
            {uploading ? 'Uploading…' : 'Upload'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Approve / reject dialog */}
      <Dialog open={!!decision} onClose={() => setDecision(null)} maxWidth="sm" fullWidth>
        <DialogTitle>
          {decision?.decision === 'approve' ? 'Approve' : 'Reject'} {decision?.doc.originalName}
        </DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            multiline
            minRows={3}
            label={decision?.decision === 'reject' ? 'Reason for rejection (required)' : 'Comments (optional)'}
            value={comments}
            onChange={(e) => setComments(e.target.value)}
            inputProps={{ maxLength: 1000 }}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDecision(null)}>Cancel</Button>
          <Button
            variant="contained"
            color={decision?.decision === 'approve' ? 'success' : 'error'}
            onClick={submitDecision}
            disabled={!!busyId || (decision?.decision === 'reject' && !comments.trim())}
          >
            {decision?.decision === 'approve' ? 'Approve' : 'Reject'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Delete dialog */}
      <Dialog open={!!deleting} onClose={() => setDeleting(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Delete document?</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 2 }}>
            <strong>{deleting?.originalName}</strong> will be removed. This is recorded in the audit log.
          </Typography>
          <TextField fullWidth label="Reason (optional)" value={deleteReason} onChange={(e) => setDeleteReason(e.target.value)} inputProps={{ maxLength: 500 }} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleting(null)}>Cancel</Button>
          <Button variant="contained" color="error" onClick={submitDelete} disabled={!!busyId}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default DocumentsPage;
