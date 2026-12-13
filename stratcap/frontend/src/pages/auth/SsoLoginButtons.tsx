import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, Divider, Typography } from '@mui/material';
import { Login as LoginIcon } from '@mui/icons-material';
import { ssoApi, ssoErrorMessage, SsoProvider } from '../../services/ssoApi';

interface SsoLoginButtonsProps {
  returnTo?: string;
}

/** "Sign in with <IdP>" buttons for each enabled provider; renders nothing when SSO is off. */
const SsoLoginButtons: React.FC<SsoLoginButtonsProps> = ({ returnTo }) => {
  const [providers, setProviders] = useState<SsoProvider[]>([]);
  const [searchParams] = useSearchParams();
  const errorMessage = ssoErrorMessage(searchParams.get('sso_error'));

  useEffect(() => {
    let active = true;
    ssoApi
      .getConfig()
      .then((config) => {
        if (active) setProviders(config.providers);
      })
      .catch(() => {
        // SSO config is optional: without it the password form is the only way in.
      });
    return () => {
      active = false;
    };
  }, []);

  if (!providers.length && !errorMessage) return null;

  return (
    <Box sx={{ mb: 3 }} data-testid="sso-login">
      {errorMessage && (
        <Alert severity="error" sx={{ mb: 2, borderRadius: 2 }} role="alert">
          {errorMessage}
        </Alert>
      )}
      {providers.length > 0 && (
        <>
          <Divider sx={{ mb: 2 }}>
            <Typography variant="caption" color="text.secondary">
              or
            </Typography>
          </Divider>
          {providers.map((provider) => (
            <Button
              key={provider.id}
              fullWidth
              variant="outlined"
              size="large"
              startIcon={<LoginIcon />}
              href={ssoApi.loginUrl(provider, returnTo)}
              sx={{ mb: 1.5, textTransform: 'none', borderRadius: 2, fontWeight: 600 }}
            >
              Sign in with {provider.displayName}
            </Button>
          ))}
        </>
      )}
    </Box>
  );
};

export default SsoLoginButtons;
