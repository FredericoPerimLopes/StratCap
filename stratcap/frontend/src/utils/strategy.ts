/** Labels and helpers for the multi-strategy fund fields (asset class, liquidity, tax structure). */
import { toNumber } from './apiData';

export const ASSET_CLASSES = [
  'private_equity',
  'real_estate',
  'hedge_fund',
  'credit',
  'infrastructure',
  'multi_strategy',
] as const;
export type AssetClass = typeof ASSET_CLASSES[number];

export const LIQUIDITY_STRUCTURES = ['closed_end', 'open_end', 'evergreen', 'interval'] as const;
export type LiquidityStructure = typeof LIQUIDITY_STRUCTURES[number];

export const TAX_STRUCTURES = ['partnership', 'reit', 'corp', 'blocker', 'offshore', 'other'] as const;
export type TaxStructure = typeof TAX_STRUCTURES[number];

export const ASSET_CLASS_LABELS: Record<AssetClass, string> = {
  private_equity: 'Private Equity',
  real_estate: 'Real Estate',
  hedge_fund: 'Hedge Fund',
  credit: 'Credit',
  infrastructure: 'Infrastructure',
  multi_strategy: 'Multi-Strategy',
};

export const LIQUIDITY_LABELS: Record<LiquidityStructure, string> = {
  closed_end: 'Closed-End',
  open_end: 'Open-End',
  evergreen: 'Evergreen',
  interval: 'Interval',
};

export const TAX_STRUCTURE_LABELS: Record<TaxStructure, string> = {
  partnership: 'Partnership',
  reit: 'REIT',
  corp: 'Corporation',
  blocker: 'Blocker',
  offshore: 'Offshore',
  other: 'Other',
};

export const ASSET_CLASS_COLORS: Record<AssetClass, 'primary' | 'secondary' | 'success' | 'warning' | 'info' | 'error'> = {
  private_equity: 'primary',
  real_estate: 'success',
  hedge_fund: 'secondary',
  credit: 'warning',
  infrastructure: 'info',
  multi_strategy: 'error',
};

const humanize = (value: string) => value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** A fund saved before the multi-strategy columns existed has no asset class: the API default is private equity. */
export const fundAssetClass = (fund: any): AssetClass =>
  (ASSET_CLASSES as readonly string[]).includes(fund?.assetClass) ? fund.assetClass : 'private_equity';

export const fundLiquidity = (fund: any): LiquidityStructure =>
  (LIQUIDITY_STRUCTURES as readonly string[]).includes(fund?.liquidityStructure) ? fund.liquidityStructure : 'closed_end';

export const assetClassLabel = (value?: string | null) =>
  value ? ASSET_CLASS_LABELS[value as AssetClass] ?? humanize(value) : ASSET_CLASS_LABELS.private_equity;

export const liquidityLabel = (value?: string | null) =>
  value ? LIQUIDITY_LABELS[value as LiquidityStructure] ?? humanize(value) : LIQUIDITY_LABELS.closed_end;

export const taxStructureLabel = (value?: string | null) =>
  value ? TAX_STRUCTURE_LABELS[value as TaxStructure] ?? humanize(value) : '—';

/**
 * Order funds so the ones matching `preferred` come first, then pick the default selection:
 * the first preferred fund, else the first fund.
 */
export const prioritizeFunds = <T extends { id: number }>(funds: T[], preferred: (fund: T) => boolean) => {
  const sorted = [...funds.filter(preferred), ...funds.filter((f) => !preferred(f))];
  const defaultFund = sorted.find(preferred) ?? sorted[0];
  return { sorted, defaultId: defaultFund ? defaultFund.id : null };
};

/** First defined, non-empty value among the given keys of an API record. */
export const pick = (record: any, ...keys: string[]): any => {
  if (!record || typeof record !== 'object') return undefined;
  for (const key of keys) {
    const v = record[key];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
};

/** Format a stored decimal ratio (0.0625) as a percent; '—' when the API sent nothing. */
export const pct = (value: unknown, decimals = 2): string =>
  value === undefined || value === null || value === '' ? '—' : `${(toNumber(value) * 100).toFixed(decimals)}%`;

/** Format a multiple / coverage ratio (1.35) as "1.35x"; '—' when absent. */
export const multiple = (value: unknown, decimals = 2): string =>
  value === undefined || value === null || value === '' ? '—' : `${toNumber(value).toFixed(decimals)}x`;
