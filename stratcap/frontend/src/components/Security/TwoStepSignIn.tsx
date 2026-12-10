// Two-step sign-in for the signed-in user: enrol an authenticator app with a QR code, confirm it
// with a code, and turn it off again with a current code.
import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import { useSnackbar } from 'notistack';
import { twoStepAPI } from '../../services/accessApi';

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong');
const digits = (value: string) => value.replace(/\D/g, '').slice(0, 6);

const TwoStepSignIn: React.FC = () => {
  const { enqueueSnackbar } = useSnackbar();
  const [enabled, setEnabled] = useState<boolean>();
  const [enrolment, setEnrolment] = useState<{ secret: string; qrCode: string }>();
  const [turningOff, setTurningOff] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    twoStepAPI.status().then((status) => setEnabled(status.enabled)).catch((e) => setError(errorText(e)));
  }, []);

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
      setCode('');
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };

  const start = () => attempt(async () => setEnrolment(await twoStepAPI.setup()));
  const confirm = () => attempt(async () => {
    await twoStepAPI.confirm(code);
    setEnrolment(undefined);
    setEnabled(true);
    enqueueSnackbar('Two-step sign-in is on. You will be asked for a code the next time you sign in.', { variant: 'success' });
  });
  const turnOff = () => attempt(async () => {
    await twoStepAPI.disable(code);
    setTurningOff(false);
    setEnabled(false);
    enqueueSnackbar('Two-step sign-in is off', { variant: 'info' });
  });

  const codeField = (
    <TextField
      size="small" label="Six-digit code" value={code} autoComplete="one-time-code"
      onChange={(event) => setCode(digits(event.target.value))}
      slotProps={{ htmlInput: { inputMode: 'numeric', 'data-testid': 'two-step-code' } }}
    />
  );

  return (
    <Card data-testid="two-step-card">
      <CardContent>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
          <Typography variant="h6">Two-step sign-in</Typography>
          {enabled !== undefined && <Chip size="small" color={enabled ? 'success' : 'default'} label={enabled ? 'On' : 'Off'} />}
        </Box>
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          After your password, StratCap asks for a code from an authenticator app on your phone
          (Google Authenticator, Microsoft Authenticator, 1Password and others).
        </Typography>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {enabled === undefined && !error && <CircularProgress size={20} />}

        {enabled === false && !enrolment && (
          <Button variant="contained" disabled={busy} onClick={start}>Set up two-step sign-in</Button>
        )}

        {enabled === false && enrolment && (
          <Stack spacing={2} alignItems="flex-start">
            <Typography>1. Scan this code with your authenticator app, or type the key in by hand.</Typography>
            <img src={enrolment.qrCode} alt="QR code for your authenticator app" width={180} height={180} />
            <Typography variant="body2" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }} data-testid="two-step-secret">
              {enrolment.secret}
            </Typography>
            <Typography>2. Enter the code the app shows to finish. Until you do, nothing changes.</Typography>
            <Box sx={{ display: 'flex', gap: 1 }}>
              {codeField}
              <Button variant="contained" disabled={busy || code.length !== 6} onClick={confirm}>Turn on</Button>
              <Button disabled={busy} onClick={() => { setEnrolment(undefined); setCode(''); setError(''); }}>Cancel</Button>
            </Box>
          </Stack>
        )}

        {enabled && !turningOff && (
          <Stack spacing={1} alignItems="flex-start">
            <Button color="error" onClick={() => setTurningOff(true)}>Turn off</Button>
            <Typography variant="body2" color="text.secondary">
              Lost your phone? An administrator can turn two-step sign-in off for you from the Users screen.
            </Typography>
          </Stack>
        )}

        {enabled && turningOff && (
          <Stack spacing={2} alignItems="flex-start">
            <Typography>Enter a current code from your authenticator app to turn two-step sign-in off.</Typography>
            <Box sx={{ display: 'flex', gap: 1 }}>
              {codeField}
              <Button variant="contained" color="error" disabled={busy || code.length !== 6} onClick={turnOff}>Turn off</Button>
              <Button disabled={busy} onClick={() => { setTurningOff(false); setCode(''); setError(''); }}>Cancel</Button>
            </Box>
          </Stack>
        )}
      </CardContent>
    </Card>
  );
};

export default TwoStepSignIn;
