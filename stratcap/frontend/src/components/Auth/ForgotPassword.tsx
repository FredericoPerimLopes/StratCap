import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Alert, Box, Button, Card, CardContent, Link, TextField, Typography } from '@mui/material';
import { authAPI } from '../../services/api';

const ForgotPassword: React.FC = () => {
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSending(true);
    try {
      const response = await authAPI.requestPasswordReset(email.trim());
      setSent(response.data.message || 'If an account exists with this email, a password reset link has been sent.');
    } catch (err: any) {
      setError(err.message || 'The request could not be sent.');
    } finally {
      setSending(false);
    }
  };

  return (
    <Box sx={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', p: 2 }}>
      <Card sx={{ width: '100%', maxWidth: 440 }}>
        <CardContent sx={{ p: 4 }}>
          <Typography variant="h5" fontWeight={600} gutterBottom>
            Reset your password
          </Typography>
          {sent ? (
            <Alert severity="success" sx={{ mt: 2 }}>{sent}</Alert>
          ) : (
            <form onSubmit={onSubmit}>
              <Typography color="text.secondary" sx={{ mb: 3 }}>
                Enter your account email and we will send a link to set a new password.
              </Typography>
              {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
              <TextField
                label="Email address"
                type="email"
                fullWidth
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={sending}
                sx={{ mb: 3 }}
              />
              <Button type="submit" variant="contained" fullWidth size="large" disabled={sending || !email.trim()}>
                {sending ? 'Sending…' : 'Send reset link'}
              </Button>
            </form>
          )}
          <Box sx={{ mt: 3, textAlign: 'center' }}>
            <Link component={RouterLink} to="/auth/login">Back to sign in</Link>
          </Box>
        </CardContent>
      </Card>
    </Box>
  );
};

export default ForgotPassword;
