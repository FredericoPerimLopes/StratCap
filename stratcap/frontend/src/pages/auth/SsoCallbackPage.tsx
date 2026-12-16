import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Alert, Box, Card, CardContent, CircularProgress, Typography } from '@mui/material';
import { useAppDispatch } from '../../hooks/redux';
import { setCredentials } from '../../store/slices/authSlice';
import { safeReturnTo, ssoApi } from '../../services/ssoApi';
import { apiErrorMessage } from '../../utils/apiData';

/**
 * Landing page after the IdP round trip. The API redirects here with a single-use code in the
 * URL fragment (never sent to servers or in Referer); it is swapped for the session once.
 */
const SsoCallbackPage: React.FC = () => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  // React StrictMode runs effects twice in development; the code is single-use.
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const code = params.get('code');
    const returnTo = safeReturnTo(params.get('returnTo'));
    window.history.replaceState(null, '', window.location.pathname);

    if (!code) {
      setError('This sign-in link is invalid. Please sign in again.');
      return;
    }

    ssoApi
      .exchange(code)
      .then(({ user, token, refreshToken }) => {
        localStorage.setItem('token', token);
        localStorage.setItem('refreshToken', refreshToken);
        dispatch(setCredentials({ user, token, refreshToken }));
        navigate(returnTo, { replace: true });
      })
      .catch((err) => {
        setError(apiErrorMessage(err, 'Single sign-on could not be completed. Please sign in again.'));
      });
  }, [dispatch, navigate]);

  return (
    <Box sx={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', bgcolor: '#f8fafc' }}>
      <Card sx={{ maxWidth: 440, width: '100%', mx: 2, borderRadius: 3 }}>
        <CardContent sx={{ p: 5, textAlign: 'center' }}>
          {error ? (
            <>
              <Alert severity="error" sx={{ mb: 3, textAlign: 'left' }} role="alert">
                {error}
              </Alert>
              <Link to="/auth/login" style={{ color: '#1976d2', fontWeight: 600, textDecoration: 'none' }}>
                Back to sign in
              </Link>
            </>
          ) : (
            <>
              <CircularProgress sx={{ mb: 2 }} />
              <Typography variant="body1" color="text.secondary">
                Completing single sign-on...
              </Typography>
            </>
          )}
        </CardContent>
      </Card>
    </Box>
  );
};

export default SsoCallbackPage;
