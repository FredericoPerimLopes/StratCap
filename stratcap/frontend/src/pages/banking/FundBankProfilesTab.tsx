import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Grid, MenuItem,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { fundAPI } from '../../services/api';
import { apiErrorMessage, asList } from '../../utils/apiData';
import bankingAPI, { FundBankProfileView } from '../../services/bankingApi';

const PLAIN_FIELDS = [
  ['companyName', 'NACHA company name (16)'],
  ['originatorName', 'Originator / initiating party name'],
  ['odfiBankName', 'ODFI bank name (23)'],
  ['companyEntryDescription', 'Entry description (10)'],
  ['debtorName', 'Debtor name (pain.001)'],
  ['debtorBic', 'Debtor BIC'],
  ['debtorCountry', 'Debtor country'],
] as const;

/** Write-only: stored encrypted, shown back only as last 4. Leave blank to keep the stored value. */
const SECRET_FIELDS = [
  ['companyIdentification', 'Company identification (10)'],
  ['immediateOrigin', 'Immediate origin (9 digits or 10 chars)'],
  ['odfiRoutingNumber', 'ODFI routing number'],
  ['odfiAccountNumber', 'ODFI / offset account number'],
  ['debtorIban', 'Debtor IBAN'],
  ['debtorAccountNumber', 'Debtor account number (non-IBAN)'],
] as const;

const FundBankProfilesTab: React.FC<{ isAdmin: boolean }> = ({ isAdmin }) => {
  const [funds, setFunds] = useState<any[]>([]);
  const [profiles, setProfiles] = useState<FundBankProfileView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editFund, setEditFund] = useState<number | ''>('');
  const [form, setForm] = useState<Record<string, string>>({});
  const [offset, setOffset] = useState(false);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const [f, p] = await Promise.all([fundAPI.getAll({ limit: 100 } as any).then((r) => asList(r.data)), bankingAPI.listProfiles()]);
      setFunds(f);
      setProfiles(p);
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not load fund bank profiles'));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const startEdit = (fundId: number | '') => {
    const existing = profiles.find((p) => p.fundId === fundId);
    const next: Record<string, string> = {};
    PLAIN_FIELDS.forEach(([k]) => { next[k] = (existing as any)?.[k] ?? ''; });
    setForm(next);
    setOffset(Boolean(existing?.nachaOffsetEntry));
    setEditFund(fundId);
    setOpen(true);
  };

  const save = async () => {
    if (!editFund) return;
    const body: Record<string, unknown> = { nachaOffsetEntry: offset };
    PLAIN_FIELDS.forEach(([k]) => { body[k] = form[k] ?? ''; });
    SECRET_FIELDS.forEach(([k]) => { if (form[k]) body[k] = form[k]; });
    try {
      await bankingAPI.saveProfile(Number(editFund), body);
      setNotice('Fund bank profile saved.');
      setOpen(false);
      await load();
    } catch (e) {
      setError(apiErrorMessage(e));
    }
  };

  const fundName = (id: number) => funds.find((f) => Number(f.id) === id)?.name ?? `Fund ${id}`;
  const editing = profiles.find((p) => p.fundId === editFund);

  return (
    <Box>
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice(null)}>{notice}</Alert>}
      {!isAdmin && <Alert severity="info" sx={{ mb: 2 }}>Only administrators can change fund bank profiles.</Alert>}
      {isAdmin && <Button variant="contained" sx={{ mb: 2 }} onClick={() => startEdit('')}>Configure a fund</Button>}
      <TableContainer>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Fund</TableCell><TableCell>Company name</TableCell><TableCell>ODFI</TableCell><TableCell>Company id</TableCell>
              <TableCell>Debtor IBAN</TableCell><TableCell>Debtor BIC</TableCell><TableCell>Offset entry</TableCell><TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {profiles.length === 0 && <TableRow><TableCell colSpan={8}>No fund bank profiles yet.</TableCell></TableRow>}
            {profiles.map((p) => (
              <TableRow key={p.id}>
                <TableCell>{fundName(p.fundId)}</TableCell>
                <TableCell>{p.companyName}</TableCell>
                <TableCell>{p.odfiBankName ?? '—'} {p.masked.odfiRoutingNumber ?? ''}</TableCell>
                <TableCell>{p.masked.companyIdentification ?? '—'}</TableCell>
                <TableCell>{p.masked.debtorIban ?? '—'}</TableCell>
                <TableCell>{p.debtorBic ?? '—'}</TableCell>
                <TableCell>{p.nachaOffsetEntry ? 'Yes' : 'No'}</TableCell>
                <TableCell>{isAdmin && <Button size="small" onClick={() => startEdit(p.fundId)}>Edit</Button>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>Fund bank profile</DialogTitle>
        <DialogContent>
          <Grid container spacing={2} sx={{ mt: 0.5 }}>
            <Grid size={{ xs: 12 }}>
              <TextField select fullWidth label="Fund" value={editFund} onChange={(e) => startEdit(Number(e.target.value))}>
                {funds.map((f) => <MenuItem key={f.id} value={f.id}>{f.name}</MenuItem>)}
              </TextField>
            </Grid>
            {PLAIN_FIELDS.map(([k, label]) => (
              <Grid key={k} size={{ xs: 12, sm: 6 }}>
                <TextField fullWidth label={label} value={form[k] ?? ''} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
              </Grid>
            ))}
            <Grid size={{ xs: 12 }}>
              <Typography variant="subtitle2">Sensitive identifiers (stored encrypted; leave blank to keep the current value)</Typography>
            </Grid>
            {SECRET_FIELDS.map(([k, label]) => (
              <Grid key={k} size={{ xs: 12, sm: 6 }}>
                <TextField fullWidth label={label} value={form[k] ?? ''} placeholder={editing?.masked?.[k] ?? ''} onChange={(e) => setForm({ ...form, [k]: e.target.value })} inputProps={{ autoComplete: 'off' }} />
              </Grid>
            ))}
            <Grid size={{ xs: 12 }}>
              <FormControlLabel control={<Checkbox checked={offset} onChange={(e) => setOffset(e.target.checked)} />} label="Add a balancing offset debit to each NACHA batch (only if the bank requires it)" />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="contained" disabled={!editFund} onClick={save}>Save</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default FundBankProfilesTab;
