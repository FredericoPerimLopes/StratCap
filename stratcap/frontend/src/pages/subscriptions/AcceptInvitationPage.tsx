import React, { useEffect, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, Card, CardContent, CircularProgress, TextField, Typography } from '@mui/material';
import { apiErrorMessage } from '../../utils/apiData';
import { subscriptionsApi } from '../../services/subscriptionsApi';

const passwordProblems = (pw: string): string[] => [
  pw.length < 12 && 'at least 12 characters',
  !/[a-z]/.test(pw) && 'a lowercase letter',
  !/[A-Z]/.test(pw) && 'an uppercase letter',
  !/\d/.test(pw) && 'a digit',
].filter(Boolean) as string[];

/** Public page behind the emailed link: the invitee sets a password, which consumes the single-use token. */
const AcceptInvitationPage: React.FC = () => {
  const [params] = useSearchParams();
  const [token] = useState(() => params.get('token') ?? '');
  const [invite, setInvite] = useState<{ email: string; fundName: string | null; expiresAt: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    // Keep the token out of the address bar, history and Referer headers once it has been read.
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
    if (!/^[a-f0-9]{64}$/.test(token)) {
      setError('This invitation link is invalid or incomplete.');
      setLoading(false);
      return;
    }
    subscriptionsApi.inspectInvitation(token)
      .then(setInvite)
      .catch((err) => setError(apiErrorMessage(err, 'This invitation is invalid or has expired.')))
      .finally(() => setLoading(false));
  }, [token]);

  const problems = passwordProblems(password);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await subscriptionsApi.acceptInvitation(token, password);
      setDone(res.email);
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not accept the invitation'));
    } finally {
      setBusy(false);
      setPassword('');
      setConfirm('');
    }
  };

  return (
    <Box sx={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'background.default', p: 2 }}>
      <Card sx={{ maxWidth: 460, width: '100%' }}>
        <CardContent>
          <Typography variant="h5" component="h1" fontWeight={700} gutterBottom>Accept your invitation</Typography>
          {loading && <Box sx={{ textAlign: 'center', py: 3 }}><CircularProgress /></Box>}
          {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
          {done ? (
            <>
              <Alert severity="success" sx={{ mb: 2 }}>Your account is ready. Sign in as {done} to complete your subscription in the LP portal.</Alert>
              <Button variant="contained" fullWidth component={RouterLink} to="/auth/login">Sign in</Button>
            </>
          ) : invite && (
            <Box component="form" onSubmit={submit}>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                You have been invited to subscribe{invite.fundName ? ` to ${invite.fundName}` : ''}. Choose a password for <strong>{invite.email}</strong>.
                This link can be used once and expires {new Date(invite.expiresAt).toLocaleString()}.
              </Typography>
              <TextField fullWidth margin="dense" type="password" label="Password" value={password} onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password" helperText={password && problems.length ? `Needs ${problems.join(', ')}` : '12+ characters with upper, lower case and a digit'} error={!!password && problems.length > 0} />
              <TextField fullWidth margin="dense" type="password" label="Confirm password" value={confirm} onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password" error={!!confirm && confirm !== password} helperText={confirm && confirm !== password ? 'Passwords do not match' : ' '} />
              <Button type="submit" variant="contained" fullWidth sx={{ mt: 1 }} disabled={busy || problems.length > 0 || confirm !== password}>
                {busy ? 'Setting up…' : 'Create account'}
              </Button>
            </Box>
          )}
          {!loading && !invite && !done && <Button sx={{ mt: 1 }} component={RouterLink} to="/auth/login">Go to sign in</Button>}
        </CardContent>
      </Card>
    </Box>
  );
};

export default AcceptInvitationPage;
