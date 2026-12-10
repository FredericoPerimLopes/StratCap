// Notice templates per fund (or the default for all funds), and each fund's wire instructions.
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Card, CardActions, CardContent, Chip, LinearProgress, MenuItem, Paper, TextField, Typography,
} from '@mui/material';
import { useSnackbar } from 'notistack';
import { fundAPI } from '../../services/api';
import { useAppSelector } from '../../hooks/redux';
import { noticeAPI, NoticeTemplate, TemplateCatalog, WireInstructions } from '../../services/noticeApi';
import { errorText } from '../CreditFacility/creditShared';
import TemplateEditor, { EditorTarget } from './TemplateEditor';

const WIRE_FIELDS: Array<[keyof WireInstructions, string]> = [
  ['bankName', 'Bank'],
  ['bankAddress', 'Bank address'],
  ['accountName', 'Account name'],
  ['accountNumber', 'Account number'],
  ['routingNumber', 'ABA / routing number'],
  ['swiftCode', 'SWIFT / BIC'],
  ['iban', 'IBAN'],
  ['reference', 'Reference (blank uses the call number and investor name)'],
  ['notes', 'Further instructions'],
];

const WireInstructionsCard: React.FC<{ fundId: number; fundName: string; canEdit: boolean }> = ({ fundId, fundName, canEdit }) => {
  const { enqueueSnackbar } = useSnackbar();
  const [wire, setWire] = useState<WireInstructions>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setWire(undefined);
    noticeAPI.wireInstructions(fundId)
      .then(({ data }) => { setWire(data.data.wireInstructions || {}); setError(''); })
      .catch((e) => setError(errorText(e)));
  }, [fundId]);

  const save = async () => {
    setSaving(true);
    try {
      // The server replaces the whole set, so a field cleared here is removed there.
      setWire((await noticeAPI.saveWireInstructions(fundId, wire ?? {})).data.data.wireInstructions);
      enqueueSnackbar(`Wire instructions for ${fundName} saved`, { variant: 'success' });
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
    setSaving(false);
  };

  return (
    <Paper sx={{ p: 2, mt: 3 }}>
      <Typography variant="h6">Wire instructions · {fundName}</Typography>
      <Typography color="textSecondary" sx={{ mb: 2 }}>
        Quoted in capital call notices, payment reminders and the notice PDF wherever the template has {'{{wireInstructions}}'}.
      </Typography>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {!wire && !error && <LinearProgress />}
      {wire && (
        <>
          <Box display="grid" gap={2} sx={{ gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' } }}>
            {WIRE_FIELDS.map(([key, label]) => (
              <TextField key={key} id={`wire-${key}`} size="small" label={label} value={wire[key] ?? ''} disabled={!canEdit}
                onChange={(e) => setWire({ ...wire, [key]: e.target.value })} />
            ))}
          </Box>
          {canEdit && (
            <Button id="saveWire" variant="contained" sx={{ mt: 2 }} disabled={saving} onClick={save}>Save wire instructions</Button>
          )}
        </>
      )}
    </Paper>
  );
};

const NoticeTemplates: React.FC = () => {
  const { enqueueSnackbar } = useSnackbar();
  const role = useAppSelector((state) => state.auth.user?.role);
  const canEdit = role === 'admin' || role === 'manager';
  const [catalog, setCatalog] = useState<TemplateCatalog>();
  const [funds, setFunds] = useState<any[]>([]);
  const [scope, setScope] = useState<number | 'default'>('default');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<EditorTarget>();

  const reload = useCallback(async () => {
    try {
      setCatalog((await noticeAPI.templates()).data.data);
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    reload();
    fundAPI.getAll({ limit: 100 }).then(({ data }) => setFunds(data.data || [])).catch(() => setFunds([]));
  }, [reload]);

  if (error) return <Alert severity="error">{error}</Alert>;
  if (!catalog) return <LinearProgress />;

  const fund = scope === 'default' ? undefined : funds.find((f) => f.id === scope);
  const scopeName = fund ? fund.name : 'all funds (default)';
  const stored = (type: string, fundId: number | null): NoticeTemplate | undefined =>
    catalog.templates.find((template) => template.type === type && template.fundId === fundId);

  const remove = async (template: NoticeTemplate, label: string) => {
    if (!window.confirm(`Delete the ${label.toLowerCase()} template for ${scopeName}? Notices go back to the ${fund ? 'default' : 'built-in'} text.`)) return;
    try {
      await noticeAPI.deleteTemplate(template.id);
      enqueueSnackbar('Template deleted', { variant: 'success' });
      await reload();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="flex-start" flexWrap="wrap" gap={2} sx={{ mb: 3 }}>
        <Box>
          <Typography variant="h4" component="h1">Notice Templates</Typography>
          <Typography color="textSecondary">
            The emails investors receive for capital calls, distributions and payment reminders. A fund uses its own template,
            then the default, then the built-in text.
          </Typography>
        </Box>
        <TextField id="templateScope" select size="small" label="Templates for" value={scope} sx={{ minWidth: 260 }}
          onChange={(e) => setScope(e.target.value === 'default' ? 'default' : Number(e.target.value))}>
          <MenuItem value="default">All funds (default)</MenuItem>
          {funds.map((f) => <MenuItem key={f.id} value={f.id}>{f.name}</MenuItem>)}
        </TextField>
      </Box>
      {!canEdit && <Alert severity="info" sx={{ mb: 2 }}>Only managers and administrators can change templates and wire instructions.</Alert>}

      <Box display="grid" gap={2} sx={{ gridTemplateColumns: { xs: '1fr', lg: 'repeat(3, 1fr)' } }}>
        {catalog.types.map(({ type, label, builtIn }) => {
          const own = stored(type, fund ? fund.id : null);
          const fallback = fund ? stored(type, null) : undefined;
          const inherited = fallback?.isActive ? fallback : undefined;
          const inEffect = own?.isActive ? own : inherited ?? builtIn;
          const source = own?.isActive
            ? fund ? "This fund's own template" : 'Default template'
            : inherited ? 'Default template' : 'Built-in text';
          return (
            <Card key={type} data-template-type={type}>
              <CardContent>
                <Box display="flex" justifyContent="space-between" alignItems="center" gap={1} sx={{ mb: 1 }}>
                  <Typography variant="h6">{label}</Typography>
                  <Chip size="small" color={own?.isActive ? 'primary' : 'default'} label={source} />
                </Box>
                {own && !own.isActive && <Alert severity="info" sx={{ mb: 1 }}>The template saved here is switched off.</Alert>}
                <Typography variant="caption" color="textSecondary">Subject</Typography>
                <Typography sx={{ mb: 1, wordBreak: 'break-word' }}>{inEffect.subject}</Typography>
                <Typography variant="caption" color="textSecondary">Message</Typography>
                <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto', wordBreak: 'break-word' }}>
                  {inEffect.body}
                </Typography>
              </CardContent>
              <CardActions>
                <Button
                  size="small"
                  onClick={() => setEditing({
                    type, label, fundId: fund ? fund.id : null, scopeName, existing: own,
                    start: { subject: inEffect.subject, body: inEffect.body },
                  })}
                >
                  {own ? (canEdit ? 'Edit' : 'View') : canEdit ? (fund ? 'Customize for this fund' : 'Customize') : 'Preview'}
                </Button>
                {own && canEdit && <Button size="small" color="error" onClick={() => remove(own, label)}>Delete</Button>}
              </CardActions>
            </Card>
          );
        })}
      </Box>

      {fund
        ? <WireInstructionsCard fundId={fund.id} fundName={fund.name} canEdit={canEdit} />
        : <Alert severity="info" sx={{ mt: 3 }}>Choose a fund above to set its wire instructions.</Alert>}

      {editing && (
        <TemplateEditor
          target={editing}
          fields={catalog.fields}
          canEdit={canEdit}
          onClose={() => setEditing(undefined)}
          onSaved={(message) => {
            setEditing(undefined);
            enqueueSnackbar(message, { variant: 'success' });
            reload();
          }}
        />
      )}
    </Box>
  );
};

export default NoticeTemplates;
