import api from './api';

export type PaymentRail = 'ach' | 'wire' | 'sepa' | 'swift';
export type BankAccountStatus = 'pending_verification' | 'active' | 'superseded' | 'rejected';
export type WireChangeStatus = 'pending_callback' | 'pending_approval' | 'approval_failed' | 'activated' | 'rejected' | 'cancelled';
export type PaymentBatchStatus = 'draft' | 'pending_approval' | 'released' | 'sent' | 'partially_settled' | 'settled' | 'closed_with_returns' | 'cancelled';
export type PaymentFileFormat = 'nacha' | 'pain001';
export type PaymentSourceType = 'capital_activity' | 'waterfall_calculation' | 'ad_hoc';

/** Bank accounts only ever arrive masked (last 4). */
export interface MaskedBankAccount {
  id: number;
  investorEntityId: number;
  currency: string;
  accountHolderName: string;
  bankName: string;
  bankCountry: string;
  paymentRail: PaymentRail;
  accountType: 'checking' | 'savings' | null;
  accountNumberMasked: string | null;
  routingNumberMasked: string | null;
  ibanMasked: string | null;
  swiftBic: string | null;
  intermediaryBankName: string | null;
  intermediaryBic: string | null;
  status: BankAccountStatus;
  effectiveFrom: string | null;
  activatedAt: string | null;
  supersededAt: string | null;
  coolingOffUntil: string | null;
  inCoolingOff: boolean;
  createdAt: string;
}

export interface ContactOnFile {
  id: string;
  kind: 'email' | 'phone';
  label: string;
  value: string;
  source: string;
}

export interface CallbackAttempt {
  recordedBy: number;
  recordedAt: string;
  calledAt: string;
  contactId: string;
  contactName: string;
  phoneMasked: string;
  outcome: 'confirmed' | 'denied' | 'no_answer';
  notes?: string | null;
}

export interface WireChangeView {
  id: number;
  investorEntityId: number;
  currency: string;
  status: WireChangeStatus;
  reason: string;
  requestSource: 'lp' | 'gp';
  newAccount: MaskedBankAccount | null;
  previousAccount: MaskedBankAccount | null;
  callbackVerified: boolean;
  rejectionReason: string | null;
  activatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  // GP-only fields
  requestedBy?: number;
  contactsOnFile?: ContactOnFile[];
  callbackAttempts?: CallbackAttempt[];
  callbackVerifiedBy?: number | null;
  approvalRequestId?: number | null;
  approvalError?: string | null;
}

/** Wire instructions as typed in a form; sent once over TLS and never read back unmasked. */
export interface BankDetailsInput {
  currency: string;
  paymentRail: PaymentRail;
  accountHolderName: string;
  bankName: string;
  bankCountry: string;
  accountNumber?: string;
  routingNumber?: string;
  iban?: string;
  swiftBic?: string;
  accountType?: 'checking' | 'savings' | '';
  intermediaryBankName?: string;
  intermediaryBic?: string;
}

export interface PaymentException {
  investorEntityId: number;
  investorName?: string | null;
  amount: string;
  currency: string;
  reason: string;
  detail: string;
  coolingOffUntil?: string | null;
  existingBatchId?: number | null;
}

export interface PaymentInstructionView {
  id: number;
  investorEntityId: number;
  amount: string;
  currency: string;
  endToEndId: string;
  status: string;
  creditorName: string;
  paymentRail: string;
  accountMasked: string | null;
  traceNumber: string | null;
  settledAt: string | null;
  bankReference: string | null;
  metadata?: { investorName?: string };
}

export interface PaymentBatchView {
  id: number;
  fundId: number;
  reference: string;
  sourceType: PaymentSourceType;
  sourceId: number | null;
  format: PaymentFileFormat;
  currency: string;
  status: PaymentBatchStatus;
  totalAmount: string;
  instructionCount: number;
  exceptions: PaymentException[];
  requestedExecutionDate: string;
  description: string | null;
  approvalRequestId: number | null;
  lastApprovalError: string | null;
  fileName: string | null;
  fileSha256: string | null;
  hasFile: boolean;
  releasedAt: string | null;
  sentAt: string | null;
  createdAt: string;
  instructions?: PaymentInstructionView[];
}

export interface BatchRequest {
  sourceType: PaymentSourceType;
  sourceId?: number;
  fundId?: number;
  currency?: string;
  format: PaymentFileFormat;
  requestedExecutionDate?: string;
  description?: string;
  items?: Array<{ investorEntityId: number; amount: string; reference: string; remittanceInfo?: string }>;
  /** Pay accounts whose previous payment was returned anyway (recorded on the batch with the reason). */
  includePreviouslyReturned?: boolean;
  overrideReason?: string;
}

export interface BatchPreview {
  fundId: number;
  currency: string;
  label: string;
  format: PaymentFileFormat;
  totalAmount: string;
  included: Array<{ investorEntityId: number; investorName: string; amount: string; bankAccountId: number; paymentRail: string }>;
  exceptions: PaymentException[];
}

export interface FundBankProfileView {
  id: number;
  fundId: number;
  companyName: string;
  originatorName: string;
  odfiBankName: string | null;
  companyEntryDescription: string;
  nachaOffsetEntry: boolean;
  debtorName: string | null;
  debtorBic: string | null;
  debtorCountry: string | null;
  masked: Record<string, string | null>;
  updatedAt: string;
}

const data = <T>(p: Promise<{ data: { data: T } }>): Promise<T> => p.then((r) => r.data.data);

export const bankingAPI = {
  // GP
  listAccounts: (params?: { investorEntityId?: number; status?: BankAccountStatus }) =>
    data<MaskedBankAccount[]>(api.get('/banking/accounts', { params })),
  listWireChanges: (params?: { investorEntityId?: number; status?: WireChangeStatus }) =>
    data<WireChangeView[]>(api.get('/banking/wire-changes', { params })),
  getWireChange: (id: number) => data<WireChangeView>(api.get(`/banking/wire-changes/${id}`)),
  requestWireChange: (body: BankDetailsInput & { investorEntityId: number; reason: string }) =>
    data<WireChangeView>(api.post('/banking/wire-changes', body)),
  recordCallback: (id: number, body: { contactId: string; contactName: string; calledAt?: string; outcome: CallbackAttempt['outcome']; notes?: string }) =>
    data<WireChangeView>(api.post(`/banking/wire-changes/${id}/callback`, body)),
  resubmitWireChange: (id: number) => data<WireChangeView>(api.post(`/banking/wire-changes/${id}/resubmit`)),
  rejectWireChange: (id: number, reason: string) => data<WireChangeView>(api.post(`/banking/wire-changes/${id}/reject`, { reason })),

  // Fund bank profiles
  listProfiles: () => data<FundBankProfileView[]>(api.get('/banking/fund-profiles')),
  saveProfile: (fundId: number, body: Record<string, unknown>) => data<FundBankProfileView>(api.put(`/banking/fund-profiles/${fundId}`, body)),

  // Payment batches
  listBatches: (params?: { fundId?: number; status?: PaymentBatchStatus }) =>
    data<PaymentBatchView[]>(api.get('/banking/payment-batches', { params })),
  getBatch: (id: number) => data<PaymentBatchView>(api.get(`/banking/payment-batches/${id}`)),
  previewBatch: (body: BatchRequest) => data<BatchPreview>(api.post('/banking/payment-batches/preview', body)),
  createBatch: (body: BatchRequest) => data<PaymentBatchView>(api.post('/banking/payment-batches', body)),
  submitBatch: (id: number) =>
    api.post<{ approvalRequired?: boolean; approvalRequestId?: number; data: PaymentBatchView }>(`/banking/payment-batches/${id}/submit`).then((r) => r.data),
  markSent: (id: number) => data<PaymentBatchView>(api.post(`/banking/payment-batches/${id}/mark-sent`)),
  cancelBatch: (id: number, reason: string) => data<PaymentBatchView>(api.post(`/banking/payment-batches/${id}/cancel`, { reason })),
  fileUrl: (id: number) =>
    data<{ url: string; expiresAt: string; fileName: string; fileSha256: string }>(api.get(`/banking/payment-batches/${id}/file-url`)),

  // LP self-service
  lpAccounts: () => data<MaskedBankAccount[]>(api.get('/banking/lp/accounts')),
  lpWireChanges: () => data<WireChangeView[]>(api.get('/banking/lp/wire-changes')),
  lpRequestWireChange: (body: BankDetailsInput & { reason: string }) =>
    api.post<{ data: WireChangeView; message?: string }>('/banking/lp/wire-changes', body).then((r) => r.data),
};

export default bankingAPI;
