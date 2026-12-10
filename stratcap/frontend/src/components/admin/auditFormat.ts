// How the audit screens word a row, and the signed-in user's display preferences.
import { useEffect, useState } from 'react';
import { AuditRow, Preferences, settingsAPI } from '../../services/accessApi';

const pad = (value: number) => String(value).padStart(2, '0');

/** A date and time in the user's chosen date format (see User Preferences). */
export const formatWhen = (value: string | null | undefined, dateFormat: unknown = 'medium'): string => {
  if (!value) return 'Never';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const [y, m, d] = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())];
  const day = {
    us: `${m}/${d}/${y}`,
    eu: `${d}/${m}/${y}`,
    iso: `${y}-${m}-${d}`,
  }[String(dateFormat)] ?? date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

export const words = (value: string): string => value.replace(/_/g, ' ');

export const who = (row: AuditRow): string =>
  row.user ? `${row.user.firstName} ${row.user.lastName}`.trim() || row.user.email : 'Not signed in';

export const recordName = (row: AuditRow): string =>
  row.entityId ? `${words(row.entityType)} #${row.entityId}` : words(row.entityType);

/** The fields sent with the request, shortened for a table cell. */
export const sentFields = (row: AuditRow, limit = 160): string => {
  const entries = Object.entries(row.newValues ?? {});
  if (entries.length === 0) return '';
  const text = entries
    .map(([key, value]) => `${key}: ${typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)}`)
    .join(', ');
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
};

const DEFAULTS: Preferences['values'] = { dateFormat: 'medium', rowsPerPage: 25 };

/** The user's saved preferences; the defaults until they load or if they cannot be read. */
export const usePreferences = (): Preferences['values'] => {
  const [values, setValues] = useState(DEFAULTS);
  useEffect(() => {
    let current = true;
    settingsAPI.preferences().then((loaded) => current && setValues({ ...DEFAULTS, ...loaded.values })).catch(() => undefined);
    return () => { current = false; };
  }, []);
  return values;
};
