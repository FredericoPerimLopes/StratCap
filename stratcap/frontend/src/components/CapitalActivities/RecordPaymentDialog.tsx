// Records money received on a capital call allocation, or the payout of a distribution allocation.
import React, { useState } from 'react';
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography,
} from '@mui/material';
import { Decimal } from 'decimal.js';
import { capitalActivityAPI } from '../../services/api';
import { errorText, money, today } from '../CreditFacility/creditShared';

export interface AllocationRow {
  id: number;
  investor: string;
  investorClass: string;
  due: Decimal;
  paid: Decimal;
  outstanding: Decimal;
  status: string;
  lastPaid?: string | null;
  notes?: string | null;
}

const cash = (value: Decimal) => money(value.toFixed(2));

// What was typed, as a plain amount with at most two decimals, or null.
const parseAmount = (typed: string): Decimal | null => {
  const plain = typed.replace(/[$,\s]/g, '');
  return /^\d+(\.\d{1,2})?$/.test(plain) ? new Decimal(plain) : null;
};

const RecordPaymentDialog: React.FC<{
  kind: 'capital_call' | 'distribution';
  row: AllocationRow;
  onClose: () => void;
  onDone: (message: string) => void;
}> = ({ kind, row, onClose, onDone }) => {
  const isCall = kind === 'capital_call';
  const [amount, setAmount] = useState(row.outstanding.toFixed(2));
  const [date, setDate] = useState(today());
  const [reference, setReference] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const received = isCall ? parseAmount(amount) : row.outstanding;
  let problem = '';
  if (!received) problem = 'Enter an amount with at most two decimals, such as 2500.00';
  else if (received.lessThanOrEqualTo(0)) problem = 'The amount must be more than zero';
  else if (received.greaterThan(row.outstanding)) {
    problem = `Only ${cash(row.outstanding)} is outstanding. Overpayments are not accepted.`;
  }
  const newTotal = received && !problem ? row.paid.add(received) : null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!received || problem || !date) return;
    setBusy(true);
    setError('');
    // The allocation keeps one notes field, so a reference is added to it with its date and amount.
    const line = reference.trim() && `${date} ${cash(received)}: ${reference.trim()}`;
    const notes = line ? [row.notes, line].filter(Boolean).join('\n') : undefined;
    try {
      if (isCall) {
        await capitalActivityAPI.recordCapitalCallPayment(row.id, {
          amountReceived: received.toFixed(2), paidDate: date, notes,
        });
        const left = row.outstanding.sub(received);
        onDone(
          `Recorded ${cash(received)} from ${row.investor}. ` +
            (left.isZero() ? 'Paid in full.' : `${cash(left)} still outstanding.`)
        );
      } else {
        await capitalActivityAPI.recordDistributionPayout(row.id, { paymentDate: date, notes });
        onDone(`Recorded the ${cash(received)} payout to ${row.investor}.`);
      }
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xs">
      <form onSubmit={submit} noValidate>
        <DialogTitle>{isCall ? `Record payment from ${row.investor}` : `Record payout to ${row.investor}`}</DialogTitle>
        <DialogContent>
          {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
          <Typography variant="body2" color="textSecondary" sx={{ mb: 1 }}>
            {isCall
              ? `${cash(row.due)} due · ${cash(row.paid)} paid to date · ${cash(row.outstanding)} outstanding`
              : `${cash(row.outstanding)} is paid out in full. A distribution cannot be paid in part.`}
          </Typography>
          {isCall && (
            <TextField
              id="paymentAmount"
              label="Amount received in this payment"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              error={Boolean(problem)}
              helperText={
                problem ||
                (newTotal &&
                  `Total paid becomes ${cash(newTotal)}: ${newTotal.equals(row.due) ? 'paid in full' : 'partly paid'}`)
              }
              inputProps={{ inputMode: 'decimal' }}
              autoFocus
              required
              fullWidth
              margin="dense"
            />
          )}
          <TextField
            id="paymentDate"
            label={isCall ? 'Date received' : 'Date paid out'}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            InputLabelProps={{ shrink: true }}
            required
            fullWidth
            margin="dense"
          />
          <TextField
            id="paymentNotes"
            label="Reference or notes"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            fullWidth
            margin="dense"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>Back</Button>
          <Button type="submit" variant="contained" disabled={busy || Boolean(problem) || !date}>
            {isCall ? 'Record payment' : 'Record payout'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
};

export default RecordPaymentDialog;
