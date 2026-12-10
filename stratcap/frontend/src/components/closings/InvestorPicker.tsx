// Picks an investor on file. The list is searched on the server, so a long one is never loaded whole.
import React, { useEffect, useState } from 'react';
import { Autocomplete, TextField } from '@mui/material';
import api from '../../services/api';

export interface InvestorOption {
  id: number;
  name: string;
  legalName?: string;
}

interface Props {
  id: string;
  label: string;
  value: InvestorOption | null;
  onChange: (investor: InvestorOption | null) => void;
  /** An investor who cannot be chosen, such as the other party. */
  excludeId?: number;
  helperText?: string;
  onError?: (message: string) => void;
}

const InvestorPicker: React.FC<Props> = ({ id, label, value, onChange, excludeId, helperText, onError }) => {
  const [search, setSearch] = useState('');
  const [options, setOptions] = useState<InvestorOption[]>([]);

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const response = await api.get('/investors', { params: { search, limit: 50, sort: 'name', order: 'asc' } });
        if (!stale) {
          setOptions(response.data.data.investors);
        }
      } catch (e) {
        if (!stale) {
          onError?.(e instanceof Error ? e.message : 'The investors could not be loaded');
        }
      }
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [search, onError]);

  return (
    <Autocomplete
      id={id}
      options={options.filter((option) => option.id !== excludeId)}
      value={value}
      onChange={(_, chosen) => onChange(chosen)}
      onInputChange={(_, text, cause) => cause === 'input' && setSearch(text)}
      getOptionLabel={(option) => option.name}
      isOptionEqualToValue={(option, chosen) => option.id === chosen.id}
      filterOptions={(all) => all}
      noOptionsText="No investor matches"
      renderOption={(props, option) => (
        <li {...props} key={option.id}>
          {option.name}
          {option.legalName && option.legalName !== option.name ? ` (${option.legalName})` : ''}
        </li>
      )}
      renderInput={(params) => (
        <TextField {...params} label={label} required margin="dense" placeholder="Type to search" helperText={helperText} />
      )}
    />
  );
};

export default InvestorPicker;
