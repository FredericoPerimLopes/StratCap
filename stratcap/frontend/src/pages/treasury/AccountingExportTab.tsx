import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, Box, Button, Checkbox, FormControl, FormControlLabel, Grid, InputLabel, MenuItem, Paper, Select, Table, TableBody,
  TableCell, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import {
  AccountingTarget, ExportRun, ExportTarget, ExternalMapping, GlAccountRef, UnmappedAccount, accountingExportAPI, errorText,
} from '../../services/treasuryApi';
import { formatMoney } from '../../utils/apiData';

type Draft = Record<number, { code: string; name: string; tax: string }>;

const yearStart = () => `${new Date().getUTCFullYear()}-01-01`;
const today = () => new Date().toISOString().slice(0, 10);

const AccountingExportTab: React.FC<{ fundId: number; canEdit: boolean }> = ({ fundId, canEdit }) => {
  const [targets, setTargets] = useState<ExportTarget[]>([]);
  const [target, setTarget] = useState<AccountingTarget>('quickbooks_online');
  const [accounts, setAccounts] = useState<GlAccountRef[]>([]);
  const [draft, setDraft] = useState<Draft>({});
  const [periodStart, setPeriodStart] = useState(yearStart());
  const [periodEnd, setPeriodEnd] = useState(today());
  const [preview, setPreview] = useState<{ toExport: number; alreadyExported: number; unmappedAccounts: UnmappedAccount[] } | null>(null);
  const [runs, setRuns] = useState<ExportRun[]>([]);
  const [reexport, setReexport] = useState(false);
  const [reason, setReason] = useState('');
  const [subsidiary, setSubsidiary] = useState('');
  const [taxRate, setTaxRate] = useState('Tax Exempt');
  const [message, setMessage] = useState<{ severity: 'success' | 'error' | 'info'; text: string; unmapped?: UnmappedAccount[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const spec = targets.find((t) => t.target === target);

  useEffect(() => {
    accountingExportAPI.targets().then(setTargets).catch((e) => setMessage({ severity: 'error', text: errorText(e) }));
  }, []);

  const load = useCallback(async () => {
    try {
      const [m, r, p] = await Promise.all([
        accountingExportAPI.mappings(fundId, target),
        accountingExportAPI.runs(fundId),
        accountingExportAPI.preview(fundId, target, periodStart, periodEnd),
      ]);
      setAccounts(m.accounts);
      const d: Draft = {};
      m.accounts.forEach((a) => {
        const found = m.mappings.find((x: ExternalMapping) => x.glAccountId === a.id);
        d[a.id] = { code: found?.externalAccountCode || '', name: found?.externalAccountName || '', tax: found?.taxCode || '' };
      });
      setDraft(d);
      setRuns(r);
      setPreview(p);
    } catch (e) {
      setMessage({ severity: 'error', text: errorText(e) });
    }
  }, [fundId, target, periodStart, periodEnd]);

  useEffect(() => {
    load();
  }, [load]);

  const unmappedIds = useMemo(() => new Set((preview?.unmappedAccounts || []).map((u) => u.glAccountId)), [preview]);

  const saveMappings = async () => {
    setBusy(true);
    try {
      await accountingExportAPI.saveMappings(fundId, target, accounts.map((a) => ({
        glAccountId: a.id,
        externalAccountCode: draft[a.id]?.code || null,
        externalAccountName: draft[a.id]?.name || null,
        taxCode: draft[a.id]?.tax || null,
      })));
      setMessage({ severity: 'success', text: 'Account mapping saved' });
      await load();
    } catch (e) {
      setMessage({ severity: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const runExport = async () => {
    setBusy(true);
    try {
      const options: Record<string, string> = {};
      if (target === 'netsuite' && subsidiary) options.subsidiary = subsidiary;
      if (target === 'xero' && taxRate) options.defaultTaxRate = taxRate;
      const r = await accountingExportAPI.run({ fundId, target, periodStart, periodEnd, reexport, reason: reexport ? reason : undefined, options });
      setMessage(r.run
        ? { severity: 'success', text: `Exported ${r.entryCount} journal entr${r.entryCount === 1 ? 'y' : 'ies'} (${r.run.lineCount} lines).${r.warnings?.length ? ` ${r.warnings.join(' ')}` : ''}` }
        : { severity: 'info', text: r.message || 'Nothing new to export' });
      setReexport(false);
      setReason('');
      await load();
    } catch (e) {
      const unmapped = (e as { response?: { data?: { unmappedAccounts?: UnmappedAccount[] } } })?.response?.data?.unmappedAccounts;
      setMessage({ severity: 'error', text: errorText(e), unmapped });
    } finally {
      setBusy(false);
    }
  };

  const download = async (run: ExportRun) => {
    try {
      window.location.assign(await accountingExportAPI.downloadUrl(run.id));
    } catch (e) {
      setMessage({ severity: 'error', text: errorText(e) });
    }
  };

  const set = (id: number, field: 'code' | 'name' | 'tax', value: string) =>
    setDraft({ ...draft, [id]: { ...(draft[id] || { code: '', name: '', tax: '' }), [field]: value } });

  return (
    <Box>
      {message && (
        <Alert severity={message.severity} sx={{ mb: 2 }} onClose={() => setMessage(null)}>
          {message.text}
          {message.unmapped && <Box component="ul" sx={{ m: 0 }}>{message.unmapped.map((u) => <li key={u.glAccountId}>{u.accountNumber} {u.accountName}: {u.problem}</li>)}</Box>}
        </Alert>
      )}
      <Paper sx={{ p: 2, mb: 2 }}>
        <Grid container spacing={2} alignItems="center">
          <Grid size={{ xs: 12, md: 4 }}>
            <FormControl size="small" fullWidth>
              <InputLabel id="export-target">Target system</InputLabel>
              <Select labelId="export-target" label="Target system" value={target} onChange={(e) => setTarget(e.target.value as AccountingTarget)}>
                {targets.map((t) => <MenuItem key={t.target} value={t.target}>{t.label}</MenuItem>)}
              </Select>
            </FormControl>
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <TextField type="date" size="small" fullWidth label="From" InputLabelProps={{ shrink: true }} value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <TextField type="date" size="small" fullWidth label="To" InputLabelProps={{ shrink: true }} value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
          </Grid>
          <Grid size={{ xs: 12, md: 4 }}>
            {preview && (
              <Typography variant="body2">
                {preview.toExport} entr{preview.toExport === 1 ? 'y' : 'ies'} to export · {preview.alreadyExported} already exported
              </Typography>
            )}
          </Grid>
          {spec && (
            <Grid size={{ xs: 12 }}>
              <Typography variant="caption" color="text.secondary">
                Columns: {spec.columns.join(', ')}. {spec.currencyMode === 'functional' ? 'Amounts in the fund base currency.' : 'Amounts in the entry currency with its rate.'} {spec.notes.join(' ')}
                {' '}Direct API push is not available; files are imported through the vendor&apos;s import screen.
              </Typography>
            </Grid>
          )}
          {target === 'netsuite' && (
            <Grid size={{ xs: 12, md: 4 }}>
              <TextField size="small" fullWidth label="Subsidiary (OneWorld)" value={subsidiary} onChange={(e) => setSubsidiary(e.target.value)} />
            </Grid>
          )}
          {target === 'xero' && (
            <Grid size={{ xs: 12, md: 4 }}>
              <TextField size="small" fullWidth label="Default tax rate" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} />
            </Grid>
          )}
          {canEdit && (
            <Grid size={{ xs: 12 }} sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
              <FormControlLabel control={<Checkbox checked={reexport} onChange={(e) => setReexport(e.target.checked)} />} label="Re-export entries already sent to this target" />
              {reexport && <TextField size="small" label="Reason (recorded)" value={reason} onChange={(e) => setReason(e.target.value)} sx={{ minWidth: 300 }} />}
              <Button variant="contained" onClick={runExport} disabled={busy || (reexport && reason.trim().length < 3)}>Run export</Button>
            </Grid>
          )}
        </Grid>
      </Paper>

      <Paper sx={{ p: 2, mb: 2 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
          <Typography variant="subtitle1" sx={{ flexGrow: 1 }}>Account mapping · {spec?.label || target}</Typography>
          {canEdit && <Button onClick={saveMappings} disabled={busy}>Save mapping</Button>}
        </Box>
        {(preview?.unmappedAccounts.length || 0) > 0 && (
          <Alert severity="warning" sx={{ mb: 1 }}>
            {preview!.unmappedAccounts.length} account(s) used in this period are not mapped; the export will be refused until they are.
          </Alert>
        )}
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>StratCap account</TableCell>
              <TableCell>External code{spec?.requiredMappingFields.includes('externalAccountCode') ? ' *' : ''}</TableCell>
              <TableCell>External name{spec?.requiredMappingFields.includes('externalAccountName') ? ' *' : ''}</TableCell>
              {target === 'xero' && <TableCell>Tax rate</TableCell>}
            </TableRow>
          </TableHead>
          <TableBody>
            {accounts.map((a) => (
              <TableRow key={a.id} sx={unmappedIds.has(a.id) ? { backgroundColor: 'rgba(237, 108, 2, 0.08)' } : undefined}>
                <TableCell>{a.accountNumber} · {a.accountName}</TableCell>
                <TableCell><TextField size="small" disabled={!canEdit} value={draft[a.id]?.code || ''} onChange={(e) => set(a.id, 'code', e.target.value)} /></TableCell>
                <TableCell><TextField size="small" disabled={!canEdit} fullWidth value={draft[a.id]?.name || ''} onChange={(e) => set(a.id, 'name', e.target.value)} /></TableCell>
                {target === 'xero' && <TableCell><TextField size="small" disabled={!canEdit} value={draft[a.id]?.tax || ''} onChange={(e) => set(a.id, 'tax', e.target.value)} /></TableCell>}
              </TableRow>
            ))}
            {accounts.length === 0 && <TableRow><TableCell colSpan={4}>No GL accounts used by this fund yet.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </Paper>

      <Paper sx={{ p: 2 }}>
        <Typography variant="subtitle1" sx={{ mb: 1 }}>Export history</Typography>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>When</TableCell>
              <TableCell>Target</TableCell>
              <TableCell>Period</TableCell>
              <TableCell align="right">Entries</TableCell>
              <TableCell align="right">Debits</TableCell>
              <TableCell align="right">Credits</TableCell>
              <TableCell>Re-export</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {runs.map((r) => (
              <TableRow key={r.id}>
                <TableCell>{new Date(r.createdAt).toLocaleString()}</TableCell>
                <TableCell>{targets.find((t) => t.target === r.target)?.label || r.target}</TableCell>
                <TableCell>{r.periodStart} to {r.periodEnd}</TableCell>
                <TableCell align="right">{r.entryCount}</TableCell>
                <TableCell align="right">{formatMoney(r.totalDebit)}</TableCell>
                <TableCell align="right">{formatMoney(r.totalCredit)}</TableCell>
                <TableCell>{r.isReexport ? `Yes: ${r.reexportReason}` : ''}</TableCell>
                <TableCell><Button size="small" onClick={() => download(r)}>Download</Button></TableCell>
              </TableRow>
            ))}
            {runs.length === 0 && <TableRow><TableCell colSpan={8}>No exports yet.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </Paper>
    </Box>
  );
};

export default AccountingExportTab;
