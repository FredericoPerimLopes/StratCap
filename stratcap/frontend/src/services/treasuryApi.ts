import api from './api';

export type MatchStatus = 'unmatched' | 'suggested' | 'matched' | 'ignored';
export type TargetType = 'capital_allocation' | 'payment_instruction';
export type AccountingTarget = 'quickbooks_online' | 'xero' | 'netsuite';

export interface CsvColumnMapping {
  delimiter?: string;
  hasHeader?: boolean;
  skipRows?: number;
  dateFormat?: string;
  decimalSeparator?: '.' | ',';
  amountSign?: 'credit_positive' | 'debit_positive';
  defaultCurrency?: string;
  columns: Partial<Record<
    'bookingDate' | 'valueDate' | 'amount' | 'debit' | 'credit' | 'creditDebitIndicator' | 'currency' |
    'reference' | 'description' | 'counterparty' | 'endToEndId' | 'bankReference',
    string | number
  >>;
}

export interface BankAccount {
  id: number;
  fundId: number;
  name: string;
  currency: string;
  bankName: string | null;
  accountLast4: string | null;
  csvMapping: CsvColumnMapping | null;
  isActive: boolean;
}

export interface MatchTarget {
  targetType: TargetType;
  targetId: number;
  amount: string;
  action?: 'settle' | 'return';
  label?: string;
}

export interface MatchSuggestion {
  targets: MatchTarget[];
  confidence: number;
  reasons: string[];
}

export interface StatementLine {
  id: number;
  statementId: number;
  bookingDate: string;
  valueDate: string | null;
  amount: string;
  direction: 'credit' | 'debit';
  currency: string;
  endToEndId: string | null;
  bankReference: string | null;
  reference: string | null;
  remittanceInfo: string | null;
  counterpartyName: string | null;
  matchStatus: MatchStatus;
  matchedTargetType: TargetType | null;
  matchedTargetId: number | null;
  matchedAmount: string;
  matchConfidence: number | null;
  matchReasons: string[] | null;
  suggestions: MatchSuggestion[] | null;
  ignoredReason: string | null;
}

export interface BankStatement {
  id: number;
  statementIdentifier: string;
  format: 'csv' | 'camt053';
  fileName: string;
  fromDate: string | null;
  toDate: string | null;
  openingBalance: string | null;
  closingBalance: string | null;
  computedClosingBalance: string | null;
  balanceStatus: 'ok' | 'break' | 'not_provided';
  balanceDifference: string | null;
  lineCount: number;
  duplicateLineCount: number;
  createdAt: string;
}

export interface ImportResult {
  duplicateFile: boolean;
  message?: string;
  statements: BankStatement[];
  linesCreated: number;
  linesSkippedAsDuplicate: number;
  matching: { autoMatched: number; suggested: number; unmatched: number } | null;
}

export interface AllocationCandidate {
  allocationId: number;
  eventNumber: string;
  investorName: string;
  currency: string;
  outstanding: string;
  dueDate: string | null;
}

export interface InstructionCandidate {
  instructionId: number;
  endToEndId: string;
  amount: string;
  currency: string;
  status: string;
  beneficiaryName: string | null;
}

export interface ReconSummary {
  period: { from: string; to: string };
  lines: Record<MatchStatus, { count: number; credits: string; debits: string }>;
  receivables: {
    asOf: string;
    totalOutstanding: string;
    buckets: Record<string, { count: number; amount: string }>;
    items: Array<{ allocationId: number; eventNumber: string; investorName: string | null; currency: string; outstanding: string; dueDate: string | null; daysPastDue: number; bucket: string }>;
  };
  unsettledPayments: { count: number; byCurrency: Record<string, { count: number; amount: string }> };
  statements: { count: number; notProvided: number; breaks: Array<{ id: number; statementIdentifier: string; balanceDifference: string }> };
}

export interface ExportTarget {
  target: AccountingTarget;
  label: string;
  columns: string[];
  defaultDateFormat: string;
  currencyMode: 'native' | 'functional';
  requiredMappingFields: string[];
  notes: string[];
}

export interface GlAccountRef {
  id: number;
  accountNumber: string;
  accountName: string;
  accountType: string;
}

export interface ExternalMapping {
  id: number;
  target: AccountingTarget;
  glAccountId: number;
  externalAccountCode: string | null;
  externalAccountName: string | null;
  taxCode: string | null;
}

export interface UnmappedAccount {
  glAccountId: number;
  accountNumber: string;
  accountName: string;
  problem: string;
}

export interface ExportRun {
  id: number;
  target: AccountingTarget;
  periodStart: string;
  periodEnd: string;
  entryCount: number;
  lineCount: number;
  totalDebit: string;
  totalCredit: string;
  fileName: string;
  isReexport: boolean;
  reexportReason: string | null;
  warnings: string[] | null;
  createdAt: string;
}

const absolute = (url: string): string => {
  if (/^https?:\/\//i.test(url)) return url;
  const base = String(api.defaults.baseURL || window.location.origin);
  return new URL(url, /^https?:\/\//i.test(base) ? base : window.location.origin).toString();
};

export const reconciliationAPI = {
  bankAccounts: async (fundId: number): Promise<BankAccount[]> =>
    (await api.get('/reconciliation/bank-accounts', { params: { fundId } })).data.data,
  createBankAccount: async (body: { fundId: number; name: string; currency: string; bankName?: string; accountNumber?: string; csvMapping?: CsvColumnMapping | null }): Promise<BankAccount> =>
    (await api.post('/reconciliation/bank-accounts', body)).data.data,
  updateBankAccount: async (id: number, body: Partial<{ name: string; bankName: string; accountNumber: string; csvMapping: CsvColumnMapping | null; isActive: boolean }>): Promise<BankAccount> =>
    (await api.put(`/reconciliation/bank-accounts/${id}`, body)).data.data,
  importStatement: async (bankAccountId: number, file: File, format: 'csv' | 'camt053', extra: { openingBalance?: string; closingBalance?: string } = {}): Promise<ImportResult> => {
    const form = new FormData();
    form.append('file', file);
    form.append('format', format);
    if (extra.openingBalance) form.append('openingBalance', extra.openingBalance);
    if (extra.closingBalance) form.append('closingBalance', extra.closingBalance);
    const { data } = await api.post(`/reconciliation/bank-accounts/${bankAccountId}/statements`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 120000,
    });
    return data.data;
  },
  statements: async (fundId: number): Promise<BankStatement[]> =>
    (await api.get('/reconciliation/statements', { params: { fundId } })).data.data,
  lines: async (params: { fundId: number; status?: MatchStatus; statementId?: number; page?: number; limit?: number }): Promise<{ data: StatementLine[]; total: number }> => {
    const { data } = await api.get('/reconciliation/lines', { params });
    return { data: data.data, total: data.pagination?.total ?? data.data.length };
  },
  candidates: async (lineId: number): Promise<{ allocations: AllocationCandidate[]; instructions: InstructionCandidate[] }> =>
    (await api.get(`/reconciliation/lines/${lineId}/candidates`)).data.data,
  confirm: async (lineId: number, suggestionIndex: number) =>
    (await api.post(`/reconciliation/lines/${lineId}/confirm`, { suggestionIndex })).data.data,
  match: async (lineId: number, targets: MatchTarget[]) =>
    (await api.post(`/reconciliation/lines/${lineId}/match`, { targets: targets.map(({ label: _label, ...t }) => t) })).data.data,
  unmatch: async (lineId: number, reason: string) => (await api.post(`/reconciliation/lines/${lineId}/unmatch`, { reason })).data.data,
  ignore: async (lineId: number, reason: string) => (await api.post(`/reconciliation/lines/${lineId}/ignore`, { reason })).data.data,
  rematch: async (fundId: number) => (await api.post('/reconciliation/lines/rematch', { fundId })).data.data,
  summary: async (fundId: number, from: string, to: string): Promise<ReconSummary> =>
    (await api.get('/reconciliation/summary', { params: { fundId, from, to } })).data.data,
};

export const accountingExportAPI = {
  targets: async (): Promise<ExportTarget[]> => (await api.get('/accounting-export/targets')).data.data,
  mappings: async (fundId: number, target: AccountingTarget): Promise<{ mappings: ExternalMapping[]; accounts: GlAccountRef[] }> =>
    (await api.get('/accounting-export/mappings', { params: { fundId, target } })).data.data,
  saveMappings: async (fundId: number, target: AccountingTarget, mappings: Array<Pick<ExternalMapping, 'glAccountId' | 'externalAccountCode' | 'externalAccountName' | 'taxCode'>>) =>
    (await api.put('/accounting-export/mappings', { fundId, target, mappings })).data.data,
  preview: async (fundId: number, target: AccountingTarget, periodStart: string, periodEnd: string): Promise<{ entriesInPeriod: number; alreadyExported: number; toExport: number; unmappedAccounts: UnmappedAccount[] }> =>
    (await api.get('/accounting-export/preview', { params: { fundId, target, periodStart, periodEnd } })).data.data,
  run: async (body: { fundId: number; target: AccountingTarget; periodStart: string; periodEnd: string; reexport?: boolean; reason?: string; options?: Record<string, string> }): Promise<{ run: ExportRun | null; entryCount: number; message?: string; warnings?: string[] }> =>
    (await api.post('/accounting-export/runs', body, { timeout: 120000 })).data.data,
  runs: async (fundId: number): Promise<ExportRun[]> => (await api.get('/accounting-export/runs', { params: { fundId } })).data.data,
  downloadUrl: async (runId: number): Promise<string> => absolute((await api.get(`/accounting-export/runs/${runId}/download`)).data.data.url),
};

/** Server error text, including the unmapped-account list an export refusal carries. */
export const errorText = (e: unknown): string => {
  const data = (e as { response?: { data?: { error?: string; details?: unknown } } })?.response?.data;
  if (data?.error) return data.error;
  return e instanceof Error ? e.message : 'Request failed';
};
