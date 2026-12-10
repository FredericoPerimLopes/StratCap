// Adds an investor to a draft close: a new commitment, or an increase of the one they hold.
import React, { useEffect, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, TextField } from '@mui/material';
import api from '../../services/api';
import { closingApi } from '../../services/closesApi';
import { errorText } from '../CreditFacility/creditShared';
import InvestorPicker, { InvestorOption } from './InvestorPicker';
import { isAmount, plainAmount } from './closingShared';

interface Props {
  fund: { id: number; name: string; currency?: string };
  closing: { id: number; closingNumber: number };
  onClose: () => void;
  onSaved: () => void;
}

const ClosingLineDialog: React.FC<Props> = ({ fund, closing, onClose, onSaved }) => {
  const [investor, setInvestor] = useState<InvestorOption | null>(null);
  const [classes, setClasses] = useState<Array<{ id: number; name: string; isDefault?: boolean }>>([]);
  const [classId, setClassId] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get(`/funds/${fund.id}/investor-classes`)
      .then((response) => setClasses(response.data.data))
      .catch((e) => setError(errorText(e)));
  }, [fund.id]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await closingApi.addLine(closing.id, {
        investorEntityId: investor!.id,
        investorClassId: classId ? Number(classId) : undefined,
        amount: plainAmount(amount),
      });
      onSaved();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <form onSubmit={submit} noValidate>
        <DialogTitle>{`Add commitment to close ${closing.closingNumber} of ${fund.name}`}</DialogTitle>
        <DialogContent>
          {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
          <InvestorPicker
            id="closing-line-investor"
            label="Investor"
            value={investor}
            onChange={setInvestor}
            onError={setError}
            helperText="An investor already in the fund gets an increase of their commitment. Anyone else gets a new commitment, which stays pending until the close is finalized."
          />
          <TextField
            id="closing-line-amount"
            label={`Amount coming in at this close${fund.currency ? ` (${fund.currency})` : ''}`}
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            error={amount !== '' && !isAmount(amount)}
            helperText={amount !== '' && !isAmount(amount) ? 'Enter an amount above zero, such as 2,500,000.00' : 'For an increase, enter the increase only.'}
            inputProps={{ inputMode: 'decimal' }}
            fullWidth
            margin="dense"
          />
          <TextField
            id="closing-line-class"
            select
            label="Investor class"
            value={classId}
            onChange={(e) => setClassId(e.target.value)}
            helperText="Optional. Left as it is, a new commitment goes into the fund's default class and an increase follows the commitment already held."
            SelectProps={{ displayEmpty: true }}
            InputLabelProps={{ shrink: true }}
            fullWidth
            margin="dense"
          >
            <MenuItem value="">Fund default</MenuItem>
            {classes.map((c) => (
              <MenuItem key={c.id} value={String(c.id)}>{`${c.name}${c.isDefault ? ' (default)' : ''}`}</MenuItem>
            ))}
          </TextField>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="contained" disabled={busy || !investor || !isAmount(amount)}>
            Add to close
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
};

export default ClosingLineDialog;
