import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Alert, Box, Button, IconButton, LinearProgress, MenuItem, Paper, Table, TableBody, TableCell, TableHead,
  TableRow, TextField, Typography,
} from '@mui/material';
import { Add as AddIcon, DeleteOutline as DeleteIcon } from '@mui/icons-material';
import { useSnackbar } from 'notistack';
import api from '../../services/api';
import { fractionToPercent, percentToFraction } from '../../utils/rates';
import ScenarioResults from './ScenarioResults';
import { CashFlow, errorText, Result, STYLE_LABELS, Terms } from './scenarioShared';

// The form holds percentages as typed ("8" is 8%); the API takes fractions.
interface HurdleRow { rate: string; carry: string; catchUp: string }
interface FlowRow { date: string; type: CashFlow['type']; amount: string; deal: string }

const PERCENT = /^\d+(\.\d{1,4})?$/;
const AMOUNT = /^\d+(\.\d{1,2})?$/;
const today = () => new Date().toISOString().slice(0, 10);
const addYears = (date: string, years: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString().slice(0, 10);
};

const toRows = (terms: Terms): HurdleRow[] => terms.hurdles.map((h) => ({
  rate: fractionToPercent(h.rate), carry: fractionToPercent(h.carry), catchUp: fractionToPercent(h.catchUp),
}));
const toFlowRows = (flows: CashFlow[]): FlowRow[] => flows.map((f) => ({ ...f, amount: String(f.amount), deal: f.deal ?? '' }));

const Section: React.FC<{ title: string; hint?: string; children: React.ReactNode }> = ({ title, hint, children }) => (
  <Paper sx={{ p: 3, mb: 3 }}>
    <Typography variant="h6">{title}</Typography>
    {hint && <Typography variant="body2" color="textSecondary">{hint}</Typography>}
    <Box sx={{ mt: 2 }}>{children}</Box>
  </Paper>
);

const ScenarioEditor: React.FC = () => {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const [query] = useSearchParams();
  const copyOf = query.get('from');
  const { enqueueSnackbar } = useSnackbar();

  const [fundId, setFundId] = useState<number | null>(query.get('fundId') ? Number(query.get('fundId')) : null);
  const [fundName, setFundName] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [style, setStyle] = useState<Terms['style']>('european');
  const [compounding, setCompounding] = useState<Terms['compounding']>('simple');
  const [hurdles, setHurdles] = useState<HurdleRow[]>([]);
  const [flows, setFlows] = useState<FlowRow[]>([]);
  const [exits, setExits] = useState({ total: '', years: '3', first: today() });
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [result, setResult] = useState<Result>();
  const [runError, setRunError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const load = async () => {
      try {
        const source = id ?? copyOf;
        let terms: Terms;
        let cashFlows: CashFlow[];
        if (source) {
          const scenario = (await api.get(`/scenarios/${source}`)).data.data;
          ({ terms, cashFlows } = scenario);
          setFundId(scenario.fundId);
          setName(id ? scenario.name : `${scenario.name} (copy)`);
          setDescription(scenario.description ?? '');
          setFundName(scenario.fund?.name ?? '');
        } else {
          const { fund, baseCase } = (await api.get('/scenarios', { params: { fundId } })).data.data;
          ({ terms, cashFlows } = baseCase);
          setFundName(fund.name);
        }
        setStyle(terms.style);
        setCompounding(terms.compounding);
        setHurdles(toRows(terms));
        setFlows(toFlowRows(cashFlows));
        setLoaded(true);
      } catch (e) {
        setLoadError(errorText(e));
      }
    };
    load();
    // Loads once: the route decides what to load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, copyOf]);

  // What the form holds, as the API takes it. Null while a field cannot be sent yet.
  const payload = useMemo(() => {
    const ready = hurdles.length > 0
      && hurdles.every((h) => [h.rate, h.carry, h.catchUp].every((v) => PERCENT.test(v.trim())))
      && flows.every((f) => f.date && AMOUNT.test(f.amount.trim()) && Number(f.amount) > 0);
    if (!ready) return null;
    return {
      terms: {
        style,
        compounding,
        hurdles: hurdles.map((h) => ({
          rate: percentToFraction(h.rate), carry: percentToFraction(h.carry), catchUp: percentToFraction(h.catchUp),
        })),
      },
      cashFlows: flows.map((f) => ({
        date: f.date, type: f.type, amount: f.amount.trim(), ...(f.deal.trim() ? { deal: f.deal.trim() } : {}),
      })),
    };
  }, [style, compounding, hurdles, flows]);

  // Reruns the waterfall a moment after the last edit.
  useEffect(() => {
    if (!loaded || !payload) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const response = await api.post('/scenarios/run', payload);
        if (!current) return;
        setResult(response.data.data);
        setRunError('');
      } catch (e) {
        if (current) setRunError(errorText(e));
      }
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [loaded, payload]);

  const setHurdle = (index: number, key: keyof HurdleRow, value: string) =>
    setHurdles(hurdles.map((h, i) => (i === index ? { ...h, [key]: value } : h)));
  const setFlow = (index: number, key: keyof FlowRow, value: string) =>
    setFlows(flows.map((f, i) => (i === index ? { ...f, [key]: value } : f)));

  const addHurdle = () => {
    const last = hurdles[hurdles.length - 1];
    setHurdles([...hurdles, {
      rate: last ? String(Number(last.rate) + 4) : '8',
      carry: last ? String(Math.min(Number(last.carry) + 5, 95)) : '20',
      catchUp: '0',
    }]);
  };

  const addExits = () => {
    const count = Number(exits.years);
    const each = (Number(exits.total) / count).toFixed(2);
    setFlows([...flows, ...Array.from({ length: count }, (_, i): FlowRow => ({
      date: addYears(exits.first, i), type: 'distribution', amount: each, deal: '',
    }))]);
  };
  const exitsReady = AMOUNT.test(exits.total) && Number(exits.total) > 0 && /^[1-9]\d?$/.test(exits.years) && !!exits.first;

  const save = async () => {
    if (!payload || !fundId) return;
    setSaving(true);
    try {
      const body = { name: name.trim(), description: description.trim() || null, ...payload };
      if (id) await api.put(`/scenarios/${id}`, body);
      else await api.post('/scenarios', { fundId, ...body });
      enqueueSnackbar(`Scenario "${name.trim()}" saved`, { variant: 'success' });
      navigate(`/scenarios?fundId=${fundId}`);
    } catch (e) {
      enqueueSnackbar(errorText(e), { variant: 'error' });
    } finally {
      setSaving(false);
    }
  };

  if (loadError) return <Alert severity="error">{loadError}</Alert>;
  if (!loaded) return <LinearProgress />;

  const percentField = (index: number, key: keyof HurdleRow, label: string) => (
    <TextField
      size="small" value={hurdles[index][key]} onChange={(e) => setHurdle(index, key, e.target.value)}
      error={!PERCENT.test(hurdles[index][key].trim())} sx={{ width: 110 }}
      inputProps={{ 'aria-label': `Hurdle ${index + 1} ${label}`, inputMode: 'decimal' }}
      InputProps={{ endAdornment: '%' }}
    />
  );

  return (
    <Box sx={{ p: 3 }}>
      <Box display="flex" justifyContent="space-between" alignItems="flex-start" flexWrap="wrap" gap={2} sx={{ mb: 3 }}>
        <Box>
          <Typography variant="h4" component="h1">{id ? 'Edit scenario' : 'New scenario'}</Typography>
          <Typography color="textSecondary">{fundName}</Typography>
        </Box>
        <Box display="flex" gap={1}>
          <Button onClick={() => navigate(`/scenarios?fundId=${fundId}`)}>Back</Button>
          <Button variant="contained" disabled={!payload || !name.trim() || !!runError || saving} onClick={save}>
            Save scenario
          </Button>
        </Box>
      </Box>

      <Section title="Scenario">
        <Box display="flex" flexWrap="wrap" gap={2}>
          <TextField name="name" label="Name" required value={name} onChange={(e) => setName(e.target.value)} sx={{ flex: '1 1 260px' }}
            placeholder="6% hurdle, European" />
          <TextField name="description" label="Notes" value={description} onChange={(e) => setDescription(e.target.value)} sx={{ flex: '2 1 360px' }} />
        </Box>
      </Section>

      <Section title="Waterfall terms" hint="Each tier: once LPs have earned the hurdle rate, the GP takes the carry. A catch-up lets the GP take that share of each dollar until it holds its carry of all profit; 0% is no catch-up.">
        <Box display="flex" flexWrap="wrap" gap={2} sx={{ mb: 2 }}>
          <TextField select label="Waterfall" value={style} onChange={(e) => setStyle(e.target.value as Terms['style'])} sx={{ minWidth: 240 }}>
            {Object.entries(STYLE_LABELS).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
          </TextField>
          <TextField select label="Hurdle accrual" value={compounding} sx={{ minWidth: 240 }}
            onChange={(e) => setCompounding(e.target.value as Terms['compounding'])}>
            <MenuItem value="simple">Simple, on unreturned capital</MenuItem>
            <MenuItem value="compound">Compounding annually (IRR hurdle)</MenuItem>
          </TextField>
        </Box>
        <Table size="small" sx={{ maxWidth: 560 }}>
          <TableHead>
            <TableRow>
              <TableCell>Tier</TableCell>
              <TableCell>Hurdle rate</TableCell>
              <TableCell>GP carry</TableCell>
              <TableCell>GP catch-up</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {hurdles.map((_, i) => (
              <TableRow key={i}>
                <TableCell>{i + 1}</TableCell>
                <TableCell>{percentField(i, 'rate', 'rate')}</TableCell>
                <TableCell>{percentField(i, 'carry', 'carry')}</TableCell>
                <TableCell>{percentField(i, 'catchUp', 'catch-up')}</TableCell>
                <TableCell>
                  <IconButton size="small" aria-label={`Remove hurdle ${i + 1}`} disabled={hurdles.length === 1}
                    onClick={() => setHurdles(hurdles.filter((__, j) => j !== i))}>
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Button startIcon={<AddIcon />} sx={{ mt: 1 }} disabled={hurdles.length >= 6} onClick={addHurdle}>Add hurdle</Button>
      </Section>

      <Section title="Cash flows" hint={`Starts from the capital paid in on the fund's calls and its approved distributions. Add the calls and exits you want to test.${style === 'american' ? ' Name the deal on each row: every deal runs its own waterfall.' : ''}`}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Date</TableCell>
              <TableCell>Type</TableCell>
              <TableCell>Amount</TableCell>
              {style === 'american' && <TableCell>Deal</TableCell>}
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {flows.map((flow, i) => (
              <TableRow key={i}>
                <TableCell>
                  <TextField size="small" type="date" value={flow.date} error={!flow.date}
                    onChange={(e) => setFlow(i, 'date', e.target.value)} inputProps={{ 'aria-label': `Cash flow ${i + 1} date` }} />
                </TableCell>
                <TableCell>
                  <TextField size="small" select value={flow.type} onChange={(e) => setFlow(i, 'type', e.target.value)}
                    sx={{ minWidth: 170 }} SelectProps={{ inputProps: { 'aria-label': `Cash flow ${i + 1} type` } }}>
                    <MenuItem value="contribution">Capital call</MenuItem>
                    <MenuItem value="distribution">Distribution</MenuItem>
                  </TextField>
                </TableCell>
                <TableCell>
                  <TextField size="small" value={flow.amount} onChange={(e) => setFlow(i, 'amount', e.target.value)}
                    error={!AMOUNT.test(flow.amount.trim()) || Number(flow.amount) <= 0}
                    inputProps={{ 'aria-label': `Cash flow ${i + 1} amount`, inputMode: 'decimal' }} InputProps={{ startAdornment: '$' }} />
                </TableCell>
                {style === 'american' && (
                  <TableCell>
                    <TextField size="small" value={flow.deal} placeholder="Unallocated"
                      onChange={(e) => setFlow(i, 'deal', e.target.value)} inputProps={{ 'aria-label': `Cash flow ${i + 1} deal` }} />
                  </TableCell>
                )}
                <TableCell>
                  <IconButton size="small" aria-label={`Remove cash flow ${i + 1}`} onClick={() => setFlows(flows.filter((_, j) => j !== i))}>
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                </TableCell>
              </TableRow>
            ))}
            {flows.length === 0 && (
              <TableRow><TableCell colSpan={5} align="center">No cash flows yet</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
        <Box display="flex" gap={1} sx={{ mt: 1 }}>
          <Button startIcon={<AddIcon />} onClick={() => setFlows([...flows, { date: today(), type: 'contribution', amount: '', deal: '' }])}>
            Add capital call
          </Button>
          <Button startIcon={<AddIcon />} onClick={() => setFlows([...flows, { date: today(), type: 'distribution', amount: '', deal: '' }])}>
            Add distribution
          </Button>
        </Box>
        <Box display="flex" flexWrap="wrap" alignItems="center" gap={1} sx={{ mt: 2 }}>
          <Typography variant="body2">Spread</Typography>
          <TextField size="small" name="exitsTotal" label="Total exits" value={exits.total} onChange={(e) => setExits({ ...exits, total: e.target.value })}
            InputProps={{ startAdornment: '$' }} sx={{ width: 180 }} />
          <Typography variant="body2">over</Typography>
          <TextField size="small" name="exitsYears" label="Years" value={exits.years} onChange={(e) => setExits({ ...exits, years: e.target.value })} sx={{ width: 80 }} />
          <Typography variant="body2">yearly distributions from</Typography>
          <TextField size="small" type="date" name="exitsFirst" label="First exit" value={exits.first} InputLabelProps={{ shrink: true }}
            onChange={(e) => setExits({ ...exits, first: e.target.value })} />
          <Button variant="outlined" disabled={!exitsReady} onClick={addExits}>Add exits</Button>
        </Box>
      </Section>

      <Typography variant="h5" sx={{ mb: 2 }}>Results</Typography>
      {runError && <Alert severity="error" sx={{ mb: 2 }}>{runError}</Alert>}
      {!payload && <Alert severity="info" sx={{ mb: 2 }}>Fill in the fields marked in red to run the waterfall.</Alert>}
      {result && payload && !runError && <ScenarioResults terms={payload.terms} result={result} />}
    </Box>
  );
};

export default ScenarioEditor;
