// A fund's closes and their true-up (API: /api/closings), and transfers of commitments
// between investors (API: /api/investor-transfers).
import api from './api';

export interface ClosingLine {
  id: number;
  commitmentId: number;
  lineType: 'new' | 'increase';
  amount: string;
  commitment?: {
    id: number;
    investorEntityId: number;
    status: string;
    investorEntity?: { id: number; name: string };
    investorClass?: { id: number; name: string };
  };
}

export interface Closing {
  id: number;
  fundId: number;
  closingNumber: number;
  closingDate: string;
  closingType: 'initial' | 'subsequent' | 'final';
  status: 'draft' | 'pending' | 'completed' | 'cancelled';
  totalCommitments: string;
  /** A fraction: 0.08 is 8% a year. */
  equalizationInterestRate?: string | null;
  notes?: string | null;
  lines: ClosingLine[];
  commitmentCount: number;
  /** What the close adds to the fund's commitments. */
  added: string;
}

export interface ClosingList {
  closings: Closing[];
  /** Open commitments that belong to no close yet. */
  unassigned: { count: number; amount: string };
}

export interface EqualizationInvestor {
  commitmentId: number;
  investorEntityId: number;
  investorName?: string;
  role: 'new' | 'increase' | 'existing';
  added: string;
  catchUp: string;
  interestCharged: string;
  refund: string;
  interestReceived: string;
  /** Present only while the close is a draft. */
  commitmentBefore?: string;
  commitmentAfter?: string;
  paidInBefore?: string;
  paidInAfter?: string;
  calledPercentAfter?: string;
}

export interface EqualizationActivity {
  id: number;
  eventNumber: string;
  status: string;
  totalAmount: string;
}

export interface Equalization {
  closingId: number;
  status: Closing['status'];
  closingDate: string;
  rate: string;
  totalCommitmentsBefore: string;
  totalCommitmentsAfter: string;
  catchUp: string;
  interest: string;
  calls: Array<{
    id: number;
    eventNumber: string;
    interestFrom: string;
    days: number;
    paidIn: string | null;
    catchUp: string;
    interest: string;
  }>;
  investors: EqualizationInvestor[];
  /** Why the close cannot be finalized yet. */
  blockers: string[];
  activities: { call: EqualizationActivity | null; distribution: EqualizationActivity | null } | null;
}

const data = <T>(request: Promise<{ data: { data: T } }>) => request.then((response) => response.data.data);

export const closingApi = {
  list: (fundId: number) => data<ClosingList>(api.get('/closings', { params: { fundId } })),
  create: (body: { fundId: number; closingDate: string; equalizationInterestRate?: string }) =>
    data<Closing>(api.post('/closings', body)),
  update: (id: number, body: { closingDate?: string; equalizationInterestRate?: string }) =>
    data<Closing>(api.patch(`/closings/${id}`, body)),
  remove: (id: number) => api.delete(`/closings/${id}`),
  addLine: (id: number, body: { investorEntityId: number; investorClassId?: number; amount: string }) =>
    data<ClosingLine>(api.post(`/closings/${id}/commitments`, body)),
  removeLine: (id: number, lineId: number) => api.delete(`/closings/${id}/commitments/${lineId}`),
  equalization: (id: number) => data<Equalization>(api.get(`/closings/${id}/equalization`)),
  finalize: (id: number) => api.post(`/closings/${id}/finalize`),
  reopen: (id: number) => api.post(`/closings/${id}/reopen`),
};

export type TransferStatus = 'draft' | 'approved' | 'completed' | 'cancelled';

export interface Transfer {
  id: number;
  fundId: number;
  transferorId: number;
  transfereeId: number;
  commitmentId: number;
  transferType: 'full' | 'partial';
  transferAmount: string;
  /** A fraction of the transferor's commitment: 0.4 is 40%. */
  transferPercentage: string;
  effectiveDate: string;
  status: TransferStatus;
  transferReason?: string | null;
  fund?: { id: number; name: string; code: string; currency?: string };
  transferor?: { id: number; name: string };
  transferee?: { id: number; name: string };
  metadata?: {
    result?: { commitmentAmount: string; capitalCalled: string; capitalReturned: string; unfundedCommitment: string };
  } | null;
}

export interface TransferTerms {
  commitmentId: number;
  transfereeId?: number;
  transferAmount?: string;
  transferPercentage?: string;
  effectiveDate: string;
}

export interface NewTransferee {
  name: string;
  legalName?: string;
  type: 'individual' | 'institution' | 'fund' | 'trust' | 'other';
  domicile: string;
}

export interface TransferPreview {
  commitmentAmount: string;
  percentage: string;
  capitalCalled: string;
  capitalReturned: string;
  unfundedCommitment: string;
  remainingCommitment: string;
  /** Why the server would refuse this transfer, or null. */
  refusal: string | null;
}

export const transferApi = {
  list: (filter: { fundId?: number; investorEntityId?: number }) =>
    data<Transfer[]>(api.get('/investor-transfers', { params: filter })),
  preview: (terms: TransferTerms) => data<TransferPreview>(api.post('/investor-transfers/preview', terms)),
  create: (body: TransferTerms & { newTransferee?: NewTransferee; transferReason?: string }) =>
    data<Transfer>(api.post('/investor-transfers', body)),
  approve: (id: number) => data<Transfer>(api.post(`/investor-transfers/${id}/approve`)),
  complete: (id: number) => data<Transfer>(api.post(`/investor-transfers/${id}/complete`)),
  cancel: (id: number) => data<Transfer>(api.post(`/investor-transfers/${id}/cancel`, {})),
};
