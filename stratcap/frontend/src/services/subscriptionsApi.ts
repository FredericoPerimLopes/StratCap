import api from './api';

export type SubscriptionStatus =
  | 'invited' | 'draft' | 'submitted' | 'under_review' | 'changes_requested'
  | 'approved' | 'countersigned' | 'rejected' | 'withdrawn' | 'expired';

export type SubscriptionSection =
  | 'profile' | 'investment' | 'eligibility' | 'tax' | 'beneficial_owners' | 'source_of_funds' | 'representations';

export type SubscriptionAction =
  | 'edit' | 'upload' | 'submit' | 'withdraw' | 'sign' | 'start_review' | 'comment' | 'kyc' | 'allocate'
  | 'request_changes' | 'approve' | 'reject' | 'countersign';

export interface SubscriptionSignature {
  id: number;
  role: 'lp' | 'gp';
  provider: string;
  signerUserId: number;
  signerName: string;
  signerTitle?: string | null;
  signedAt: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  documentSha256: string;
  consentVersion: string;
  status: 'valid' | 'invalidated';
  invalidatedAt?: string | null;
  invalidatedReason?: string | null;
}

export interface SectionComment {
  id: string;
  section: string;
  comment: string;
  authorId: number;
  authorRole: string;
  at: string;
  resolved: boolean;
}

export interface StatusHistoryEntry {
  from: SubscriptionStatus | null;
  to: SubscriptionStatus;
  by: number | null;
  at: string;
  comment: string | null;
}

export interface ApplicationDocument {
  documentId: string;
  docType: string;
  filename: string;
  size: number;
  checksum: string;
  uploadedAt: string;
  uploadedBy: number;
}

export interface KycEntry {
  done: boolean;
  by?: number;
  byName?: string;
  at?: string;
  result?: string | null;
  reference?: string | null;
  note?: string | null;
}

export interface ShareClassOption {
  id: number;
  name: string;
  code?: string | null;
  minCommitment: string | null;
  maxCommitment: string | null;
  isDefault: boolean;
}

export interface Offering {
  fundId: number;
  fundName: string;
  fundCode: string;
  currency: string;
  investorRequirement: string;
  investorRequirementLabel: string;
  minimumCommitment: string | null;
  hardCap: string | null;
  committed: string | null;
  shareClasses: ShareClassOption[];
}

export interface SubscriptionSummary {
  id: number;
  status: SubscriptionStatus;
  fundId: number;
  fund: { id: number; name: string; code: string; currency: string } | null;
  investorEntityId: number;
  investor: { id: number; name: string; legalName?: string; kycStatus?: string; amlStatus?: string } | null;
  investorType: string | null;
  investorClassId: number | null;
  requestedAmount: string | null;
  currency: string;
  invitedEmail: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  countersignedAt: string | null;
  rejectionReason: string | null;
  expiresAt: string | null;
  commitmentId: number | null;
  executedDocumentId: string | null;
  executedDocumentHash: string | null;
  lpSigned: boolean;
  gpSigned: boolean;
  openComments: number;
  allowedActions: SubscriptionAction[];
  createdAt: string;
  updatedAt: string;
}

export type SectionData = Record<string, any>;

export interface SubscriptionDetail extends SubscriptionSummary {
  data: Partial<Record<SubscriptionSection, SectionData>>;
  documents: ApplicationDocument[];
  requiredDocuments: string[];
  missing: Record<string, string[]>;
  sectionComments: SectionComment[];
  statusHistory: StatusHistoryEntry[];
  signatures: SubscriptionSignature[];
  dataHash: string | null;
  offering: Offering | null;
  kycChecklist?: Record<string, KycEntry>;
  kycItems?: Record<string, { label: string; screening: boolean; entityOnly: boolean }>;
  kycOutstanding?: string[];
}

export interface LabelledBasis {
  code: string;
  label: string;
  investorTypes: string[];
}

export interface Consent {
  version: string;
  text: string;
  sha256: string;
}

export interface SubscriptionCatalogue {
  sections: SubscriptionSection[];
  investorTypes: { key: string; label: string; isEntity: boolean }[];
  accreditedBases: LabelledBasis[];
  qualifiedPurchaserBases: LabelledBasis[];
  documentTypes: string[];
  representations: { key: string; label: string }[];
  taxClassifications: string[];
  sourcesOfFunds: string[];
  kycItems: Record<string, { label: string; screening: boolean; entityOnly: boolean }>;
  screeningResults: string[];
  consent: Consent;
}

export interface SigningPackage {
  applicationId: number;
  status: SubscriptionStatus;
  documentSha256: string | null;
  documentSize: number | null;
  preparedAt: string | null;
  consent: Consent;
  expectedSignatoryName: string | null;
  signatoryTitle: string | null;
  canSign: boolean;
  canCountersign: boolean;
  signatures: SubscriptionSignature[];
}

export interface SignRequest {
  password: string;
  typedName: string;
  title?: string;
  consentAccepted: boolean;
  consentVersion: string;
  intentConfirmed: boolean;
  documentSha256: string;
}

export interface VerificationResult {
  applicationId: number;
  match: boolean;
  storedSha256: string;
  computedSha256: string;
  agreementSha256: string | null;
  agreementPrefixMatches: boolean;
  signaturesCoverAgreement: boolean;
  pdfStructureOk: boolean;
  size: number;
  verifiedAt: string;
  signatures: SubscriptionSignature[];
}

export interface ProspectInput {
  legalName: string;
  name?: string;
  investorType: string;
  domicile: string;
  email: string;
  firstName: string;
  lastName: string;
}

export interface OpenSubscriptionInput {
  fundId: number;
  investorEntityId?: number;
  prospect?: ProspectInput;
  message?: string;
}

export type NoticeCategory = 'capital_call' | 'distribution' | 'tax_k1' | 'statements' | 'general';

export interface NoticeContact {
  id?: number;
  name: string;
  email: string;
  role: string;
  categories: NoticeCategory[];
  updatedAt?: string;
}

export interface NoticePreferences {
  investorEntityId: number;
  investorName: string;
  contacts: NoticeContact[];
  categories: { key: NoticeCategory; label: string; required: boolean }[];
  roles: string[];
  usingFallback: boolean;
  fallbackEmail: string | null;
  recipients: Record<NoticeCategory, string[]>;
}

const data = <T>(p: Promise<{ data: { data: T } }>): Promise<T> => p.then((r) => r.data.data);
const blob = (url: string): Promise<Blob> => api.get<Blob>(url, { responseType: 'blob' }).then((r) => r.data);

export const subscriptionsApi = {
  catalogue: () => data<SubscriptionCatalogue>(api.get('/subscriptions/catalogue')),
  list: (params: { status?: string; fundId?: number } = {}) => data<SubscriptionSummary[]>(api.get('/subscriptions', { params })),
  get: (id: number) => data<SubscriptionDetail>(api.get(`/subscriptions/${id}`)),
  open: (body: OpenSubscriptionInput) => data<SubscriptionDetail>(api.post('/subscriptions', body)),

  saveSection: (id: number, section: SubscriptionSection, body: SectionData) =>
    data<SubscriptionDetail>(api.put(`/subscriptions/${id}/sections/${section}`, body)),
  uploadDocument: (id: number, file: File, docType: string) => {
    const form = new FormData();
    form.append('docType', docType);
    form.append('file', file);
    return data<SubscriptionDetail>(api.post(`/subscriptions/${id}/documents`, form));
  },
  removeDocument: (id: number, documentId: string) => data<SubscriptionDetail>(api.delete(`/subscriptions/${id}/documents/${documentId}`)),
  downloadDocument: (id: number, documentId: string) => blob(`/subscriptions/${id}/documents/${documentId}/download`),
  submit: (id: number) => data<SubscriptionDetail>(api.post(`/subscriptions/${id}/submit`)),
  withdraw: (id: number, comment?: string) => data<SubscriptionDetail>(api.post(`/subscriptions/${id}/withdraw`, { comment })),

  startReview: (id: number) => data<SubscriptionDetail>(api.post(`/subscriptions/${id}/start-review`)),
  addComment: (id: number, section: string, comment: string) =>
    data<SubscriptionDetail>(api.post(`/subscriptions/${id}/comments`, { section, comment })),
  resolveComment: (id: number, commentId: string, resolved: boolean) =>
    data<SubscriptionDetail>(api.patch(`/subscriptions/${id}/comments/${commentId}`, { resolved })),
  updateKyc: (id: number, body: { item: string; done: boolean; result?: string; reference?: string; note?: string }) =>
    data<SubscriptionDetail>(api.put(`/subscriptions/${id}/kyc`, body)),
  requestChanges: (id: number, comment: string) => data<SubscriptionDetail>(api.post(`/subscriptions/${id}/request-changes`, { comment })),
  approve: (id: number, comment?: string) => data<SubscriptionDetail>(api.post(`/subscriptions/${id}/approve`, { comment })),
  reject: (id: number, reason: string) => data<SubscriptionDetail>(api.post(`/subscriptions/${id}/reject`, { reason })),
  setAllocation: (id: number, body: { amount: string; investorClassId?: number | null; comment?: string }) =>
    data<SubscriptionDetail>(api.post(`/subscriptions/${id}/allocation`, body)),

  signingPackage: (id: number) => data<SigningPackage>(api.get(`/subscriptions/${id}/signing`)),
  agreementPdf: (id: number) => blob(`/subscriptions/${id}/agreement`),
  sign: (id: number, body: SignRequest) => data<SubscriptionSignature>(api.post(`/subscriptions/${id}/sign`, body)),
  countersign: (id: number, body: SignRequest) =>
    data<{ status: SubscriptionStatus; alreadyCountersigned: boolean; commitmentId: number; executedDocumentHash: string }>(
      api.post(`/subscriptions/${id}/countersign`, body),
    ),
  executedPdf: (id: number) => blob(`/subscriptions/${id}/executed-document`),
  verify: (id: number) => data<VerificationResult>(api.get(`/subscriptions/${id}/verify`)),

  inspectInvitation: (token: string) =>
    data<{ email: string; fundName: string | null; expiresAt: string }>(api.post('/subscriptions/invitations/inspect', { token })),
  acceptInvitation: (token: string, password: string) =>
    data<{ email: string; applicationId: number }>(api.post('/subscriptions/invitations/accept', { token, password })),
};

export const noticePreferencesApi = {
  get: (investorEntityId?: number) =>
    data<NoticePreferences>(api.get('/lp-portal/notice-preferences', { params: investorEntityId ? { investorEntityId } : {} })),
  save: (contacts: NoticeContact[], investorEntityId?: number) =>
    data<NoticePreferences>(api.put('/lp-portal/notice-preferences', { contacts }, { params: investorEntityId ? { investorEntityId } : {} })),
};
