import type { ApprovalDecision, ApprovalRequestStatus } from '../../models/ApprovalRequest';
import type { AuditEntryInput } from './auditChain';

/** Action types with built-in or reserved policies. Features may register further types. */
export const KNOWN_ACTION_TYPES = [
  'capital_call_approval',
  'distribution_approval',
  'waterfall_approval',
  'waterfall_distribution_paid',
  'journal_entry_post',
  'journal_entry_reverse',
  'fx_revaluation_post',
  'fx_revaluation_reverse',
  'wire_instruction_change',
  'payment_batch_release',
] as const;

/** Actions governed by another action's policy (one toggle covers both). */
export const POLICY_ALIASES: Record<string, string> = {
  journal_entry_reverse: 'journal_entry_post',
  // Every route that posts to the GL answers to the one journal entry posting policy.
  fx_revaluation_post: 'journal_entry_post',
  fx_revaluation_reverse: 'journal_entry_post',
  waterfall_distribution_paid: 'waterfall_approval',
};

export const APPROVER_ROLE_CHOICES = ['admin', 'manager', 'analyst'] as const;

export interface PolicyRecord {
  actionType: string;
  description?: string | null;
  enabled: boolean;
  mandatory: boolean;
  thresholdAmount?: string | null;
  approverRoles: string[];
  requiredApprovals: number;
  expiryHours: number;
}

/**
 * Used when a policy row is missing (e.g. a database migrated before a feature shipped):
 * existing flows stay ungated, money-movement features that must be four-eyes stay gated.
 */
export const DEFAULT_POLICIES: Record<string, PolicyRecord> = {
  capital_call_approval: { actionType: 'capital_call_approval', description: 'Capital call approval / issuance', enabled: false, mandatory: false, thresholdAmount: null, approverRoles: ['admin', 'manager'], requiredApprovals: 1, expiryHours: 72 },
  distribution_approval: { actionType: 'distribution_approval', description: 'Distribution approval', enabled: false, mandatory: false, thresholdAmount: null, approverRoles: ['admin', 'manager'], requiredApprovals: 1, expiryHours: 72 },
  waterfall_approval: { actionType: 'waterfall_approval', description: 'Waterfall calculation approval and marking distributions paid', enabled: false, mandatory: false, thresholdAmount: null, approverRoles: ['admin', 'manager'], requiredApprovals: 1, expiryHours: 72 },
  journal_entry_post: { actionType: 'journal_entry_post', description: 'Journal entry posting and reversal (manual, automated and FX revaluation)', enabled: false, mandatory: false, thresholdAmount: null, approverRoles: ['admin', 'manager'], requiredApprovals: 1, expiryHours: 72 },
  wire_instruction_change: { actionType: 'wire_instruction_change', description: 'Change of bank / wire instructions', enabled: true, mandatory: true, thresholdAmount: null, approverRoles: ['admin', 'manager'], requiredApprovals: 1, expiryHours: 48 },
  payment_batch_release: { actionType: 'payment_batch_release', description: 'Release of a payment batch', enabled: true, mandatory: true, thresholdAmount: null, approverRoles: ['admin', 'manager'], requiredApprovals: 1, expiryHours: 24 },
};

export interface RequestRecord {
  id: number;
  actionType: string;
  policyKey: string;
  entityType: string;
  entityId: string;
  fundId?: number | null;
  amount?: string | null;
  summary: string;
  payload: Record<string, unknown>;
  payloadHash: string;
  makerId: number;
  status: ApprovalRequestStatus;
  requiredApprovals: number;
  approverRoles: string[];
  decisions: ApprovalDecision[];
  executionResult?: unknown;
  executionError?: string | null;
  expiresAt: Date;
  decidedAt?: Date | null;
  executedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type NewRequestRecord = Omit<RequestRecord, 'id' | 'createdAt' | 'updatedAt'>;

/** Persistence seam: the Sequelize store in production, an in-memory store in unit tests. */
export interface ApprovalStore {
  /** Run `fn` in a transaction; commit if it resolves, roll back if it throws. */
  transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T>;
  /** Nested savepoint: if `fn` throws, only its own writes are rolled back. */
  savepoint<T>(tx: unknown, fn: (sp: unknown) => Promise<T>): Promise<T>;
  getPolicy(policyKey: string): Promise<PolicyRecord | null>;
  findOpenRequest(actionType: string, entityType: string, entityId: string, tx?: unknown): Promise<RequestRecord | null>;
  createRequest(data: NewRequestRecord, tx: unknown): Promise<RequestRecord>;
  /** SELECT ... FOR UPDATE: concurrent callers for the same id queue here until the holder commits. */
  lockRequest(id: number, tx: unknown): Promise<RequestRecord | null>;
  saveRequest(record: RequestRecord, tx: unknown): Promise<void>;
  audit(entry: AuditEntryInput, tx: unknown): Promise<void>;
}

export interface ApprovalActor {
  id: number;
  role: string;
}

export interface SubmitInput {
  actionType: string;
  entityType: string;
  entityId: string | number;
  fundId?: number | null;
  amount?: string | number | null;
  summary: string;
  payload: Record<string, unknown>;
  maker: ApprovalActor;
}

/** What an executor receives: the approved request (or, when no approval was needed, an unsaved one). */
export interface ExecutableRequest {
  id: number | null;
  actionType: string;
  entityType: string;
  entityId: string;
  fundId?: number | null;
  amount?: string | null;
  payload: Record<string, unknown>;
  makerId: number;
}

export interface ExecutionContext {
  /** Sequelize transaction (savepoint) the executor should pass to its writes. */
  transaction: any;
  /** Who triggers execution: the last approver, or the maker when no approval was needed. */
  actor: ApprovalActor;
  makerId: number;
  approverIds: number[];
  approvalRequestId: number | null;
}

export type ApprovalExecutor<R = unknown> = (request: ExecutableRequest, context: ExecutionContext) => Promise<R>;

export type SubmitResult<R = unknown> =
  | { executed: true; result: R }
  | { executed: false; request: RequestRecord };

export class ApprovalError extends Error {
  constructor(message: string, public statusCode: number, public details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApprovalError';
  }
}
