import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Grid,
  MenuItem,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { CloudUpload as UploadIcon } from '@mui/icons-material';
import { fundAPI, investorAPI } from '../../services/api';
import { DocumentItem, documentsAPI } from '../../services/reportingApi';

interface DocumentUploadDialogProps {
  open: boolean;
  onClose: () => void;
  onUploaded: (doc: DocumentItem) => void;
}

const CATEGORIES = [
  { value: 'kyc', label: 'KYC' },
  { value: 'aml', label: 'AML' },
  { value: 'legal', label: 'Legal' },
  { value: 'closing', label: 'Closing' },
  { value: 'transfer', label: 'Transfer' },
  { value: 'compliance', label: 'Compliance' },
  { value: 'financial', label: 'Financial' },
  { value: 'other', label: 'Other' },
];

const ACCESS_LEVELS = [
  { value: 'public', label: 'Public' },
  { value: 'internal', label: 'Internal' },
  { value: 'confidential', label: 'Confidential' },
  { value: 'restricted', label: 'Restricted' },
];

const UploadFormBody: React.FC<{
  onCancel?: () => void;
  onUploaded: (doc: DocumentItem) => void;
  inDialog?: boolean;
}> = ({ onCancel, onUploaded, inDialog = true }) => {
  const [file, setFile] = useState<File | null>(null);
  const [category, setCategory] = useState<string>('financial');
  const [entityType, setEntityType] = useState<'fund' | 'investor'>('fund');
  const [entityId, setEntityId] = useState<string>('');
  const [accessLevel, setAccessLevel] = useState<string>('internal');
  const [requiresApproval, setRequiresApproval] = useState<boolean>(true);
  const [tags, setTags] = useState<string>('');
  const [notes, setNotes] = useState<string>('');

  const [funds, setFunds] = useState<Array<{ id: number; name: string; code: string }>>([]);
  const [investors, setInvestors] = useState<Array<{ id: number; name: string }>>([]);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string>('');

  useEffect(() => {
    Promise.all([
      fundAPI.getAll({ limit: 100 }).catch(() => ({ data: { data: [] } })),
      investorAPI.getAll({ limit: 100 }).catch(() => ({ data: { data: [] } })),
    ]).then(([fundRes, invRes]) => {
      const fList = fundRes.data.data || [];
      const iList = invRes.data.data || [];
      setFunds(fList);
      setInvestors(iList);
      if (fList.length > 0) {
        setEntityId(String(fList[0].id));
      } else if (iList.length > 0) {
        setEntityType('investor');
        setEntityId(String(iList[0].id));
      }
    });
  }, []);

  const handleEntityTypeChange = (nextType: 'fund' | 'investor') => {
    setEntityType(nextType);
    const list = nextType === 'fund' ? funds : investors;
    setEntityId(list.length > 0 ? String(list[0].id) : '');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!file) {
      setError('Please choose a file to upload.');
      return;
    }
    if (!entityId) {
      setError(`Please select a ${entityType}.`);
      return;
    }

    const formData = new FormData();
    formData.append('document', file);
    formData.append('category', category);
    formData.append('entityType', entityType);
    formData.append('entityId', entityId);
    formData.append('accessLevel', accessLevel);
    formData.append('requiresApproval', String(requiresApproval));
    if (tags.trim()) formData.append('tags', tags.trim());
    if (notes.trim()) formData.append('notes', notes.trim());

    setSubmitting(true);
    try {
      const res = await documentsAPI.upload(formData);
      onUploaded(res.data.data);
    } catch (err: any) {
      setError(err?.message || 'Failed to upload document');
    } finally {
      setSubmitting(false);
    }
  };

  const entities = entityType === 'fund' ? funds : investors;

  return (
    <Box component="form" onSubmit={handleSubmit} sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {error && <Alert severity="error">{error}</Alert>}

      <Box
        sx={{
          border: '1px dashed',
          borderColor: 'divider',
          borderRadius: 1.5,
          p: 2.5,
          textAlign: 'center',
          bgcolor: 'action.hover',
        }}
      >
        <Button component="label" variant="outlined" startIcon={<UploadIcon />}>
          {file ? 'Change File' : 'Select File'}
          <input
            type="file"
            hidden
            accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.jpg,.jpeg,.png,.tiff,.txt,.json"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
          />
        </Button>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {file
            ? `${file.name} (${(file.size / 1024).toFixed(1)} KB)`
            : 'PDF, Office docs, CSV, TXT, PNG, or JPEG up to 50 MB'}
        </Typography>
      </Box>

      <Grid container spacing={2}>
        <Grid size={{ xs: 12, sm: 6 }}>
          <TextField
            select
            fullWidth
            size="small"
            label="Category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            required
          >
            {CATEGORIES.map((c) => (
              <MenuItem key={c.value} value={c.value}>{c.label}</MenuItem>
            ))}
          </TextField>
        </Grid>

        <Grid size={{ xs: 12, sm: 6 }}>
          <TextField
            select
            fullWidth
            size="small"
            label="Access Level"
            value={accessLevel}
            onChange={(e) => setAccessLevel(e.target.value)}
          >
            {ACCESS_LEVELS.map((a) => (
              <MenuItem key={a.value} value={a.value}>{a.label}</MenuItem>
            ))}
          </TextField>
        </Grid>

        <Grid size={{ xs: 12, sm: 6 }}>
          <TextField
            select
            fullWidth
            size="small"
            label="Linked To"
            value={entityType}
            onChange={(e) => handleEntityTypeChange(e.target.value as 'fund' | 'investor')}
            required
          >
            <MenuItem value="fund">Fund</MenuItem>
            <MenuItem value="investor">Investor</MenuItem>
          </TextField>
        </Grid>

        <Grid size={{ xs: 12, sm: 6 }}>
          <TextField
            select
            fullWidth
            size="small"
            label={entityType === 'fund' ? 'Fund' : 'Investor'}
            value={entityId}
            onChange={(e) => setEntityId(e.target.value)}
            required
          >
            {entities.map((ent: any) => (
              <MenuItem key={ent.id} value={String(ent.id)}>
                {ent.code ? `${ent.name} (${ent.code})` : ent.name}
              </MenuItem>
            ))}
          </TextField>
        </Grid>

        <Grid size={{ xs: 12 }}>
          <TextField
            fullWidth
            size="small"
            label="Tags (comma-separated)"
            placeholder="e.g. kyc, 2025, signed"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
          />
        </Grid>

        <Grid size={{ xs: 12 }}>
          <TextField
            fullWidth
            size="small"
            multiline
            rows={2}
            label="Notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Grid>

        <Grid size={{ xs: 12 }}>
          <FormControlLabel
            control={
              <Switch
                checked={requiresApproval}
                onChange={(e) => setRequiresApproval(e.target.checked)}
              />
            }
            label="Requires Manager Approval"
          />
        </Grid>
      </Grid>

      {inDialog ? (
        <DialogActions sx={{ px: 0 }}>
          {onCancel && <Button onClick={onCancel} disabled={submitting}>Cancel</Button>}
          <Button type="submit" variant="contained" disabled={submitting || !file || !entityId}>
            {submitting ? 'Uploading...' : 'Upload Document'}
          </Button>
        </DialogActions>
      ) : (
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1.5, pt: 1 }}>
          {onCancel && <Button onClick={onCancel} disabled={submitting}>Cancel</Button>}
          <Button type="submit" variant="contained" disabled={submitting || !file || !entityId}>
            {submitting ? 'Uploading...' : 'Upload Document'}
          </Button>
        </Box>
      )}
    </Box>
  );
};

export const DocumentUploadDialog: React.FC<DocumentUploadDialogProps> = ({
  open,
  onClose,
  onUploaded,
}) => (
  <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
    <DialogTitle>Upload Document</DialogTitle>
    <DialogContent dividers>
      <UploadFormBody
        inDialog
        onCancel={onClose}
        onUploaded={(doc) => {
          onUploaded(doc);
          onClose();
        }}
      />
    </DialogContent>
  </Dialog>
);

export const DocumentUploadPage: React.FC = () => {
  const navigate = useNavigate();
  return (
    <Box sx={{ p: 2, maxWidth: 720, mx: 'auto' }}>
      <Typography variant="h4" fontWeight={700} sx={{ mb: 2 }}>
        Upload Document
      </Typography>
      <Card>
        <CardContent>
          <UploadFormBody
            inDialog={false}
            onCancel={() => navigate('/documents')}
            onUploaded={() => navigate('/documents')}
          />
        </CardContent>
      </Card>
    </Box>
  );
};

export default DocumentUploadDialog;
