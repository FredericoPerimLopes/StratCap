import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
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
  Typography,
} from '@mui/material';
import { Add as AddIcon, Delete as DeleteIcon } from '@mui/icons-material';
import { apiErrorMessage } from '../../utils/apiData';
import { NoticeCategory, NoticeContact, NoticePreferences, noticePreferencesApi } from '../../services/subscriptionsApi';
import { humanize } from '../subscriptions/subscriptionUi';

/**
 * Who receives which notices. Capital call and distribution notices always need a recipient;
 * the server enforces it and confirms an email change to the previous primary contact.
 */
const NoticePreferencesTab: React.FC<{ investorEntityId?: number }> = ({ investorEntityId }) => {
  const [prefs, setPrefs] = useState<NoticePreferences | null>(null);
  const [contacts, setContacts] = useState<NoticeContact[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const apply = (p: NoticePreferences) => {
    setPrefs(p);
    setContacts(p.contacts.map((c) => ({ ...c, categories: [...c.categories] })));
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      apply(await noticePreferencesApi.get(investorEntityId));
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load notice preferences'));
    } finally {
      setLoading(false);
    }
  }, [investorEntityId]);
  useEffect(() => { load(); }, [load]);

  if (loading) return <Box sx={{ textAlign: 'center', py: 4 }}><CircularProgress /></Box>;
  if (!prefs) return <Alert severity="error">{error}</Alert>;

  const update = (i: number, patch: Partial<NoticeContact>) => {
    setSaved(false);
    setContacts((cur) => cur.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  };
  const toggle = (i: number, cat: NoticeCategory, on: boolean) => {
    const cur = contacts[i].categories;
    update(i, { categories: on ? [...cur, cat] : cur.filter((c) => c !== cat) });
  };
  const uncovered = prefs.categories.filter((cat) => cat.required && contacts.length > 0 && !contacts.some((c) => c.categories.includes(cat.key)));

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      apply(await noticePreferencesApi.save(
        contacts.map(({ id, name, email, role, categories }) => ({ ...(id ? { id } : {}), name: name.trim(), email: email.trim(), role, categories })),
        investorEntityId,
      ));
      setSaved(true);
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save notice preferences'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Choose who receives each kind of notice for {prefs.investorName}. Capital call and distribution notices must always reach at least one contact.
        Changing an address sends a confirmation to the previous primary contact.
      </Typography>
      {prefs.usingFallback && (
        <Alert severity="info" sx={{ mb: 2 }}>
          No contacts are set up, so every notice goes to the investor&apos;s primary email{prefs.fallbackEmail ? ` (${prefs.fallbackEmail})` : ''}.
        </Alert>
      )}
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
      {saved && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setSaved(false)}>Notice preferences saved.</Alert>}
      {uncovered.length > 0 && <Alert severity="warning" sx={{ mb: 2 }}>Choose a recipient for: {uncovered.map((c) => c.label).join(', ')}.</Alert>}

      <TableContainer component={Paper} variant="outlined">
        <Table size="small" aria-label="Notice contacts">
          <TableHead>
            <TableRow>
              <TableCell>Name</TableCell>
              <TableCell>Email</TableCell>
              <TableCell>Role</TableCell>
              {prefs.categories.map((c) => (
                <TableCell key={c.key} align="center">{c.label}{c.required ? ' *' : ''}</TableCell>
              ))}
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {contacts.length === 0 && (
              <TableRow><TableCell colSpan={4 + prefs.categories.length}><Typography variant="body2" color="text.secondary">No contacts yet.</Typography></TableCell></TableRow>
            )}
            {contacts.map((c, i) => (
              <TableRow key={c.id ?? `new-${i}`}>
                <TableCell><TextField size="small" value={c.name} onChange={(e) => update(i, { name: e.target.value })} inputProps={{ 'aria-label': `Contact ${i + 1} name` }} /></TableCell>
                <TableCell><TextField size="small" type="email" value={c.email} onChange={(e) => update(i, { email: e.target.value })} inputProps={{ 'aria-label': `Contact ${i + 1} email` }} /></TableCell>
                <TableCell>
                  <TextField size="small" select value={c.role} onChange={(e) => update(i, { role: e.target.value })} inputProps={{ 'aria-label': `Contact ${i + 1} role` }} sx={{ minWidth: 130 }}>
                    {prefs.roles.map((r) => <MenuItem key={r} value={r}>{humanize(r)}</MenuItem>)}
                  </TextField>
                </TableCell>
                {prefs.categories.map((cat) => (
                  <TableCell key={cat.key} align="center">
                    <Checkbox
                      checked={c.categories.includes(cat.key)}
                      onChange={(e) => toggle(i, cat.key, e.target.checked)}
                      inputProps={{ 'aria-label': `${c.name || `Contact ${i + 1}`} receives ${cat.label}` }}
                    />
                  </TableCell>
                ))}
                <TableCell>
                  <IconButton aria-label={`Remove contact ${i + 1}`} onClick={() => { setSaved(false); setContacts((cur) => cur.filter((_, j) => j !== i)); }}>
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 2 }}>
        <Button
          startIcon={<AddIcon />}
          disabled={contacts.length >= 20}
          onClick={() => setContacts((cur) => [...cur, { name: '', email: '', role: cur.some((c) => c.role === 'primary') ? 'operations' : 'primary', categories: [] }])}
        >
          Add contact
        </Button>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button onClick={() => apply(prefs)} disabled={saving}>Discard changes</Button>
          <Button variant="contained" onClick={save} disabled={saving || uncovered.length > 0}>{saving ? 'Saving…' : 'Save preferences'}</Button>
        </Box>
      </Box>

      <Typography variant="subtitle2" sx={{ mt: 3 }}>Current recipients</Typography>
      <Box component="ul" sx={{ mt: 0.5, pl: 3 }}>
        {prefs.categories.map((cat) => (
          <li key={cat.key}>
            <Typography variant="body2">{cat.label}: {prefs.recipients[cat.key]?.join(', ') || 'nobody'}</Typography>
          </li>
        ))}
      </Box>
    </Box>
  );
};

export default NoticePreferencesTab;
