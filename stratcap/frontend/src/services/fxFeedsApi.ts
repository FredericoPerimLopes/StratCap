import api from './api';
import type { ApiFailure, ApiSuccess } from '../types/api';

export type FeedRunStatus = 'running' | 'success' | 'failed';

export interface FxFeedRun {
  id: number;
  provider: string;
  trigger: 'manual' | 'scheduler';
  status: FeedRunStatus;
  rateDate: string | null;
  fetchedCount: number;
  derivedCount: number;
  insertedCount: number;
  updatedCount: number;
  unchangedCount: number;
  protectedCount: number;
  error: string | null;
  details?: { protectedPairs?: string[]; anchorCurrency?: string } | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface FxFeedStatus {
  enabled: boolean;
  provider: string;
  providerConfigured: boolean;
  availableProviders: { id: string; label: string; anchorCurrency: string; configured: boolean }[];
  intervalMinutes: number;
  currencies: string[];
  baseCurrencies: string[];
  rateType: string;
  maxRateAgeDays: number;
  lastRun: FxFeedRun | null;
  lastSuccessfulRun: FxFeedRun | null;
  lastRateDate: string | null;
  scheduler: {
    enabled: boolean;
    running: boolean;
    tickInProgress: boolean;
    lastTickAt: string | null;
    lastTickStatus: string | null;
    nextRunAt: string | null;
  };
}

export interface FxSyncResult {
  status: 'success' | 'failed' | 'skipped';
  reason?: string;
  run?: FxFeedRun;
}

export interface RevaluationLine {
  accountId: number;
  accountNumber: string;
  accountName: string;
  accountType: string;
  currency: string;
  pair: string;
  foreignBalance: string;
  carryingAmount: string;
  closingRate: string | null;
  rateDate: string | null;
  rateSource: string | null;
  rateType: string | null;
  rateAgeDays: number | null;
  remeasuredAmount: string | null;
  gainLoss: string | null;
  status: 'ok' | 'missing_rate' | 'stale_rate';
}

export interface RevaluationPreview {
  fundId: number;
  fundName: string;
  functionalCurrency: string;
  periodEndDate: string;
  maxRateAgeDays: number;
  roundingRule: string;
  lines: RevaluationLine[];
  totalGain: string;
  totalLoss: string;
  netGainLoss: string;
  missingPairs: string[];
  stalePairs: string[];
  canPost: boolean;
  existingRunId: number | null;
  warnings: string[];
}

interface JournalRef {
  id: number;
  entryNumber: string;
  entryDate: string;
  status: string;
}

export interface RevaluationRun {
  id: number;
  fundId: number;
  periodEndDate: string;
  functionalCurrency: string;
  status: 'posted' | 'reversed';
  autoReverse: boolean;
  reversalDate: string | null;
  totalGain: string;
  totalLoss: string;
  netGainLoss: string;
  postedAt: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  fund?: { id: number; name: string; code: string; currency: string };
  journalEntry?: JournalRef | null;
  reversalJournalEntry?: JournalRef | null;
}

export const fxFeedsAPI = {
  getStatus: () => api.get<ApiSuccess<FxFeedStatus>>('/fx/feeds/status'),
  listRuns: (params?: { provider?: string; status?: FeedRunStatus; limit?: number; offset?: number }) =>
    api.get<ApiSuccess<{ runs: FxFeedRun[]; total: number }>>('/fx/feeds/runs', { params }),
  // 409 (another sync running) and 502 (feed failed) still carry a run payload: let callers read it.
  syncNow: (provider?: string) =>
    api.post<ApiSuccess<FxSyncResult> | (ApiFailure & { details: FxSyncResult })>('/fx/feeds/sync', provider ? { provider } : {}, {
      timeout: 30000,
      validateStatus: (s) => s === 200 || s === 409 || s === 502,
    }),
};

export const fxRevaluationAPI = {
  preview: (payload: { fundId: number; periodEndDate: string; maxRateAgeDays?: number }) =>
    api.post<ApiSuccess<RevaluationPreview>>('/fx/revaluations/preview', payload),
  post: (payload: { fundId: number; periodEndDate: string; autoReverse?: boolean; maxRateAgeDays?: number }) =>
    api.post<ApiSuccess<RevaluationRun>>('/fx/revaluations', payload),
  reverse: (runId: number, payload: { reversalDate?: string; reason?: string } = {}) =>
    api.post<ApiSuccess<RevaluationRun>>(`/fx/revaluations/${runId}/reverse`, payload),
  listRuns: (params?: { fundId?: number; limit?: number }) =>
    api.get<ApiSuccess<RevaluationRun[]>>('/fx/revaluations', { params }),
};
