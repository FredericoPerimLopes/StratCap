// One later close: its date and interest rate, the commitments it brings in, the true-up, and finalizing.
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Alert, Box, Button, IconButton, Paper, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField,
  Tooltip, Typography,
} from '@mui/material';
import { Add as AddIcon, Delete as DeleteIcon } from '@mui/icons-material';
import { Closing, Equalization, closingApi } from '../../services/closesApi';
import { errorText, formatDay } from '../CreditFacility/creditShared';
import ClosingLineDialog from './ClosingLineDialog';
import EqualizationTables from './EqualizationTables';
import { closeName, isPercent, money, percentAsRate, rateAsPercent } from './closingShared';

interface Props {
  fund: { id: number; name: string; currency?: string };
  closing: Closing;
  canWrite: boolean;
  /** Called after anything changed on the server. `gone` when the close was deleted. */
  onChanged: (gone?: boolean) => void;
}

const ClosingPanel: React.FC<Props> = ({ fund, closing, canWrite, onChanged }) => {
  const draft = closing.status === 'draft';
  const [date, setDate] = useState(closing.closingDate);
  const [percent, setPercent] = useState(rateAsPercent(closing.equalizationInterestRate));
  const [equalization, setEqualization] = useState<Equalization>();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const cash = (value: string | number) => money(value, fund.currency);
  const name = closeName(closing);

  const loadEqualization = useCallback(async () => {
    try {
      setEqualization(await closingApi.equalization(closing.id));
    } catch (e) {
      setError(errorText(e));
    }
  }, [closing.id]);

  // The close object changes whenever the list is reloaded, which is after every change.
  useEffect(() => {
    setDate(closing.closingDate);
    setPercent(rateAsPercent(closing.equalizationInterestRate));
    loadEqualization();
  }, [closing, loadEqualization]);

  const run = async (work: () => Promise<unknown>, gone = false) => {
    setBusy(true);
    setError('');
    try {
      await work();
      onChanged(gone);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const termsChanged = date !== closing.closingDate || percent !== rateAsPercent(closing.equalizationInterestRate);
  const saveTerms = () =>
    run(() => closingApi.update(closing.id, { closingDate: date, equalizationInterestRate: percentAsRate(percent) }));
  const finalize = () => {
    if (window.confirm(`Finalize ${name.toLowerCase()} of ${fund.name}? Its commitments take effect and the equalization call and distribution are created as drafts.`)) {
      run(() => closingApi.finalize(closing.id));
    }
  };
  const reopen = () => {
    if (window.confirm(`Reopen ${name.toLowerCase()}? Its draft equalization call and distribution are deleted and its commitments wait again.`)) {
      run(() => closingApi.reopen(closing.id));
    }
  };
  const remove = () => {
    if (window.confirm(`Delete ${name.toLowerCase()} with the commitments it would have brought in?`)) {
      run(() => closingApi.remove(closing.id), true);
    }
  };

  const blockers = equalization?.blockers || [];
  const untouched = !equalization?.activities
    || [equalization.activities.call, equalization.activities.distribution].every((activity) => !activity || activity.status === 'draft');

  return (
    <Paper variant="outlined" sx={{ p: 2, mt: 3 }} data-testid="closing-panel">
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 2, flexWrap: 'wrap' }}>
        <Box>
          <Typography variant="h6">{`${name} of ${fund.name}`}</Typography>
          <Typography variant="body2" color="text.secondary">
            {draft
              ? 'A draft. Nothing here takes effect until the close is finalized.'
              : `Finalized. ${cash(closing.added)} came in on ${formatDay(closing.closingDate)}, at equalization interest of ${rateAsPercent(closing.equalizationInterestRate)}% a year.`}
          </Typography>
        </Box>
        {canWrite && (
          <Box sx={{ display: 'flex', gap: 1 }}>
            {draft && <Button color="error" disabled={busy} onClick={remove}>Delete close</Button>}
            {draft && (
              <Tooltip title={closing.lines.length === 0 ? 'Add a commitment first' : blockers.length ? 'See what has to be settled first, below' : ''}>
                <span>
                  <Button variant="contained" disabled={busy || termsChanged || closing.lines.length === 0 || blockers.length > 0} onClick={finalize}>
                    Finalize close
                  </Button>
                </span>
              </Tooltip>
            )}
            {!draft && untouched && <Button disabled={busy} onClick={reopen}>Reopen close</Button>}
          </Box>
        )}
      </Box>

      {error && <Alert severity="error" sx={{ mt: 2 }} onClose={() => setError('')}>{error}</Alert>}

      {draft && canWrite && (
        <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start', mt: 2, flexWrap: 'wrap' }}>
          <TextField
            id="closing-date"
            label="Close date"
            type="date"
            size="small"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            InputLabelProps={{ shrink: true }}
          />
          <TextField
            id="closing-rate"
            label="Equalization interest (% a year)"
            size="small"
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
            error={!isPercent(percent)}
            helperText={isPercent(percent) ? 'Simple interest on each catch-up. 0 charges none.' : 'A percentage between 0 and 100'}
            inputProps={{ inputMode: 'decimal' }}
          />
          <Button variant="outlined" disabled={busy || !termsChanged || !date || !isPercent(percent)} onClick={saveTerms}>
            Save date and rate
          </Button>
        </Box>
      )}

      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mt: 3 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 'bold' }}>Commitments in this close</Typography>
        {draft && canWrite && (
          <Button size="small" startIcon={<AddIcon />} disabled={busy} onClick={() => setAdding(true)}>
            Add commitment
          </Button>
        )}
      </Box>
      {closing.lines.length === 0 ? (
        <Alert severity="info" sx={{ mt: 1 }}>
          No commitment is assigned to this close yet. Add a new investor, or an increase for one already in the fund.
        </Alert>
      ) : (
        <TableContainer>
          <Table size="small" aria-label="Commitments in this close">
            <TableHead>
              <TableRow>
                <TableCell>Investor</TableCell>
                <TableCell>Class</TableCell>
                <TableCell>Kind</TableCell>
                <TableCell align="right">Coming in</TableCell>
                {draft && canWrite && <TableCell align="right">Actions</TableCell>}
              </TableRow>
            </TableHead>
            <TableBody>
              {closing.lines.map((line) => {
                const investor = line.commitment?.investorEntity;
                return (
                  <TableRow key={line.id}>
                    <TableCell>{investor ? <Link to={`/investors/${investor.id}`}>{investor.name}</Link> : `Commitment ${line.commitmentId}`}</TableCell>
                    <TableCell>{line.commitment?.investorClass?.name || '-'}</TableCell>
                    <TableCell>{line.lineType === 'new' ? 'New commitment' : 'Increase'}</TableCell>
                    <TableCell align="right">{cash(line.amount)}</TableCell>
                    {draft && canWrite && (
                      <TableCell align="right">
                        <Tooltip title="Remove from this close">
                          <IconButton
                            size="small"
                            aria-label={`Remove ${investor?.name || 'commitment'} from this close`}
                            disabled={busy}
                            onClick={() => run(() => closingApi.removeLine(closing.id, line.id))}
                          >
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
              <TableRow sx={{ '& td': { fontWeight: 'bold', borderBottom: 0 } }}>
                <TableCell colSpan={3}>Total</TableCell>
                <TableCell align="right">{cash(closing.added)}</TableCell>
                {draft && canWrite && <TableCell />}
              </TableRow>
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {draft && closing.lines.length > 0 && blockers.length > 0 && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          This close cannot be finalized yet, because the true-up reads what every investor has paid in:
          <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
            {blockers.map((reason) => <li key={reason}>{reason}</li>)}
          </ul>
        </Alert>
      )}

      {equalization && (closing.lines.length > 0 || !draft) && (
        <EqualizationTables equalization={equalization} currency={fund.currency} />
      )}

      {adding && (
        <ClosingLineDialog
          fund={fund}
          closing={closing}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            onChanged();
          }}
        />
      )}
    </Paper>
  );
};

export default ClosingPanel;
