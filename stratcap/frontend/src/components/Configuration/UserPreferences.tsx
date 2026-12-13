import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  FormControl,
  FormControlLabel,
  FormLabel,
  Grid,
  MenuItem,
  Radio,
  RadioGroup,
  Switch,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import { Save as SaveIcon, Undo as UndoIcon } from '@mui/icons-material';
import { useSnackbar } from 'notistack';
import { configurationAPI } from '../../services/api';
import { apiErrorMessage, asList, SUPPORTED_CURRENCIES } from '../../utils/apiData';

type Category = 'ui' | 'notification' | 'display' | 'general';
type DataType = 'string' | 'number' | 'boolean';

interface PreferenceDef {
  key: string;
  category: Category;
  dataType: DataType;
  defaultValue: string | number | boolean;
}

/** Every preference this screen edits, with the default used when nothing is stored yet. */
export const PREFERENCE_DEFS: PreferenceDef[] = [
  { key: 'theme', category: 'ui', dataType: 'string', defaultValue: 'light' },
  { key: 'compactMode', category: 'ui', dataType: 'boolean', defaultValue: false },
  { key: 'sidebarCollapsed', category: 'ui', dataType: 'boolean', defaultValue: false },
  { key: 'defaultLandingPage', category: 'ui', dataType: 'string', defaultValue: '/' },
  { key: 'emailNotifications', category: 'notification', dataType: 'boolean', defaultValue: true },
  { key: 'capitalCallNotifications', category: 'notification', dataType: 'boolean', defaultValue: true },
  { key: 'distributionNotifications', category: 'notification', dataType: 'boolean', defaultValue: true },
  { key: 'documentApprovalNotifications', category: 'notification', dataType: 'boolean', defaultValue: true },
  { key: 'notificationFrequency', category: 'notification', dataType: 'string', defaultValue: 'immediate' },
  { key: 'currencyDisplay', category: 'display', dataType: 'string', defaultValue: 'USD' },
  { key: 'dateFormat', category: 'display', dataType: 'string', defaultValue: 'MM/DD/YYYY' },
  { key: 'numberFormat', category: 'display', dataType: 'string', defaultValue: 'en-US' },
  { key: 'tableRowsPerPage', category: 'display', dataType: 'number', defaultValue: 25 },
  { key: 'showCompactNumbers', category: 'display', dataType: 'boolean', defaultValue: false },
  { key: 'language', category: 'general', dataType: 'string', defaultValue: 'en' },
  { key: 'timezone', category: 'general', dataType: 'string', defaultValue: 'UTC' },
];

type Values = Record<string, string | number | boolean>;

const DEFAULTS: Values = Object.fromEntries(PREFERENCE_DEFS.map((d) => [d.key, d.defaultValue]));

const coerce = (def: PreferenceDef, raw: unknown): string | number | boolean => {
  if (raw === null || raw === undefined) return def.defaultValue;
  if (def.dataType === 'boolean') return raw === true || raw === 'true';
  if (def.dataType === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : def.defaultValue;
  }
  return String(raw);
};

/** Read stored preferences whether the API returns rows or a `{ key: value }` map. */
export const readPreferences = (payload: any): Values => {
  const stored: Record<string, unknown> = {};
  const rows = asList<any>(payload?.data?.preferences ?? payload?.preferences ?? payload);
  if (rows.length > 0) {
    rows.forEach((r) => {
      if (r?.preferenceKey) stored[r.preferenceKey] = r.parsedValue ?? r.value ?? r.preferenceValue;
    });
  } else {
    const map = payload?.data?.preferences ?? payload?.data ?? payload;
    if (map && typeof map === 'object' && !Array.isArray(map)) Object.assign(stored, map);
  }
  const values: Values = { ...DEFAULTS };
  PREFERENCE_DEFS.forEach((d) => {
    if (d.key in stored) values[d.key] = coerce(d, stored[d.key]);
  });
  return values;
};

const TIMEZONES = ['UTC', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Europe/London', 'Europe/Zurich', 'Asia/Singapore', 'Asia/Tokyo'];

const UserPreferences: React.FC = () => {
  const { enqueueSnackbar } = useSnackbar();
  const [saved, setSaved] = useState<Values>(DEFAULTS);
  const [values, setValues] = useState<Values>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await configurationAPI.getPreferences();
      const read = readPreferences(res.data);
      setSaved(read);
      setValues(read);
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to load your preferences'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const changedKeys = useMemo(() => PREFERENCE_DEFS.filter((d) => values[d.key] !== saved[d.key]).map((d) => d.key), [values, saved]);

  const set = (key: string) => (value: string | number | boolean) => setValues((prev) => ({ ...prev, [key]: value }));

  const handleSave = async () => {
    if (changedKeys.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      const preferences = PREFERENCE_DEFS.filter((d) => changedKeys.includes(d.key)).map((d) => ({
        preferenceKey: d.key,
        preferenceValue: values[d.key],
        category: d.category,
        dataType: d.dataType,
      }));
      await configurationAPI.updatePreferences({ preferences });
      // Re-read from the server so the screen shows what was actually persisted.
      await load();
      enqueueSnackbar(`Saved ${preferences.length} preference${preferences.length === 1 ? '' : 's'}`, { variant: 'success' });
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to save your preferences'));
    } finally {
      setSaving(false);
    }
  };

  const toggle = (key: string, label: string, help?: string) => (
    <Grid size={{ xs: 12, md: 6 }} key={key}>
      <FormControlLabel
        control={<Switch checked={Boolean(values[key])} onChange={(e) => set(key)(e.target.checked)} />}
        label={label}
      />
      {help && (
        <Typography variant="caption" color="text.secondary" display="block" sx={{ ml: 6, mt: -0.5 }}>
          {help}
        </Typography>
      )}
    </Grid>
  );

  const select = (key: string, label: string, options: Array<{ value: string | number; label: string }>) => (
    <Grid size={{ xs: 12, md: 6 }} key={key}>
      <TextField
        select
        fullWidth
        label={label}
        value={values[key]}
        onChange={(e) => {
          const def = PREFERENCE_DEFS.find((d) => d.key === key)!;
          set(key)(coerce(def, e.target.value));
        }}
      >
        {options.map((o) => (
          <MenuItem key={String(o.value)} value={o.value}>
            {o.label}
          </MenuItem>
        ))}
      </TextField>
    </Grid>
  );

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h4">User Preferences</Typography>
          <Typography variant="body2" color="text.secondary">
            Saved to your account, so they follow you across browsers and reloads.
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button startIcon={<UndoIcon />} onClick={() => setValues(saved)} disabled={changedKeys.length === 0 || saving}>
            Discard
          </Button>
          <Button variant="contained" startIcon={<SaveIcon />} onClick={handleSave} disabled={changedKeys.length === 0 || saving || loading}>
            {saving ? 'Saving…' : changedKeys.length ? `Save ${changedKeys.length} change${changedKeys.length === 1 ? '' : 's'}` : 'Saved'}
          </Button>
        </Box>
      </Box>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}

      <Card>
        <Box sx={{ borderBottom: 1, borderColor: 'divider', px: 2 }}>
          <Tabs value={tab} onChange={(_, v) => setTab(v)} aria-label="Preference sections">
            <Tab label="Theme & Layout" />
            <Tab label="Notifications" />
            <Tab label="Display" />
            <Tab label="Regional" />
          </Tabs>
        </Box>
        <CardContent>
          {loading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
              <CircularProgress />
            </Box>
          ) : (
            <Grid container spacing={3}>
              {tab === 0 && (
                <>
                  <Grid size={12}>
                    <FormControl>
                      <FormLabel id="pref-theme">Theme</FormLabel>
                      <RadioGroup row aria-labelledby="pref-theme" value={values.theme} onChange={(e) => set('theme')(e.target.value)}>
                        <FormControlLabel value="light" control={<Radio />} label="Light" />
                        <FormControlLabel value="dark" control={<Radio />} label="Dark" />
                        <FormControlLabel value="auto" control={<Radio />} label="Match system" />
                      </RadioGroup>
                    </FormControl>
                  </Grid>
                  {toggle('compactMode', 'Compact mode', 'Tighter spacing in tables and forms.')}
                  {toggle('sidebarCollapsed', 'Collapse sidebar by default')}
                  {select('defaultLandingPage', 'Landing page after sign-in', [
                    { value: '/', label: 'Dashboard' },
                    { value: '/funds', label: 'Funds' },
                    { value: '/investments', label: 'Investments' },
                    { value: '/capital-activities', label: 'Capital Activities' },
                    { value: '/reports', label: 'Reports' },
                  ])}
                </>
              )}
              {tab === 1 && (
                <>
                  {toggle('emailNotifications', 'Email notifications', 'Master switch for all email alerts.')}
                  {toggle('capitalCallNotifications', 'Capital call notices')}
                  {toggle('distributionNotifications', 'Distribution notices')}
                  {toggle('documentApprovalNotifications', 'Documents awaiting my approval')}
                  {select('notificationFrequency', 'Delivery', [
                    { value: 'immediate', label: 'Immediately' },
                    { value: 'daily', label: 'Daily digest' },
                    { value: 'weekly', label: 'Weekly digest' },
                  ])}
                </>
              )}
              {tab === 2 && (
                <>
                  {select('currencyDisplay', 'Default display currency', SUPPORTED_CURRENCIES.map((c) => ({ value: c, label: c })))}
                  {select('dateFormat', 'Date format', [
                    { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY' },
                    { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY' },
                    { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD (ISO)' },
                  ])}
                  {select('numberFormat', 'Number format', [
                    { value: 'en-US', label: '1,234,567.89' },
                    { value: 'de-DE', label: '1.234.567,89' },
                    { value: 'fr-CH', label: "1'234'567.89" },
                  ])}
                  {select('tableRowsPerPage', 'Rows per table page', [10, 25, 50, 100].map((n) => ({ value: n, label: String(n) })))}
                  {toggle('showCompactNumbers', 'Abbreviate large amounts', 'Show $12.5M instead of $12,500,000.00 on dashboards.')}
                </>
              )}
              {tab === 3 && (
                <>
                  {select('language', 'Language', [
                    { value: 'en', label: 'English' },
                    { value: 'fr', label: 'Français' },
                    { value: 'de', label: 'Deutsch' },
                  ])}
                  {select('timezone', 'Time zone', TIMEZONES.map((t) => ({ value: t, label: t })))}
                </>
              )}
            </Grid>
          )}
        </CardContent>
      </Card>
    </Box>
  );
};

export default UserPreferences;
