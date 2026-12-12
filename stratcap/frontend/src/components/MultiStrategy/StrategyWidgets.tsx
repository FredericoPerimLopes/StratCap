import React from 'react';
import {
  Box,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  FormControl,
  InputLabel,
  ListSubheader,
  MenuItem,
  Select,
  Typography,
} from '@mui/material';
import {
  ASSET_CLASS_COLORS,
  assetClassLabel,
  fundAssetClass,
  liquidityLabel,
  taxStructureLabel,
} from '../../utils/strategy';

/** Asset class, liquidity and tax structure badges for one fund. */
export const StrategyChips: React.FC<{ fund: any; size?: 'small' | 'medium'; showTax?: boolean }> = ({
  fund,
  size = 'small',
  showTax = true,
}) => {
  const assetClass = fundAssetClass(fund);
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
      <Chip label={assetClassLabel(assetClass)} size={size} color={ASSET_CLASS_COLORS[assetClass]} />
      <Chip label={liquidityLabel(fund?.liquidityStructure)} size={size} variant="outlined" />
      {showTax && fund?.taxStructure && (
        <Chip label={taxStructureLabel(fund.taxStructure)} size={size} variant="outlined" color="default" />
      )}
    </Box>
  );
};

interface FundSelectorProps {
  funds: any[];
  value: number | null;
  onChange: (id: number) => void;
  /** Funds matching this test are listed first, under `preferredLabel`. */
  isPreferred: (fund: any) => boolean;
  preferredLabel: string;
  loading?: boolean;
}

/** Fund dropdown that lists the strategy's own funds first while still allowing any fund. */
export const FundSelector: React.FC<FundSelectorProps> = ({ funds, value, onChange, isPreferred, preferredLabel, loading }) => {
  const preferred = funds.filter(isPreferred);
  const others = funds.filter((f) => !isPreferred(f));
  const item = (f: any) => (
    <MenuItem key={f.id} value={f.id}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', width: '100%', gap: 2 }}>
        <span>
          {f.name}
          {f.code ? ` (${f.code})` : ''}
        </span>
        <Typography component="span" variant="caption" color="text.secondary">
          {assetClassLabel(f.assetClass)} · {liquidityLabel(f.liquidityStructure)}
        </Typography>
      </Box>
    </MenuItem>
  );

  return (
    <FormControl size="small" sx={{ minWidth: 340 }} disabled={loading || funds.length === 0}>
      <InputLabel id="strategy-fund-select-label">Fund</InputLabel>
      <Select
        labelId="strategy-fund-select-label"
        label="Fund"
        value={value ?? ''}
        onChange={(e) => onChange(Number(e.target.value))}
      >
        {preferred.length > 0 && <ListSubheader>{preferredLabel}</ListSubheader>}
        {preferred.map(item)}
        {others.length > 0 && <ListSubheader>Other funds</ListSubheader>}
        {others.map(item)}
      </Select>
    </FormControl>
  );
};

/** One headline metric. */
export const KpiCard: React.FC<{ label: string; value: React.ReactNode; hint?: string; loading?: boolean; tone?: string }> = ({
  label,
  value,
  hint,
  loading,
  tone,
}) => (
  <Card variant="outlined" sx={{ height: '100%' }}>
    <CardContent>
      <Typography variant="body2" color="text.secondary" gutterBottom>
        {label}
      </Typography>
      {loading ? (
        <CircularProgress size={20} />
      ) : (
        <Typography variant="h6" sx={{ fontWeight: 600, color: tone }}>
          {value}
        </Typography>
      )}
      {hint && (
        <Typography variant="caption" color="text.secondary">
          {hint}
        </Typography>
      )}
    </CardContent>
  </Card>
);

export const kpiGridSx = {
  display: 'grid',
  gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', md: 'repeat(3, 1fr)', lg: 'repeat(6, 1fr)' },
  gap: 2,
  mb: 3,
} as const;

/** Render an error-tolerant label for a covenant breach whatever shape the API sends. */
export const describeBreach = (breach: any): string => {
  if (typeof breach === 'string') return breach;
  if (!breach || typeof breach !== 'object') return String(breach);
  if (breach.message) return breach.propertyName ? `${breach.propertyName}: ${breach.message}` : breach.message;
  const parts = [
    breach.propertyName || breach.property?.name,
    breach.lender ? `lender ${breach.lender}` : null,
    breach.covenant || breach.type || breach.metric,
    breach.actual !== undefined ? `actual ${breach.actual}` : null,
    breach.limit !== undefined ? `limit ${breach.limit}` : breach.threshold !== undefined ? `limit ${breach.threshold}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : JSON.stringify(breach);
};

const humanizeKey = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

const RATIO_KEY = /(pct|percent|percentage|rate|irr|ltv|caprate|split|return|yield|occupancy|share$)/i;
const MULTIPLE_KEY = /(multiple|dscr|emhurdle|^em$)/i;
const MONEY_KEY = /(amount|total|proceeds|equity|profit|fee|value|balance|nav$|capital|price|basis|distribution|promote|cost)/i;

/** Format one scalar from a calculation result by what its key says it is. */
export const formatResultValue = (key: string, value: any, currency = 'USD'): string => {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') return JSON.stringify(value);
  const n = typeof value === 'number' ? value : Number(value);
  const isText = /date|name|type|label|tier$|code|status|description/i.test(key) && !MONEY_KEY.test(key);
  if (!Number.isFinite(n) || isText) {
    return String(value);
  }
  if (MULTIPLE_KEY.test(key)) return `${n.toFixed(2)}x`;
  if (RATIO_KEY.test(key) && Math.abs(n) <= 1.5) return `${(n * 100).toFixed(2)}%`;
  if (MONEY_KEY.test(key)) {
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 2 }).format(n);
    } catch {
      return n.toFixed(2);
    }
  }
  return String(value);
};

/** Key/value list for the scalar fields of a calculation result. */
export const ResultFields: React.FC<{ result: Record<string, any>; currency?: string; exclude?: string[] }> = ({
  result,
  currency,
  exclude = [],
}) => (
  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', md: 'repeat(3, 1fr)' }, gap: 1.5 }}>
    {Object.entries(result)
      .filter(([k, v]) => !exclude.includes(k) && (v === null || typeof v !== 'object'))
      .map(([k, v]) => (
        <Box key={k}>
          <Typography variant="caption" color="text.secondary">
            {humanizeKey(k)}
          </Typography>
          <Typography variant="body1" sx={{ fontWeight: 500 }}>
            {formatResultValue(k, v, currency)}
          </Typography>
        </Box>
      ))}
  </Box>
);

/** Table over an array of result rows, with a column for every scalar key the rows carry. */
export const ResultRowsTable: React.FC<{ rows: any[]; currency?: string; emptyText?: string }> = ({ rows, currency, emptyText }) => {
  const records = rows.filter((r) => r && typeof r === 'object');
  if (records.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary">
        {emptyText || 'No rows returned.'}
      </Typography>
    );
  }
  const columns: string[] = [];
  records.forEach((r) =>
    Object.entries(r).forEach(([k, v]) => {
      if ((v === null || typeof v !== 'object') && !columns.includes(k)) columns.push(k);
    })
  );
  return (
    <Box sx={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} style={{ textAlign: 'left', padding: '6px 10px', borderBottom: '1px solid #e0e0e0', whiteSpace: 'nowrap' }}>
                {humanizeKey(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {records.map((r, i) => (
            <tr key={r.id ?? i}>
              {columns.map((c) => (
                <td key={c} style={{ padding: '6px 10px', borderBottom: '1px solid #f0f0f0', whiteSpace: 'nowrap' }}>
                  {formatResultValue(c, r[c], currency)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Box>
  );
};
