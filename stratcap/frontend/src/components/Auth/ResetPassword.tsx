import React, { useState } from 'react';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, Card, CardContent, Link, TextField, Typography } from '@mui/material';
import { authAPI } from '../../services/api';

// The server requires at least 8 characters (schemas.resetPassword).
const MIN_LENGTH = 8;

const ResetPassword: React.FC = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const token = searchParams.get('token') || '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tooShort = password.length > 0 && password.length < MIN_LENGTH;
  const mismatch = confirm.length > 0 && confirm !== password;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await authAPI.resetPassword(token, password);
      navigate('/auth/login', { replace: true });
    } catch (err: any) {
      setError(err.message || 'The password could not be reset.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box sx={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', p: 2 }}>
      <Card sx={{ width: '100%', maxWidth: 440 }}>
        <CardContent sx={{ p: 4 }}>
          <Typography variant="h5" fontWeight={600} gutterBottom>
            Set a new password
          </Typography>
          {!token ? (
            <Alert severity="error" sx={{ mt: 2 }}>
              This link has no reset token. Request a new link from the sign-in page.
            </Alert>
          ) : (
            <form onSubmit={onSubmit}>
              {error && <Alert severity="error" sx={{ my: 2 }}>{error}</Alert>}
              <TextField
                label="New password"
                type="password"
                fullWidth
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                error={tooShort}
                helperText={tooShort ? `At least ${MIN_LENGTH} characters` : ' '}
                disabled={saving}
                sx={{ mt: 2 }}
              />
              <TextField
                label="Confirm new password"
                type="password"
                fullWidth
                required
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                error={mismatch}
                helperText={mismatch ? 'The passwords do not match' : ' '}
                disabled={saving}
                sx={{ mt: 1, mb: 2 }}
              />
              <Button
                type="submit"
                variant="contained"
                fullWidth
                size="large"
                disabled={saving || password.length < MIN_LENGTH || confirm !== password}
              >
                {saving ? 'Saving…' : 'Set password'}
              </Button>
            </form>
          )}
          <Box sx={{ mt: 3, textAlign: 'center' }}>
            <Link component={RouterLink} to="/auth/forgot-password">Request a new link</Link>
          </Box>
        </CardContent>
      </Card>
    </Box>
  );
};

export default ResetPassword;
