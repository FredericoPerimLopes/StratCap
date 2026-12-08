// Confirms one step of a drawdown or paydown, asking for whatever that step needs.
import React, { useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from '@mui/material';
import api from '../../services/api';
import { errorText } from './creditShared';

export interface Action {
  title: string;
  url: string;
  fields?: { name: string; label: string; type?: 'date'; required?: boolean; initial?: string }[];
}

const ActionDialog: React.FC<{ action: Action; onClose: () => void; onDone: (message: string) => void }> = ({
  action,
  onClose,
  onDone,
}) => {
  const fields = action.fields || [];
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(fields.map((f) => [f.name, f.initial || '']))
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const missing = fields.some((f) => f.required && !values[f.name].trim());

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await api.post(action.url, values);
      onDone(response.data.message);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <form onSubmit={submit}>
        <DialogTitle>{action.title}</DialogTitle>
        <DialogContent>
          {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
          {fields.map((f) => (
            <TextField
              key={f.name}
              id={f.name}
              label={f.label}
              type={f.type || 'text'}
              required={f.required}
              value={values[f.name]}
              onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
              InputLabelProps={f.type === 'date' ? { shrink: true } : undefined}
              fullWidth
              margin="dense"
            />
          ))}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>Back</Button>
          <Button type="submit" variant="contained" disabled={busy || missing}>
            Confirm
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
};

export default ActionDialog;
