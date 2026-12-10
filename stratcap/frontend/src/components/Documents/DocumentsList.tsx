import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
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
  Grid,
  IconButton,
  MenuItem,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  CloudUpload as UploadIcon,
  Download as DownloadIcon,
  CheckCircle as ApproveIcon,
  Cancel as RejectIcon,
  Delete as DeleteIcon,
  FactCheck as ApprovalsIcon,
  Refresh as RefreshIcon,
} from '@mui/icons-material';
import { useAppSelector } from '../../hooks/redux';
import { DocumentItem, documentsAPI, saveBlob } from '../../services/reportingApi';
import DocumentUploadDialog from './DocumentUploadDialog';

const formatBytes = (bytes: number): string => {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const statusColor = (status: string): 'success' | 'warning' | 'error' | 'default' | 'info' => {
  switch (status) {
    case 'approved':
      return 'success';
    case 'pending':
      return 'warning';
    case 'rejected':
      return 'error';
    case 'processing':
      return 'info';
    default:
      return 'default';
  }
};

const DocumentsList: React.FC = () => {
  const { id: routeDocId } = useParams<{ id?: string }>();
  const userRole = useAppSelector((state) => state.auth.user?.role);
  const canManage = userRole === 'manager' || userRole === 'admin';
  const canWrite = userRole !== 'viewer';

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [notice, setNotice] = useState<string>('');

  const [searchQ, setSearchQ] = useState<string>('');
  const [category, setCategory] = useState<string>('');
  const [entityType, setEntityType] = useState<string>('');
  const [status, setStatus] = useState<string>('');

  const [uploadOpen, setUploadOpen] = useState<boolean>(false);
  const [selectedDoc, setSelectedDoc] = useState<DocumentItem | null>(null);
  const [rejectTarget, setRejectTarget] = useState<DocumentItem | null>(null);
  const [rejectComments, setRejectComments] = useState<string>('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params: Record<string, any> = { limit: 100 };
      if (searchQ.trim()) params.q = searchQ.trim();
      if (category) params.category = category;
      if (entityType) params.entityType = entityType;
      if (status) params.status = status;

      const [listRes, statsRes] = await Promise.all([
        documentsAPI.list(params),
        documentsAPI.getStatistics(),
      ]);
      setDocuments(listRes.data.data || []);
      setStats(statsRes.data.data || null);
    } catch (err: any) {
      setError(err?.message || 'Failed to load documents');
    } finally {
      setLoading(false);
    }
  }, [searchQ, category, entityType, status]);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  useEffect(() => {
    if (routeDocId) {
      documentsAPI
        .getById(routeDocId)
        .then((res) => setSelectedDoc(res.data.data))
        .catch(() => undefined);
    }
  }, [routeDocId]);

  const handleDownload = async (doc: DocumentItem) => {
    setBusyId(doc.id);
    setError('');
    try {
      const res = await documentsAPI.download(doc.id);
      saveBlob(res.data, doc.originalName || doc.fileName);
    } catch (err: any) {
      setError(err?.message || 'Failed to download document');
    } finally {
      setBusyId(null);
    }
  };

  const handleApprove = async (doc: DocumentItem) => {
    setBusyId(doc.id);
    setError('');
    try {
      await documentsAPI.approve(doc.id, { decision: 'approve' });
      setNotice(`Approved "${doc.originalName}"`);
      await loadDocuments();
    } catch (err: any) {
      setError(err?.message || 'Failed to approve document');
    } finally {
      setBusyId(null);
    }
  };

  const handleRejectConfirm = async () => {
    if (!rejectTarget) return;
    setBusyId(rejectTarget.id);
    setError('');
    try {
      await documentsAPI.approve(rejectTarget.id, {
        decision: 'reject',
        comments: rejectComments.trim() || undefined,
      });
      setNotice(`Rejected "${rejectTarget.originalName}"`);
      setRejectTarget(null);
      setRejectComments('');
      await loadDocuments();
    } catch (err: any) {
      setError(err?.message || 'Failed to reject document');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (doc: DocumentItem) => {
    setBusyId(doc.id);
    setError('');
    try {
      await documentsAPI.delete(doc.id);
      setNotice(`Deleted "${doc.originalName}"`);
      if (selectedDoc?.id === doc.id) setSelectedDoc(null);
      await loadDocuments();
    } catch (err: any) {
      setError(err?.message || 'Failed to delete document');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Box sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 3 }}>
      {/* Header */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h4" fontWeight={700}>
            Documents
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Manage fund &amp; investor KYC, legal, closing, compliance, and financial documents
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1.5 }}>
          <Button
            component={Link}
            to="/documents/approvals"
            variant="outlined"
            startIcon={<ApprovalsIcon />}
          >
            Pending Approvals {stats?.pendingApprovals ? `(${stats.pendingApprovals})` : ''}
          </Button>
          <Button variant="outlined" startIcon={<RefreshIcon />} onClick={loadDocuments} disabled={loading}>
            Refresh
          </Button>
          {canWrite && (
            <Button variant="contained" startIcon={<UploadIcon />} onClick={() => setUploadOpen(true)}>
              Upload Document
            </Button>
          )}
        </Box>
      </Box>

      {/* Summary Stats */}
      {stats && (
        <Grid container spacing={2}>
          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card>
              <CardContent>
                <Typography variant="caption" color="text.secondary">Total Documents</Typography>
                <Typography variant="h5" fontWeight={700}>{stats.total}</Typography>
              </CardContent>
            </Card>
          </Grid>
          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card>
              <CardContent>
                <Typography variant="caption" color="text.secondary">Pending Approval</Typography>
                <Typography variant="h5" fontWeight={700} color="warning.main">
                  {stats.pendingApprovals}
                </Typography>
              </CardContent>
            </Card>
          </Grid>
          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card>
              <CardContent>
                <Typography variant="caption" color="text.secondary">Approved</Typography>
                <Typography variant="h5" fontWeight={700} color="success.main">
                  {stats.byStatus?.approved || 0}
                </Typography>
              </CardContent>
            </Card>
          </Grid>
          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card>
              <CardContent>
                <Typography variant="caption" color="text.secondary">Total Storage</Typography>
                <Typography variant="h5" fontWeight={700}>{formatBytes(stats.totalSize)}</Typography>
              </CardContent>
            </Card>
          </Grid>
        </Grid>
      )}

      {/* Filter Bar */}
      <Card>
        <CardContent>
          <Grid container spacing={2} alignItems="center">
            <Grid size={{ xs: 12, sm: 6, md: 4 }}>
              <TextField
                fullWidth
                size="small"
                label="Search by filename"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
              />
            </Grid>
            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <TextField
                select
                fullWidth
                size="small"
                label="Category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <MenuItem value="">All Categories</MenuItem>
                <MenuItem value="kyc">KYC</MenuItem>
                <MenuItem value="aml">AML</MenuItem>
                <MenuItem value="legal">Legal</MenuItem>
                <MenuItem value="closing">Closing</MenuItem>
                <MenuItem value="transfer">Transfer</MenuItem>
                <MenuItem value="compliance">Compliance</MenuItem>
                <MenuItem value="financial">Financial</MenuItem>
                <MenuItem value="other">Other</MenuItem>
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, sm: 6, md: 2 }}>
              <TextField
                select
                fullWidth
                size="small"
                label="Entity Type"
                value={entityType}
                onChange={(e) => setEntityType(e.target.value)}
              >
                <MenuItem value="">All Entities</MenuItem>
                <MenuItem value="fund">Fund</MenuItem>
                <MenuItem value="investor">Investor</MenuItem>
                <MenuItem value="commitment">Commitment</MenuItem>
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <TextField
                select
                fullWidth
                size="small"
                label="Status"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                <MenuItem value="">All Statuses</MenuItem>
                <MenuItem value="pending">Pending</MenuItem>
                <MenuItem value="approved">Approved</MenuItem>
                <MenuItem value="rejected">Rejected</MenuItem>
                <MenuItem value="archived">Archived</MenuItem>
              </TextField>
            </Grid>
          </Grid>
        </CardContent>
      </Card>

      {error && <Alert severity="error" onClose={() => setError('')}>{error}</Alert>}
      {notice && <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>}

      {/* Documents Table */}
      <Card>
        <CardContent>
          {loading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 5 }}>
              <CircularProgress />
            </Box>
          ) : (
            <TableContainer component={Paper} variant="outlined">
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Document</TableCell>
                    <TableCell>Category</TableCell>
                    <TableCell>Linked Entity</TableCell>
                    <TableCell>Size</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell>Uploaded</TableCell>
                    <TableCell align="right">Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {documents.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} align="center" sx={{ py: 4, color: 'text.secondary' }}>
                        No documents found. Click &ldquo;Upload Document&rdquo; to add one.
                      </TableCell>
                    </TableRow>
                  ) : (
                    documents.map((doc) => (
                      <TableRow key={doc.id} hover>
                        <TableCell>
                          <Typography
                            variant="body2"
                            fontWeight={600}
                            sx={{ cursor: 'pointer', color: 'primary.main' }}
                            onClick={() => setSelectedDoc(doc)}
                          >
                            {doc.originalName}
                          </Typography>
                          {doc.tags?.length > 0 && (
                            <Box sx={{ display: 'flex', gap: 0.5, mt: 0.5, flexWrap: 'wrap' }}>
                              {doc.tags.map((t) => (
                                <Chip key={t} label={t} size="small" variant="outlined" />
                              ))}
                            </Box>
                          )}
                        </TableCell>
                        <TableCell>
                          <Chip size="small" label={doc.category.toUpperCase()} variant="outlined" />
                        </TableCell>
                        <TableCell>
                          <Typography variant="body2">{doc.entityName || `${doc.entityType} #${doc.entityId}`}</Typography>
                          <Typography variant="caption" color="text.secondary">{doc.entityType}</Typography>
                        </TableCell>
                        <TableCell>{formatBytes(doc.fileSize)}</TableCell>
                        <TableCell>
                          <Chip size="small" label={doc.status} color={statusColor(doc.status)} />
                        </TableCell>
                        <TableCell>
                          <Typography variant="body2">{new Date(doc.uploadDate).toLocaleDateString()}</Typography>
                          {doc.uploaderName && (
                            <Typography variant="caption" color="text.secondary">{doc.uploaderName}</Typography>
                          )}
                        </TableCell>
                        <TableCell align="right">
                          <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 0.5 }}>
                            <Tooltip title="Download">
                              <span>
                                <IconButton
                                  size="small"
                                  disabled={busyId === doc.id}
                                  onClick={() => handleDownload(doc)}
                                >
                                  <DownloadIcon fontSize="small" />
                                </IconButton>
                              </span>
                            </Tooltip>
                            {canManage && doc.status === 'pending' && (
                              <>
                                <Tooltip title="Approve">
                                  <span>
                                    <IconButton
                                      size="small"
                                      color="success"
                                      disabled={busyId === doc.id}
                                      onClick={() => handleApprove(doc)}
                                    >
                                      <ApproveIcon fontSize="small" />
                                    </IconButton>
                                  </span>
                                </Tooltip>
                                <Tooltip title="Reject">
                                  <span>
                                    <IconButton
                                      size="small"
                                      color="warning"
                                      disabled={busyId === doc.id}
                                      onClick={() => {
                                        setRejectTarget(doc);
                                        setRejectComments('');
                                      }}
                                    >
                                      <RejectIcon fontSize="small" />
                                    </IconButton>
                                  </span>
                                </Tooltip>
                              </>
                            )}
                            {canManage && (
                              <Tooltip title="Delete">
                                <span>
                                  <IconButton
                                    size="small"
                                    color="error"
                                    disabled={busyId === doc.id}
                                    onClick={() => handleDelete(doc)}
                                  >
                                    <DeleteIcon fontSize="small" />
                                  </IconButton>
                                </span>
                              </Tooltip>
                            )}
                          </Box>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </CardContent>
      </Card>

      {/* Upload Dialog */}
      <DocumentUploadDialog
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onUploaded={(doc) => {
          setNotice(`Uploaded "${doc.originalName}"`);
          loadDocuments();
        }}
      />

      {/* Reject Reason Dialog */}
      <Dialog open={Boolean(rejectTarget)} onClose={() => setRejectTarget(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Reject Document</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 2 }}>
            Rejecting &ldquo;{rejectTarget?.originalName}&rdquo;
          </Typography>
          <TextField
            fullWidth
            multiline
            rows={3}
            label="Reason / Comments"
            value={rejectComments}
            onChange={(e) => setRejectComments(e.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRejectTarget(null)}>Cancel</Button>
          <Button variant="contained" color="error" onClick={handleRejectConfirm}>
            Reject
          </Button>
        </DialogActions>
      </Dialog>

      {/* Document Detail Dialog */}
      <Dialog open={Boolean(selectedDoc)} onClose={() => setSelectedDoc(null)} maxWidth="sm" fullWidth>
        <DialogTitle>{selectedDoc?.originalName}</DialogTitle>
        <DialogContent dividers>
          {selectedDoc && (
            <Grid container spacing={1.5}>
              <Grid size={{ xs: 6 }}>
                <Typography variant="caption" color="text.secondary">Category</Typography>
                <Typography variant="body2">{selectedDoc.category.toUpperCase()}</Typography>
              </Grid>
              <Grid size={{ xs: 6 }}>
                <Typography variant="caption" color="text.secondary">Status</Typography>
                <Box><Chip size="small" label={selectedDoc.status} color={statusColor(selectedDoc.status)} /></Box>
              </Grid>
              <Grid size={{ xs: 6 }}>
                <Typography variant="caption" color="text.secondary">Linked Entity</Typography>
                <Typography variant="body2">{selectedDoc.entityName}</Typography>
              </Grid>
              <Grid size={{ xs: 6 }}>
                <Typography variant="caption" color="text.secondary">Size / Type</Typography>
                <Typography variant="body2">{formatBytes(selectedDoc.fileSize)} ({selectedDoc.mimeType})</Typography>
              </Grid>
              <Grid size={{ xs: 6 }}>
                <Typography variant="caption" color="text.secondary">Uploaded By</Typography>
                <Typography variant="body2">{selectedDoc.uploaderName || `User #${selectedDoc.uploadedBy}`}</Typography>
              </Grid>
              <Grid size={{ xs: 6 }}>
                <Typography variant="caption" color="text.secondary">Access Level</Typography>
                <Typography variant="body2">{selectedDoc.accessLevel}</Typography>
              </Grid>
              {selectedDoc.approverName && (
                <Grid size={{ xs: 12 }}>
                  <Typography variant="caption" color="text.secondary">Reviewed By</Typography>
                  <Typography variant="body2">
                    {selectedDoc.approverName}
                    {selectedDoc.approvedAt ? ` on ${new Date(selectedDoc.approvedAt).toLocaleString()}` : ''}
                  </Typography>
                </Grid>
              )}
              {selectedDoc.rejectionReason && (
                <Grid size={{ xs: 12 }}>
                  <Alert severity="warning">Rejection reason: {selectedDoc.rejectionReason}</Alert>
                </Grid>
              )}
              {selectedDoc.notes && (
                <Grid size={{ xs: 12 }}>
                  <Typography variant="caption" color="text.secondary">Notes</Typography>
                  <Typography variant="body2">{selectedDoc.notes}</Typography>
                </Grid>
              )}
            </Grid>
          )}
        </DialogContent>
        <DialogActions>
          {selectedDoc && (
            <Button startIcon={<DownloadIcon />} onClick={() => handleDownload(selectedDoc)}>
              Download
            </Button>
          )}
          <Button onClick={() => setSelectedDoc(null)}>Close</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default DocumentsList;
