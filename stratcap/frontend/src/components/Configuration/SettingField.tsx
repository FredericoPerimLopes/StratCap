import React from 'react';
import { Box, FormControlLabel, MenuItem, Switch, TextField, Typography } from '@mui/material';
import { Setting } from '../../services/accessApi';

type Value = Setting['value'];

interface SettingFieldProps {
  definition: Pick<Setting, 'key' | 'label' | 'description' | 'type' | 'options'>;
  value: Value;
  disabled?: boolean;
  onChange: (value: Value) => void;
}

/** One setting or preference, drawn from its definition: a switch, a list of choices, or a box to type in. */
const SettingField: React.FC<SettingFieldProps> = ({ definition, value, disabled, onChange }) => {
  if (definition.type === 'boolean') {
    return (
      <Box>
        <FormControlLabel
          label={definition.label}
          control={(
            <Switch
              checked={value === true} disabled={disabled} onChange={(event) => onChange(event.target.checked)}
              slotProps={{ input: { 'aria-label': definition.label, 'data-testid': `setting-${definition.key}` } as any }}
            />
          )}
        />
        <Typography variant="body2" color="text.secondary">{definition.description}</Typography>
      </Box>
    );
  }
  const typed = (raw: string): Value => (definition.type === 'number' ? Number(raw) : raw);
  return (
    <TextField
      fullWidth select={Boolean(definition.options)} type={definition.options ? undefined : definition.type === 'number' ? 'number' : 'text'}
      label={definition.label} helperText={definition.description} value={String(value)} disabled={disabled}
      onChange={(event) => onChange(typed(event.target.value))}
      slotProps={{ htmlInput: { 'data-testid': `setting-${definition.key}` } }}
    >
      {definition.options?.map((option) => (
        <MenuItem key={String(option.value)} value={String(option.value)}>{option.label}</MenuItem>
      ))}
    </TextField>
  );
};

export default SettingField;
