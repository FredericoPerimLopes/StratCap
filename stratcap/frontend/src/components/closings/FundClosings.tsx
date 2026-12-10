// The Closings tab of a fund: the initial close and the later closes, with the close that is open below the list.
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Table, TableBody, TableCell,
  TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { Add as AddIcon } from '@mui/icons-material';
import { ClosingList, closingApi } from '../../services/closesApi';
import { useCanWrite } from '../Commitments/commitmentShared';
import { errorText, formatDay, today } from '../CreditFacility/creditShared';
import ClosingPanel from './ClosingPanel';
import { StatusChip, closeName, isPercent, money, percentAsRate, rateAsPercent } from './closingShared';

interface Props {
  fund: { id: number; name: string; status: string; currency?: string; preferredReturnRate?: string };
}

const NewCloseDialog: React.FC<Props & { initial: boolean; unassigned: ClosingList['unassigned']; onClose: () => void; onSaved: (id: number) => void }> = ({
  fund, initial, unassigned, onClose, onSaved,
}) => {
  const [date, setDate] = useState(today());
  const [percent, setPercent] = useState(rateAsPercent(fund.preferredReturnRate));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const closing = await closingApi.create({
        fundId: fund.id,
        closingDate: date,
        ...(initial ? {} : { equalizationInterestRate: percentAsRate(percent) }),
      });
      onSaved(closing.id);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <form onSubmit={submit} noValidate>
        <DialogTitle>{initial ? `Record the initial close of ${fund.name}` : `New later close of ${fund.name}`}</DialogTitle>
        <DialogContent>
          {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {initial
              ? `The initial close takes the fund's ${unassigned.count} open commitment${unassigned.count === 1 ? '' : 's'} (${money(unassigned.amount, fund.currency)}). There is nothing before it to true up.`
              : 'A later close starts as a draft. Assign new or increased commitments to it, check the equalization, then finalize it.'}
          </Typography>
          <TextField
            id="new-closing-date"
            label="Close date"
            type="date"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
            InputLabelProps={{ shrink: true }}
            fullWidth
            margin="dense"
          />
          {!initial && (
            <TextField
              id="new-closing-rate"
              label="Equalization interest (% a year)"
              required
              value={percent}
              onChange={(e) => setPercent(e.target.value)}
              error={!isPercent(percent)}
              helperText={isPercent(percent)
                ? 'Starts at the fund\'s preferred return. Simple interest on each catch-up, from the call\'s date to the close date. 0 charges none.'
                : 'A percentage between 0 and 100'}
              inputProps={{ inputMode: 'decimal' }}
              fullWidth
              margin="dense"
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="contained" disabled={busy || !date || (!initial && !isPercent(percent))}>
            {initial ? 'Record initial close' : 'Open close'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
};

const FundClosings: React.FC<Props> = ({ fund }) => {
  const canWrite = useCanWrite();
  const [list, setList] = useState<ClosingList>();
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number>();
  const cash = (value: string | number) => money(value, fund.currency);

  const reload = useCallback(async () => {
    try {
      const loaded = await closingApi.list(fund.id);
      setList(loaded);
      setError('');
      return loaded;
    } catch (e) {
      setError(errorText(e));
      return undefined;
    }
  }, [fund.id]);

  // The close still being worked on is the one to show first.
  useEffect(() => {
    reload().then((loaded) => {
      const draft = loaded?.closings.find((closing) => closing.status === 'draft');
      if (draft) {
        setOpenId(draft.id);
      }
    });
  }, [reload]);

  const closings = list?.closings || [];
  const hasInitial = closings.length > 0;
  const draft = closings.find((closing) => closing.status === 'draft');
  const open = closings.find((closing) => closing.id === openId && closing.closingType !== 'initial');
  const fundClosed = fund.status === 'closed';

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 2, mb: 2 }}>
        <Box>
          <Typography variant="h6">Closings</Typography>
          <Typography variant="body2" color="text.secondary">
            Investors who come in at a later close are trued up as if they had been in from the initial close.
          </Typography>
        </Box>
        {canWrite && list && (
          <Button
            variant="contained"
            startIcon={<AddIcon />}
            disabled={hasInitial && (!!draft || fundClosed)}
            title={draft ? `Finalize or delete close ${draft.closingNumber} first` : fundClosed ? 'This fund is closed' : ''}
            onClick={() => setCreating(true)}
          >
            {hasInitial ? 'New later close' : 'Record initial close'}
          </Button>
        )}
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {!list && !error && (
        <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
          <CircularProgress size={32} />
        </Box>
      )}

      {list && !hasInitial && (
        <Alert severity="info">
          {`This fund has no close on record. Record the initial close first: it takes the ${list.unassigned.count} open commitment${list.unassigned.count === 1 ? '' : 's'} the fund has now (${cash(list.unassigned.amount)}).`}
        </Alert>
      )}

      {hasInitial && (
        <TableContainer>
          <Table size="small" aria-label="Closings">
            <TableHead>
              <TableRow>
                <TableCell>Close</TableCell>
                <TableCell>Date</TableCell>
                <TableCell align="right">Commitments</TableCell>
                <TableCell align="right">Came in</TableCell>
                <TableCell align="right">Equalization interest</TableCell>
                <TableCell>Status</TableCell>
                <TableCell align="right" />
              </TableRow>
            </TableHead>
            <TableBody>
              {closings.map((closing) => (
                <TableRow key={closing.id} hover selected={closing.id === open?.id}>
                  <TableCell>{closeName(closing)}</TableCell>
                  <TableCell>{formatDay(closing.closingDate)}</TableCell>
                  <TableCell align="right">{closing.commitmentCount}</TableCell>
                  <TableCell align="right">{cash(closing.added)}</TableCell>
                  <TableCell align="right">
                    {closing.closingType === 'initial' ? '-' : `${rateAsPercent(closing.equalizationInterestRate)}%`}
                  </TableCell>
                  <TableCell>
                    <StatusChip status={closing.status} label={closing.status === 'completed' ? 'finalized' : closing.status} />
                  </TableCell>
                  <TableCell align="right">
                    {closing.closingType !== 'initial' && closing.id !== open?.id && (
                      <Button size="small" onClick={() => setOpenId(closing.id)}>
                        {closing.status === 'draft' && canWrite ? 'Work on it' : 'View'}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {hasInitial && list!.unassigned.count > 0 && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
          {`${list!.unassigned.count} open commitment${list!.unassigned.count === 1 ? ' was' : 's were'} added outside a close (${cash(list!.unassigned.amount)}). ` +
            'No true-up was made for them, and a later close treats them as already in the fund.'}
        </Typography>
      )}

      {open && (
        <ClosingPanel
          key={open.id}
          fund={fund}
          closing={open}
          canWrite={canWrite}
          onChanged={(gone) => {
            if (gone) {
              setOpenId(undefined);
            }
            reload();
          }}
        />
      )}

      {creating && list && (
        <NewCloseDialog
          fund={fund}
          initial={!hasInitial}
          unassigned={list.unassigned}
          onClose={() => setCreating(false)}
          onSaved={(id) => {
            setCreating(false);
            setOpenId(id);
            reload();
          }}
        />
      )}
    </Box>
  );
};

export default FundClosings;
