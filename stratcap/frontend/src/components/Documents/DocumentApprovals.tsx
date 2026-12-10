import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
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
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import {
  ArrowBack as BackIcon,
  CheckCircle as ApproveIcon,
  Cancel as RejectIcon,
  Download as DownloadIcon,
} from '@mui/icons-material';
import { useAppSelector } from '../../hooks/redux';
import { DocumentItem, documentsAPI, saveBlob } from '../../services/reportingApi';

const DocumentApprovals: React.FC = () => {
  const userRole = useAppSelector((state) => state.auth.user?.role);
  const canManage = userRole === 'manager' || userRole === 'admin';

  const [pending, setPending] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [notice, setNotice] = useState<string>('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<DocumentItem | null>(null);
  const [rejectComments, setRejectComments] = useState<string>('');

  const loadPending = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await documentsAPI.getPendingApprovals();
      setPending(res.data.data || []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load pending approvals');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPending();
  }, [loadPending]);

  const handleDecision = async (doc: DocumentItem, decision: 'approve' | 'reject', comments?: string) => {
    setBusyId(doc.id);
    setError('');
    try {
      await documentsAPI.approve(doc.id, { decision, comments });
      setNotice(`Document "${doc.originalName}" ${decision}d.`);
      setRejectTarget(null);
      setRejectComments('');
      await loadPending();
    } catch (err: any) {
      setError(err?.message || `Failed to ${decision} document`);
    } finally {
      setBusyId(null);
    }
  };

  const handleDownload = async (doc: DocumentItem) => {
    try {
      const res = await documentsAPI.download(doc.id);
      saveBlob(res.data, doc.originalName || doc.fileName);
    } catch (err: any) {
      setError(err?.message || 'Failed to download document');
    }
  };

  return (
    <Box sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 3 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Button component={Link} to="/documents" startIcon={<BackIcon />} size="small" sx={{ mb: 1 }}>
            Back to Documents
          </Button>
          <Typography variant="h4" fontWeight={700}>
            Pending Document Approvals
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Review and approve or reject uploaded compliance, KYC, and legal documents
          </Typography>
        </Box>
      </Box>

      {!canManage && (
        <Alert severity="info">
          Only managers and administrators can approve or reject documents.
        </Alert>
      )}
      {error && <Alert severity="error" onClose={() => setError('')}>{error}</Alert>}
      {notice && <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>}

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
                    <TableCell>Entity</TableCell>
                    <TableCell>Uploaded By</TableCell>
                    <TableCell>Uploaded On</TableCell>
                    <TableCell align="right">Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {pending.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} align="center" sx={{ py: 4, color: 'text.secondary' }}>
                        No documents pending approval.
                      </TableCell>
                    </TableRow>
                  ) : (
                    pending.map((doc) => (
                      <TableRow key={doc.id} hover>
                        <TableCell sx={{ fontWeight: 600 }}>{doc.originalName}</TableCell>
                        <TableCell>
                          <Chip size="small" label={doc.category.toUpperCase()} variant="outlined" />
                        </TableCell>
                        <TableCell>{doc.entityName || `${doc.entityType} #${doc.entityId}`}</TableCell>
                        <TableCell>{doc.uploaderName || `User #${doc.uploadedBy}`}</TableCell>
                        <TableCell>{new Date(doc.uploadDate).toLocaleDateString()}</TableCell>
                        <TableCell align="right">
                          <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
                            <Button
                              size="small"
                              variant="outlined"
                              startIcon={<DownloadIcon />}
                              onClick={() => handleDownload(doc)}
                            >
                              Download
                            </Button>
                            {canManage && (
                              <>
                                <Button
                                  size="small"
                                  variant="contained"
                                  color="success"
                                  startIcon={<ApproveIcon />}
                                  disabled={busyId === doc.id}
                                  onClick={() => handleDecision(doc, 'approve')}
                                >
                                  Approve
                                </Button>
                                <Button
                                  size="small"
                                  variant="outlined"
                                  color="error"
                                  startIcon={<RejectIcon />}
                                  disabled={busyId === doc.id}
                                  onClick={() => {
                                    setRejectTarget(doc);
                                    setRejectComments('');
                                  }}
                                >
                                  Reject
                                </Button>
                              </>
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
            label="Rejection Comments"
            value={rejectComments}
            onChange={(e) => setRejectComments(e.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRejectTarget(null)}>Cancel</Button>
          <Button
            variant="contained"
            color="error"
            onClick={() => rejectTarget && handleDecision(rejectTarget, 'reject', rejectComments.trim() || undefined)}
          >
            Confirm Reject
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default DocumentApprovals;
