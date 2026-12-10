// System settings: rules that hold for everyone. Anyone signed in can read them; an administrator changes them.
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Card, CardContent, LinearProgress, Stack, Typography } from '@mui/material';
import { useSnackbar } from 'notistack';
import { useAppSelector } from '../../hooks/redux';
import { hasRole, Setting, settingsAPI } from '../../services/accessApi';
import { formatWhen, usePreferences } from '../admin/auditFormat';
import SettingField from './SettingField';

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong');

const SystemSettings: React.FC = () => {
  const role = useAppSelector((state) => state.auth.user?.role);
  const { enqueueSnackbar } = useSnackbar();
  const { dateFormat } = usePreferences();
  const [settings, setSettings] = useState<Setting[]>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState('');
  const isAdmin = hasRole(role, 'admin');

  const reload = useCallback(async () => {
    try {
      setSettings(await settingsAPI.system());
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => { reload(); }, [reload]);

  // A setting takes effect the moment it is changed, so each one saves on its own.
  const save = async (setting: Setting, value: Setting['value']) => {
    setSaving(setting.key);
    try {
      const saved = await settingsAPI.setSystem(setting.key, value);
      setSettings((current) => current?.map((item) => (item.key === saved.key ? saved : item)));
      setError('');
      enqueueSnackbar(`${setting.label}: ${typeof value === 'boolean' ? (value ? 'on' : 'off') : value}`, { variant: 'success' });
    } catch (e) {
      setError(errorText(e));
      await reload();
    }
    setSaving('');
  };

  return (
    <Box sx={{ p: 3, maxWidth: 900 }}>
      <Typography variant="h4" gutterBottom>System Settings</Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>
        Rules that apply to everyone who uses StratCap. A change takes effect at once and is kept in the audit log.
      </Typography>

      {!isAdmin && <Alert severity="info" sx={{ mb: 2 }}>Only an administrator can change these settings.</Alert>}
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}
      {!settings && !error && <LinearProgress />}

      <Stack spacing={2}>
        {settings?.map((setting) => (
          <Card key={setting.key} data-testid={`system-setting-${setting.key}`}>
            <CardContent>
              <SettingField
                definition={setting} value={setting.value} disabled={!isAdmin || saving === setting.key}
                onChange={(value) => save(setting, value)}
              />
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1.5 }}>
                {setting.updatedAt
                  ? `Last changed ${formatWhen(setting.updatedAt, dateFormat)}${setting.updatedBy ? ` by ${setting.updatedBy.firstName} ${setting.updatedBy.lastName}` : ''}`
                  : 'Never changed: this is the default.'}
              </Typography>
            </CardContent>
          </Card>
        ))}
      </Stack>
    </Box>
  );
};

export default SystemSettings;
