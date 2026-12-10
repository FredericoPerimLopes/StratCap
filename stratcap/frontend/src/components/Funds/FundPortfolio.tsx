// The Portfolio tab of a fund: its investments at cost and at value, and the dialogs that record
// an investment, a valuation, a realization or a write-off. The figures are replayed on the server
// from the recorded events (services/PortfolioService.ts), so the "as of" date shows any past day.
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Grid, MenuItem,
  Paper, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { Add as AddIcon } from '@mui/icons-material';
import { investmentAPI } from '../../services/api';
import { money, useCanWrite } from '../Commitments/commitmentShared';
import { formatDay, today } from '../CreditFacility/creditShared';

interface Props {
  fund: { id: number; currency?: string };
}

type Action = 'valuation' | 'realization' | 'write_off';
type DialogState = { kind: 'new' } | { kind: Action; investment: any } | null;

const STATUS_LABEL: Record<string, string> = {
  active: 'Held', partially_exited: 'Partly exited', fully_exited: 'Exited', written_off: 'Written off',
};
const TYPES = ['equity', 'debt', 'hybrid', 'other'];

const FundPortfolio: React.FC<Props> = ({ fund }) => {
  const canWrite = useCanWrite();
  const cash = (value: string | number | null | undefined) => money(value ?? 0, fund.currency);
  const [asOf, setAsOf] = useState(today());
  const [portfolio, setPortfolio] = useState<any | null>(null);
  const [investments, setInvestments] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [summary, list] = await Promise.all([
        investmentAPI.getPortfolio(fund.id, asOf),
        investmentAPI.getAll(fund.id),
      ]);
      setPortfolio(summary.data.data);
      setInvestments(list.data.data || []);
    } catch (err: any) {
      setError(err.message || 'The portfolio could not be loaded.');
    }
  }, [fund.id, asOf]);

  useEffect(() => { load(); }, [load]);

  const byId = new Map(investments.map((investment) => [investment.id, investment]));
  const open = (status: string) => status === 'active' || status === 'partially_exited';

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 2, mb: 2, flexWrap: 'wrap' }}>
        <Box>
          <Typography variant="h6">Portfolio</Typography>
          <Typography variant="body2" color="text.secondary">
            Investments at cost and at their latest value on or before the date. Cash and other fund assets are not included.
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 2, alignItems: 'center' }}>
          <TextField
            label="As of" type="date" size="small" value={asOf}
            onChange={(e) => e.target.value && setAsOf(e.target.value)}
            InputLabelProps={{ shrink: true }}
          />
          {canWrite && (
            <Button variant="contained" startIcon={<AddIcon />} onClick={() => setDialog({ kind: 'new' })}>
              Add investment
            </Button>
          )}
        </Box>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {!portfolio && !error && <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}><CircularProgress size={32} /></Box>}

      {portfolio && (
        <>
          <Grid container spacing={2} sx={{ mb: 2 }}>
            {[
              ['Cost', portfolio.cost],
              ['Unrealized value', portfolio.unrealized],
              ['Realized proceeds', portfolio.realized],
              ['Total value', portfolio.totalValue],
            ].map(([label, value]) => (
              <Grid size={{ xs: 6, md: 3 }} key={label}>
                <Paper variant="outlined" sx={{ p: 2 }}>
                  <Typography variant="body2" color="text.secondary">{label}</Typography>
                  <Typography variant="h6">{cash(value)}</Typography>
                </Paper>
              </Grid>
            ))}
          </Grid>
          {portfolio.multiple && (
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {`Gross multiple ${Number(portfolio.multiple).toFixed(2)}x on cost`}
            </Typography>
          )}

          {portfolio.investments.length === 0 ? (
            <Alert severity="info">
              No investment was held on {formatDay(asOf)}.{canWrite ? ' Use Add investment to record one.' : ''}
            </Alert>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Investment</TableCell>
                    <TableCell>Invested on</TableCell>
                    <TableCell align="right">Cost</TableCell>
                    <TableCell align="right">Value held</TableCell>
                    <TableCell align="right">Realized</TableCell>
                    <TableCell align="right">Multiple</TableCell>
                    <TableCell>Status</TableCell>
                    {canWrite && <TableCell align="right">Record</TableCell>}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {portfolio.investments.map((row: any) => {
                    const investment = byId.get(row.id);
                    const multiple = Number(row.cost) > 0 ? (Number(row.realized) + Number(row.unrealized)) / Number(row.cost) : 0;
                    // Recording always happens on the investment as it stands today, whatever the as-of date shows.
                    const current = investment?.status ?? row.status;
                    return (
                      <TableRow key={row.id}>
                        <TableCell>
                          <Typography variant="body2" fontWeight={600}>{row.name}</Typography>
                          <Typography variant="caption" color="text.secondary">{row.code}</Typography>
                        </TableCell>
                        <TableCell>{formatDay(investment?.investmentDate)}</TableCell>
                        <TableCell align="right">{cash(row.cost)}</TableCell>
                        <TableCell align="right">{cash(row.unrealized)}</TableCell>
                        <TableCell align="right">{cash(row.realized)}</TableCell>
                        <TableCell align="right">{`${multiple.toFixed(2)}x`}</TableCell>
                        <TableCell><Chip size="small" label={STATUS_LABEL[row.status] || row.status} /></TableCell>
                        {canWrite && (
                          <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                            {open(current) && investment ? (
                              <>
                                <Button size="small" onClick={() => setDialog({ kind: 'valuation', investment })}>Valuation</Button>
                                <Button size="small" onClick={() => setDialog({ kind: 'realization', investment })}>Realization</Button>
                                <Button size="small" color="error" onClick={() => setDialog({ kind: 'write_off', investment })}>Write off</Button>
                              </>
                            ) : (
                              <Typography variant="caption" color="text.secondary">Closed</Typography>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </>
      )}

      {dialog?.kind === 'new' && (
        <NewInvestmentDialog fundId={fund.id} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); load(); }} />
      )}
      {dialog && dialog.kind !== 'new' && (
        <RecordDialog
          action={dialog.kind}
          investment={dialog.investment}
          cash={cash}
          onClose={() => setDialog(null)}
          onSaved={() => { setDialog(null); load(); }}
        />
      )}
    </Box>
  );
};

const NewInvestmentDialog: React.FC<{ fundId: number; onClose: () => void; onSaved: () => void }> = ({ fundId, onClose, onSaved }) => {
  const [form, setForm] = useState({
    name: '', code: '', investmentType: 'equity', investmentDate: today(), initialCost: '', sector: '', geography: '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (field: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [field]: e.target.value });
  const ready = form.name.trim() && form.code.trim() && form.investmentDate && Number(form.initialCost) > 0;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await investmentAPI.create({ fundId, ...form });
      onSaved();
    } catch (err: any) {
      setError(err.message || 'The investment could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Add investment</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <Grid container spacing={2} sx={{ mt: 0 }}>
          <Grid size={{ xs: 12, sm: 8 }}><TextField label="Company or asset" fullWidth required value={form.name} onChange={set('name')} /></Grid>
          <Grid size={{ xs: 12, sm: 4 }}><TextField label="Code" fullWidth required value={form.code} onChange={set('code')} /></Grid>
          <Grid size={{ xs: 12, sm: 4 }}>
            <TextField select label="Type" fullWidth value={form.investmentType} onChange={set('investmentType')}>
              {TYPES.map((type) => <MenuItem key={type} value={type}>{type[0].toUpperCase() + type.slice(1)}</MenuItem>)}
            </TextField>
          </Grid>
          <Grid size={{ xs: 12, sm: 4 }}>
            <TextField label="Invested on" type="date" fullWidth required value={form.investmentDate} onChange={set('investmentDate')} InputLabelProps={{ shrink: true }} />
          </Grid>
          <Grid size={{ xs: 12, sm: 4 }}>
            <TextField label="Cost" type="number" fullWidth required value={form.initialCost} onChange={set('initialCost')} inputProps={{ min: 0, step: '0.01' }} />
          </Grid>
          <Grid size={{ xs: 12, sm: 6 }}><TextField label="Sector" fullWidth value={form.sector} onChange={set('sector')} /></Grid>
          <Grid size={{ xs: 12, sm: 6 }}><TextField label="Geography" fullWidth value={form.geography} onChange={set('geography')} /></Grid>
        </Grid>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={saving || !ready}>{saving ? 'Saving…' : 'Add investment'}</Button>
      </DialogActions>
    </Dialog>
  );
};

const TITLES: Record<Action, string> = { valuation: 'Record valuation', realization: 'Record realization', write_off: 'Write off' };

const RecordDialog: React.FC<{
  action: Action; investment: any; cash: (value: string | number) => string; onClose: () => void; onSaved: () => void;
}> = ({ action, investment, cash, onClose, onSaved }) => {
  const [date, setDate] = useState(today());
  const [value, setValue] = useState('');
  const [proceeds, setProceeds] = useState('');
  const [remaining, setRemaining] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = date && (
    action === 'write_off'
    || (action === 'valuation' && value !== '' && Number(value) >= 0)
    || (action === 'realization' && Number(proceeds) > 0 && remaining !== '' && Number(remaining) >= 0)
  );

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      if (action === 'valuation') await investmentAPI.recordValuation(investment.id, { date, value, notes });
      else if (action === 'realization') await investmentAPI.recordRealization(investment.id, { date, proceeds, remainingValue: remaining, notes });
      else await investmentAPI.writeOff(investment.id, { date, notes });
      onSaved();
    } catch (err: any) {
      setError(err.message || 'The entry could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{`${TITLES[action]}: ${investment.name}`}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {`Cost ${cash(investment.initialCost)}, value held ${cash(investment.unrealizedValue)}.`}
          {action === 'write_off' ? ' What is still held will count as worth nothing from this date.' : ''}
        </Typography>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <TextField label="Date" type="date" fullWidth value={date} onChange={(e) => setDate(e.target.value)} InputLabelProps={{ shrink: true }} sx={{ mb: 2 }} />
        {action === 'valuation' && (
          <TextField label="Fair value of the holding" type="number" fullWidth value={value} onChange={(e) => setValue(e.target.value)} sx={{ mb: 2 }} />
        )}
        {action === 'realization' && (
          <>
            <TextField label="Cash received" type="number" fullWidth value={proceeds} onChange={(e) => setProceeds(e.target.value)} sx={{ mb: 2 }} />
            <TextField
              label="Value still held after this" type="number" fullWidth value={remaining}
              onChange={(e) => setRemaining(e.target.value)} helperText="0 for a full exit" sx={{ mb: 2 }}
            />
          </>
        )}
        <TextField label="Notes" fullWidth multiline minRows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="contained" color={action === 'write_off' ? 'error' : 'primary'} onClick={save} disabled={saving || !ready}>
          {saving ? 'Saving…' : TITLES[action]}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default FundPortfolio;
