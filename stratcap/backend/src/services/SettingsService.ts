// System settings an administrator can change, and each user's own preferences.
// Only settings the application acts on are listed; a value never stored reads as its default.
import { SystemConfiguration, User } from '../models';
import { UserPreference } from '../models/UserPreference';
import { AppError } from '../middleware/errorHandler';

type Value = boolean | number | string;

interface Definition {
  key: string;
  label: string;
  description: string;
  type: 'boolean' | 'number' | 'string';
  defaultValue: Value;
  options?: Array<{ value: Value; label: string }>;
}

export const SECOND_APPROVER = 'approvals.requireSecondApprover';

export const SYSTEM_SETTINGS: Definition[] = [
  {
    key: SECOND_APPROVER,
    label: 'Require a second approver',
    description:
      'The person who created a capital call, distribution, waterfall calculation or journal entry cannot approve or post it; ' +
      'another manager or administrator must. Administrators are held to this too. Leave off while one person runs the system.',
    type: 'boolean',
    defaultValue: false,
  },
];

export const USER_PREFERENCES: Definition[] = [
  {
    key: 'dateFormat',
    label: 'Date format',
    description: 'How dates are written in the audit log, record history and user list.',
    type: 'string',
    defaultValue: 'medium',
    options: [
      { value: 'medium', label: 'Dec 9, 2026' },
      { value: 'us', label: '12/09/2026' },
      { value: 'eu', label: '09/12/2026' },
      { value: 'iso', label: '2026-12-09' },
    ],
  },
  {
    key: 'rowsPerPage',
    label: 'Rows per page',
    description: 'How many rows the audit log shows on a page.',
    type: 'number',
    defaultValue: 25,
    options: [10, 25, 50, 100].map((value) => ({ value, label: String(value) })),
  },
];

const find = (definitions: Definition[], key: string, kind: string): Definition => {
  const definition = definitions.find((item) => item.key === key);
  if (!definition) {
    throw new AppError(`Unknown ${kind}: ${key}`, 404);
  }
  return definition;
};

const check = (definition: Definition, value: unknown): Value => {
  const allowed = definition.options?.map((option) => option.value);
  if (typeof value !== definition.type || (allowed && !allowed.includes(value as Value))) {
    const wanted = allowed ? `one of ${allowed.join(', ')}` : `a ${definition.type}`;
    throw new AppError(`${definition.label} must be ${wanted}`, 400);
  }
  return value as Value;
};

export class SettingsService {
  async systemSettings() {
    const rows = await SystemConfiguration.findAll({
      where: { key: SYSTEM_SETTINGS.map((item) => item.key), environment: 'all' },
      include: [{ model: User, as: 'modifier', attributes: ['id', 'email', 'firstName', 'lastName'] }],
    });
    return SYSTEM_SETTINGS.map((definition) => {
      const row: any = rows.find((item) => item.key === definition.key);
      return {
        ...definition,
        value: row ? (row.value as Value) : definition.defaultValue,
        updatedAt: row?.updatedAt ?? null,
        updatedBy: row?.modifier ?? null,
      };
    });
  }

  async systemSetting(key: string): Promise<Value> {
    const definition = find(SYSTEM_SETTINGS, key, 'setting');
    const row = await SystemConfiguration.findOne({ where: { key, environment: 'all' } });
    return row ? (row.value as Value) : definition.defaultValue;
  }

  async setSystemSetting(key: string, raw: unknown, userId: number) {
    const definition = find(SYSTEM_SETTINGS, key, 'setting');
    const value = check(definition, raw);
    const row = await SystemConfiguration.findOne({ where: { key, environment: 'all' } });
    if (row) {
      // The model's beforeUpdate hook raises the version.
      await row.update({ value, lastModifiedBy: userId });
    } else {
      await SystemConfiguration.create({
        category: 'compliance', key, value, dataType: definition.type, description: definition.label,
        environment: 'all', lastModifiedBy: userId, defaultValue: definition.defaultValue,
      });
    }
    return (await this.systemSettings()).find((item) => item.key === key);
  }

  secondApproverRequired = async (): Promise<boolean> => (await this.systemSetting(SECOND_APPROVER)) === true;

  async preferences(userId: number) {
    const rows = await UserPreference.findAll({ where: { userId } });
    const values = Object.fromEntries(USER_PREFERENCES.map((definition) => {
      const row = rows.find((item) => item.preferenceKey === definition.key);
      return [definition.key, row ? row.getParsedValue() : definition.defaultValue];
    }));
    return { definitions: USER_PREFERENCES, values };
  }

  async setPreferences(userId: number, changes: Record<string, unknown>) {
    const checked = Object.entries(changes).map(([key, value]) => {
      const definition = find(USER_PREFERENCES, key, 'preference');
      return { definition, value: check(definition, value) };
    });
    for (const { definition, value } of checked) {
      const [row] = await UserPreference.findOrCreate({
        where: { userId, preferenceKey: definition.key },
        defaults: {
          userId, preferenceKey: definition.key, category: 'general', dataType: definition.type,
          preferenceValue: String(value), isPublic: false,
        },
      });
      await row.update({ preferenceValue: String(value), dataType: definition.type });
    }
    return this.preferences(userId);
  }
}

export default new SettingsService();
