import api from './api';

export interface WaterfallHurdle {
  rate: string;
  carry: string;
  catchUp: string;
}

export interface FundWaterfallTerms {
  style: 'european' | 'american';
  compounding: 'simple' | 'compound';
  hurdles: WaterfallHurdle[];
}

export interface InvestorClassItem {
  id: number;
  fundId: number;
  name: string;
  code: string;
  description?: string | null;
  managementFeeRate: string;
  carriedInterestRate: string;
  preferredReturnRate: string;
  catchUpRate?: string | null;
  minCommitment?: string | null;
  maxCommitment?: string | null;
  isDefault: boolean;
  priority: number;
  commitmentCount?: number;
}

export interface InvestorClassPayload {
  name: string;
  code: string;
  description?: string | null;
  managementFeeRate: string;
  carriedInterestRate: string;
  preferredReturnRate: string;
  catchUpRate?: string | null;
  minCommitment?: string | null;
  maxCommitment?: string | null;
  isDefault?: boolean;
  priority?: number;
}

export interface CommitmentFeeOverrides {
  managementFeeRate?: string | null;
  postPeriodFeeRate?: string | null;
  feeDiscount?: string | null;
  feeWaived?: boolean;
}

export interface CommitmentSideLetterTerms {
  carriedInterestRate?: string | null;
  preferredReturnRate?: string | null;
  catchUpRate?: string | null;
  notes?: string | null;
}

export const termsApi = {
  listInvestorClasses: (fundId: number) =>
    api.get<{ success: boolean; data: InvestorClassItem[] }>(`/funds/${fundId}/investor-classes`),

  createInvestorClass: (fundId: number, data: InvestorClassPayload) =>
    api.post<{ success: boolean; data: InvestorClassItem }>(`/funds/${fundId}/investor-classes`, data),

  updateInvestorClass: (id: number, data: Partial<InvestorClassPayload>) =>
    api.patch<{ success: boolean; data: InvestorClassItem }>(`/investor-classes/${id}`, data),

  deleteInvestorClass: (id: number) =>
    api.delete<{ success: boolean; data: { id: number } }>(`/investor-classes/${id}`),

  adoptScenario: (scenarioId: number) =>
    api.post<{ success: boolean; data: any }>(`/scenarios/${scenarioId}/adopt`),

  updateFundWaterfallTerms: (fundId: number, waterfallTerms: FundWaterfallTerms | null) =>
    api.put<{ success: boolean; data: any }>(`/funds/${fundId}/waterfall-terms`, { waterfallTerms }),

  recalculateCommitment: (commitmentId: number, reason?: string) =>
    api.post<{ success: boolean; data: any }>(`/commitments/${commitmentId}/recalculate`, reason ? { reason } : {}),
};

/** Returns a fund's active waterfall structure (adopted terms or standard fallback). */
export function resolveFundWaterfallTerms(fund: {
  preferredReturnRate?: string | number;
  carriedInterestRate?: string | number;
  waterfallTerms?: FundWaterfallTerms | null;
}): { terms: FundWaterfallTerms; isAdopted: boolean } {
  const wt = fund.waterfallTerms;
  if (wt && (wt.style === 'european' || wt.style === 'american') && Array.isArray(wt.hurdles) && wt.hurdles.length > 0) {
    return { terms: wt, isAdopted: true };
  }
  return {
    terms: {
      style: 'european',
      compounding: 'simple',
      hurdles: [
        {
          rate: String(fund.preferredReturnRate ?? '0.08'),
          carry: String(fund.carriedInterestRate ?? '0.20'),
          catchUp: '1',
        },
      ],
    },
    isAdopted: false,
  };
}

export default termsApi;
