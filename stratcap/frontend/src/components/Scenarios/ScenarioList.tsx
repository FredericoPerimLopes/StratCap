import React, { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, LinearProgress, MenuItem, Paper, Table, TableBody, TableCell,
  TableContainer, TableHead, TableRow, TextField, Tooltip, Typography,
} from '@mui/material';
import {
  Add as AddIcon,
  CheckCircleOutline as AdoptIcon,
  ContentCopy as CopyIcon,
  DeleteOutline as DeleteIcon,
  Edit as EditIcon,
} from '@mui/icons-material';
import { useSnackbar } from 'notistack';
import api from '../../services/api';
import termsApi from '../../services/termsApi';
import { RootState } from '../../store/store';
import { describeTerms, dollars, errorText, formatDay, multiple, ratio, Result, Scenario, Terms } from './scenarioShared';

interface Comparison {
  fund: { id: number; name: string; code: string };
  baseCase: { terms: Terms; result: Result };
  scenarios: Scenario[];
}

const COLUMNS = ['Scenario', 'To LPs', 'To the GP', 'GP share', 'LP IRR', 'LP multiple', 'Capital returned', 'Last hurdle cleared', 'First carry', ''];

const ScenarioList: React.FC = () => {
  const navigate = useNavigate();
  const { enqueueSnackbar } = useSnackbar();
  const role = useSelector((state: RootState) => state.auth.user?.role);
  const isManager = role === 'manager' || role === 'admin';
  const [query, setQuery] = useSearchParams();
  const fundId = query.get('fundId') ?? '';
  const [funds, setFunds] = useState<any[]>([]);
  const [comparison, setComparison] = useState<Comparison>();
  const [error, setError] = useState('');
  const [adopting, setAdopting] = useState<Scenario | null>(null);
  const [adoptBusy, setAdoptBusy] = useState(false);

  useEffect(() => {
    api.get('/funds')
      .then((response) => {
        const list = response.data.data || [];
        setFunds(list);
        if (!fundId && list.length > 0) setQuery({ fundId: String(list[0].id) }, { replace: true });
      })
      .catch((e) => setError(errorText(e)));
    // Loads once: the fund in the URL, or the first fund when there is none.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = useCallback(async () => {
    if (!fundId) return;
    try {
      setComparison((await api.get('/scenarios', { params: { fundId } })).data.data);
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [fundId]);

  useEffect(() => {
    setComparison(undefined);
    load();
  }, [load]);

  const remove = async (scenario: Scenario) => {
    if (!window.confirm(`Delete the scenario "${scenario.name}"?`)) return;
    try {
      await api.delete(`/scenarios/${scenario.id}`);
      enqueueSnackbar(`Scenario "${scenario.name}" deleted`, { variant: 'success' });
      load();
    } catch (e) {
      enqueueSnackbar(errorText(e), { variant: 'error' });
    }
  };

  const confirmAdopt = async () => {
    if (!adopting) return;
    setAdoptBusy(true);
    try {
      await termsApi.adoptScenario(adopting.id);
      enqueueSnackbar(`Adopted "${adopting.name}" as active waterfall terms on ${comparison?.fund.name || 'the fund'}`, { variant: 'success' });
      setAdopting(null);
      await load();
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.response?.data?.error || errorText(e);
      enqueueSnackbar(msg, { variant: 'error' });
    } finally {
      setAdoptBusy(false);
    }
  };

  const row = (key: string, name: React.ReactNode, terms: Terms, result: Result, actions?: React.ReactNode) => {
    const lastHurdle = result.milestones.hurdlesCleared[result.milestones.hurdlesCleared.length - 1];
    return (
      <TableRow key={key} hover>
        <TableCell sx={{ minWidth: 200 }}>
          <Typography variant="body2" component="div"><strong>{name}</strong></Typography>
          <Typography variant="caption" color="textSecondary">{describeTerms(terms)}</Typography>
        </TableCell>
        <TableCell align="right">{dollars(result.totals.lp)}</TableCell>
        <TableCell align="right">
          {dollars(result.totals.gp)}
          {result.clawback && Number(result.clawback.exposure) > 0 && (
            <Typography variant="caption" color="textSecondary" display="block">
              {dollars(result.clawback.exposure)} clawback exposure
            </Typography>
          )}
        </TableCell>
        <TableCell align="right">{ratio(result.metrics.gpShareOfProfit)}</TableCell>
        <TableCell align="right">{ratio(result.metrics.lpIrr)}</TableCell>
        <TableCell align="right">{multiple(result.metrics.lpMultiple)}</TableCell>
        {[result.milestones.capitalReturned, lastHurdle, result.milestones.firstCarry].map((milestone, i) => (
          <TableCell key={i} sx={{ whiteSpace: 'nowrap' }}>
            {milestone ? `${milestone.years.toFixed(1)} yrs` : 'Not reached'}
            {milestone && <Typography variant="caption" color="textSecondary" display="block">{formatDay(milestone.date)}</Typography>}
          </TableCell>
        ))}
        <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>{actions}</TableCell>
      </TableRow>
    );
  };

  const action = (label: string, icon: React.ReactNode, onClick: () => void) => (
    <Tooltip title={label} key={label}>
      <IconButton size="small" aria-label={label} onClick={onClick}>{icon}</IconButton>
    </Tooltip>
  );

  return (
    <Box sx={{ p: 3 }}>
      <Box display="flex" justifyContent="space-between" alignItems="flex-start" flexWrap="wrap" gap={2} sx={{ mb: 3 }}>
        <Box>
          <Typography variant="h4" component="h1">Scenarios</Typography>
          <Typography color="textSecondary">
            What changes for LPs and the GP if the waterfall terms or the exits change.
          </Typography>
        </Box>
        <Box display="flex" gap={2} alignItems="center">
          <TextField select size="small" label="Fund" value={funds.length ? fundId : ''} sx={{ minWidth: 260 }}
            onChange={(e) => setQuery({ fundId: e.target.value })}>
            {funds.map((fund) => <MenuItem key={fund.id} value={String(fund.id)}>{fund.name}</MenuItem>)}
          </TextField>
          <Button variant="contained" startIcon={<AddIcon />} disabled={!fundId} onClick={() => navigate(`/scenarios/new?fundId=${fundId}`)}>
            New scenario
          </Button>
        </Box>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {!error && fundId && !comparison && <LinearProgress />}
      {!error && funds.length === 0 && !fundId && <Alert severity="info">Create a fund to start building scenarios.</Alert>}

      {comparison && (
        <>
          {Number(comparison.baseCase.result.totals.distributions) === 0 && comparison.scenarios.length === 0 && (
            <Alert severity="info" sx={{ mb: 2 }}>
              {comparison.fund.name} has no approved distributions yet, so the fund as it stands pays nothing out.
              Create a scenario and add the exits you expect.
            </Alert>
          )}
          <TableContainer component={Paper}>
            {/* Tight cells, so all ten columns and the row actions fit a 1366px screen. */}
            <Table size="small" sx={{ '& th, & td': { px: 1 } }}>
              <TableHead>
                <TableRow>
                  {COLUMNS.map((column, i) => (
                    <TableCell key={column} align={i >= 1 && i <= 5 ? 'right' : 'left'}>{column}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {row(
                  'base',
                  <>Fund as it stands <Chip size="small" label="base case" sx={{ ml: 1 }} /></>,
                  comparison.baseCase.terms,
                  comparison.baseCase.result,
                )}
                {comparison.scenarios.map((scenario) => row(
                  String(scenario.id),
                  scenario.name,
                  scenario.terms,
                  scenario.result,
                  [
                    ...(isManager
                      ? [
                          <Button
                            key="adopt"
                            size="small"
                            variant="outlined"
                            startIcon={<AdoptIcon fontSize="small" />}
                            onClick={() => setAdopting(scenario)}
                            sx={{ mr: 0.5, textTransform: 'none' }}
                          >
                            Adopt on fund
                          </Button>,
                        ]
                      : []),
                    action(`Edit ${scenario.name}`, <EditIcon fontSize="small" />, () => navigate(`/scenarios/${scenario.id}`)),
                    action(`Copy ${scenario.name}`, <CopyIcon fontSize="small" />, () => navigate(`/scenarios/new?fundId=${fundId}&from=${scenario.id}`)),
                    action(`Delete ${scenario.name}`, <DeleteIcon fontSize="small" />, () => remove(scenario)),
                  ],
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <Typography variant="caption" color="textSecondary" display="block" sx={{ mt: 1 }}>
            Timings count from the first contribution. The base case uses the fund&apos;s own terms, the capital paid in on its calls, and its approved distributions.
          </Typography>
        </>
      )}

      <Dialog open={Boolean(adopting)} onClose={() => !adoptBusy && setAdopting(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Adopt waterfall terms on {comparison?.fund.name || 'fund'}?</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 1.5 }}>
            This will replace the fund&apos;s active waterfall terms with those from scenario <strong>{adopting?.name}</strong> and sync the fund&apos;s preferred return and carried interest rates to Tier 1. Future waterfall calculations and the scenarios base case will use these terms.
          </Typography>
          {adopting && (
            <Alert severity="info">
              {describeTerms(adopting.terms)}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAdopting(null)} disabled={adoptBusy}>Cancel</Button>
          <Button variant="contained" onClick={confirmAdopt} disabled={adoptBusy}>
            {adoptBusy ? 'Adopting...' : 'Adopt on fund'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default ScenarioList;
