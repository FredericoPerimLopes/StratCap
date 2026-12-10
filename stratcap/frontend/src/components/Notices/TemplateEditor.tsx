// Edits one notice template beside a live preview merged with a real capital call or distribution.
import React, { useEffect, useRef, useState } from 'react';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Switch, TextField,
  Tooltip, Typography,
} from '@mui/material';
import { capitalActivityAPI } from '../../services/api';
import { noticeAPI, NoticeTemplate, NoticeType, TemplateCatalog } from '../../services/noticeApi';
import { errorText } from '../CreditFacility/creditShared';

export interface EditorTarget {
  type: NoticeType;
  label: string;
  /** The fund the template is for; null for the default used by every fund without its own. */
  fundId: number | null;
  scopeName: string;
  /** The stored template being edited, or none when this saves a new one. */
  existing?: NoticeTemplate;
  /** The text in effect now, which a new template starts from. */
  start: { subject: string; body: string };
}

interface Props {
  target: EditorTarget;
  fields: TemplateCatalog['fields'];
  canEdit: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}

const TemplateEditor: React.FC<Props> = ({ target, fields, canEdit, onClose, onSaved }) => {
  const [subject, setSubject] = useState(target.existing?.subject ?? target.start.subject);
  const [body, setBody] = useState(target.existing?.body ?? target.start.body);
  const [isActive, setIsActive] = useState(target.existing?.isActive ?? true);
  const [activities, setActivities] = useState<any[]>([]);
  const [activityId, setActivityId] = useState<number | ''>('');
  const [allocationId, setAllocationId] = useState<number | ''>('');
  const [preview, setPreview] = useState<any>();
  const [previewError, setPreviewError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const bodyInput = useRef<HTMLTextAreaElement>(null);

  const eventType = target.type === 'distribution' ? 'distribution' : 'capital_call';
  const what = eventType === 'distribution' ? 'distribution' : 'capital call';

  useEffect(() => {
    capitalActivityAPI
      .getAll({ eventType, limit: 100, ...(target.fundId ? { fundId: target.fundId } : {}) })
      .then(({ data }) => {
        const list: any[] = data.data || [];
        setActivities(list);
        if (list.length) setActivityId(list[0].id);
      })
      .catch(() => setActivities([]));
  }, [eventType, target.fundId]);

  // The preview follows the text a moment after typing stops.
  useEffect(() => {
    if (!activityId) return undefined;
    const timer = setTimeout(() => {
      noticeAPI
        .preview({ type: target.type, subject: subject || ' ', body: body || ' ', activityId, ...(allocationId ? { allocationId } : {}) })
        .then(({ data }) => {
          setPreview(data.data);
          setPreviewError('');
        })
        .catch((e) => setPreviewError(errorText(e)));
    }, 500);
    return () => clearTimeout(timer);
  }, [target.type, subject, body, activityId, allocationId]);

  const insert = (name: string) => {
    const token = `{{${name}}}`;
    const input = bodyInput.current;
    const at = input ? input.selectionStart ?? body.length : body.length;
    setBody(`${body.slice(0, at)}${token}${body.slice(input ? input.selectionEnd ?? at : at)}`);
    if (input) {
      requestAnimationFrame(() => {
        input.focus();
        input.setSelectionRange(at + token.length, at + token.length);
      });
    }
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      if (target.existing) {
        await noticeAPI.updateTemplate(target.existing.id, { subject, body, isActive });
      } else {
        await noticeAPI.createTemplate({ type: target.type, fundId: target.fundId, subject, body });
      }
      onSaved(`${target.label} template for ${target.scopeName} saved`);
    } catch (e) {
      setError(errorText(e));
    }
    setSaving(false);
  };

  return (
    <Dialog open onClose={onClose} maxWidth="xl" fullWidth>
      <DialogTitle>{target.label} · {target.scopeName}</DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <Box display="flex" flexWrap="wrap" gap={3}>
          <Box sx={{ flex: '1 1 420px', minWidth: 0 }}>
            <TextField id="templateSubject" label="Subject" fullWidth size="small" value={subject} disabled={!canEdit}
              onChange={(e) => setSubject(e.target.value)} sx={{ mb: 2 }} />
            <TextField id="templateBody" label="Message" fullWidth multiline minRows={14} maxRows={24} value={body} disabled={!canEdit}
              onChange={(e) => setBody(e.target.value)} inputRef={bodyInput}
              helperText="Plain text. Leave a blank line between paragraphs. Merge fields in double braces are filled in for each investor." />
            {target.existing && (
              <FormControlLabel sx={{ mt: 1 }} label="In use (switch off to fall back to the default text without deleting this one)"
                control={<Switch checked={isActive} disabled={!canEdit} onChange={(e) => setIsActive(e.target.checked)} />} />
            )}
            <Typography variant="subtitle2" sx={{ mt: 2, mb: 1 }}>Merge fields (click to insert)</Typography>
            <Box display="flex" flexWrap="wrap" gap={0.5}>
              {fields.map((field) => (
                <Tooltip key={field.name} title={field.description}>
                  <Chip size="small" variant="outlined" color={field.block ? 'primary' : 'default'} label={`{{${field.name}}}`}
                    disabled={!canEdit} onClick={() => insert(field.name)} />
                </Tooltip>
              ))}
            </Box>
          </Box>

          <Box sx={{ flex: '1 1 460px', minWidth: 0 }}>
            <Typography variant="subtitle2" sx={{ mb: 1 }}>Preview with a real {what}</Typography>
            {activities.length === 0 ? (
              <Alert severity="info">There is no {what}{target.fundId ? ' in this fund' : ''} to preview with yet. Create one and the preview appears here.</Alert>
            ) : (
              <>
                <Box display="flex" gap={2} sx={{ mb: 2 }}>
                  <TextField id="previewActivity" select size="small" label={what === 'distribution' ? 'Distribution' : 'Capital call'} value={activityId} sx={{ flex: 1 }}
                    onChange={(e) => { setActivityId(Number(e.target.value)); setAllocationId(''); }}>
                    {activities.map((activity) => (
                      <MenuItem key={activity.id} value={activity.id}>{activity.eventNumber} · {activity.fund?.name ?? ''}</MenuItem>
                    ))}
                  </TextField>
                  <TextField id="previewInvestor" select size="small" label="Investor" sx={{ flex: 1 }}
                    value={allocationId || preview?.allocationId || ''} onChange={(e) => setAllocationId(Number(e.target.value))}>
                    {(preview?.allocations ?? []).map((allocation: any) => (
                      <MenuItem key={allocation.id} value={allocation.id}>{allocation.investor}</MenuItem>
                    ))}
                  </TextField>
                </Box>
                {previewError && <Alert severity="warning" sx={{ mb: 1 }}>{previewError}</Alert>}
                {preview && (
                  <>
                    <Typography variant="caption" color="textSecondary">To</Typography>
                    <Typography sx={{ mb: 1 }} color={preview.to ? 'textPrimary' : 'error'}>{preview.to ?? 'This investor has no contact email'}</Typography>
                    <Typography variant="caption" color="textSecondary">Subject</Typography>
                    <Typography id="previewSubject" sx={{ mb: 1, fontWeight: 600 }}>{preview.subject}</Typography>
                    {/* sandbox with no permissions: the preview is shown, never run. */}
                    <iframe title="Notice preview" id="previewBody" sandbox="" srcDoc={preview.html}
                      style={{ width: '100%', height: 460, border: '1px solid #cbd2d9', borderRadius: 4, background: '#fff' }} />
                    <Typography variant="caption" color="textSecondary">
                      The notice PDF for the investor is attached to every notice and reminder.
                    </Typography>
                  </>
                )}
              </>
            )}
          </Box>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{canEdit ? 'Cancel' : 'Close'}</Button>
        {canEdit && (
          <Button id="saveTemplate" variant="contained" disabled={saving || !subject.trim() || !body.trim()} onClick={save}>
            Save template
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
};

export default TemplateEditor;
