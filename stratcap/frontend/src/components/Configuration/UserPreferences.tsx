// The signed-in user's own preferences and sign-in security. Each user sees and changes only their own.
import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, LinearProgress, Stack, Typography } from '@mui/material';
import { useSnackbar } from 'notistack';
import { Preferences, settingsAPI } from '../../services/accessApi';
import TwoStepSignIn from '../Security/TwoStepSignIn';
import SettingField from './SettingField';

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong');

const UserPreferences: React.FC = () => {
  const { enqueueSnackbar } = useSnackbar();
  const [preferences, setPreferences] = useState<Preferences>();
  const [values, setValues] = useState<Preferences['values']>({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const show = (loaded: Preferences) => {
    setPreferences(loaded);
    setValues(loaded.values);
  };

  useEffect(() => {
    settingsAPI.preferences().then(show).catch((e) => setError(errorText(e)));
  }, []);

  const changed = preferences ? Object.keys(values).filter((key) => values[key] !== preferences.values[key]) : [];

  const save = async () => {
    setSaving(true);
    try {
      show(await settingsAPI.setPreferences(Object.fromEntries(changed.map((key) => [key, values[key]]))));
      setError('');
      enqueueSnackbar('Preferences saved', { variant: 'success' });
    } catch (e) {
      setError(errorText(e));
    }
    setSaving(false);
  };

  return (
    <Box sx={{ p: 3, maxWidth: 900 }}>
      <Typography variant="h4" gutterBottom>User Preferences</Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>These apply to your account only.</Typography>
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}

      <Stack spacing={3}>
        <Card data-testid="preferences-card">
          <CardContent>
            <Typography variant="h6" sx={{ mb: 2 }}>Display</Typography>
            {!preferences && !error && <LinearProgress />}
            <Stack spacing={3}>
              {preferences?.definitions.map((definition) => (
                <SettingField
                  key={definition.key} definition={definition} value={values[definition.key]} disabled={saving}
                  onChange={(value) => setValues((current) => ({ ...current, [definition.key]: value }))}
                />
              ))}
            </Stack>
            {preferences && (
              <Box sx={{ display: 'flex', gap: 1, mt: 3 }}>
                <Button variant="contained" disabled={saving || changed.length === 0} onClick={save}>Save preferences</Button>
                <Button disabled={saving || changed.length === 0} onClick={() => setValues(preferences.values)}>Discard changes</Button>
              </Box>
            )}
          </CardContent>
        </Card>

        <TwoStepSignIn />
      </Stack>
    </Box>
  );
};

export default UserPreferences;
