/**
 * Maker-checker (four-eyes) approvals for money-moving actions.
 *
 * Contract used by feature code (keep stable):
 *
 * ```ts
 * import { approvalService } from '../services/governance';
 *
 * // 1. Once, at module load: how to really perform the action after approval.
 * approvalService.registerExecutor('wire_instruction_change', async (request, ctx) => {
 *   const { investorId, instructions } = request.payload as { investorId: number; instructions: WireInput };
 *   await WireInstruction.update(instructions, { where: { investorId }, transaction: ctx.transaction });
 *   return { investorId, approvedBy: ctx.approverIds };
 * });
 *
 * // 2. In the endpoint: run now if the policy allows it, otherwise park it for a checker.
 * const outcome = await approvalService.submitOrExecute({
 *   actionType: 'wire_instruction_change',
 *   entityType: 'investor', entityId: investorId, fundId, amount: null,
 *   summary: `Change wire instructions for investor ${investorId}`,
 *   payload: { investorId, instructions },
 *   maker: { id: req.user.id, role: req.user.role },
 * });
 * if (!outcome.executed) return res.status(202).json({ approvalRequired: true, approvalRequestId: outcome.request.id });
 * return res.json({ success: true, data: outcome.result });
 * ```
 *
 * Invariants enforced here: the maker never approves their own request; approvers must hold one
 * of the policy's roles and count once each; a request executes at most once (the row is locked
 * FOR UPDATE and its status re-checked); the executor runs in a savepoint of the same transaction
 * as the status change, so a throwing executor leaves the request `failed` and its own writes
 * rolled back; expired requests cannot be approved; the executed payload must hash to the value
 * stored at submission and seen by every approver.
 */
import { Decimal } from 'decimal.js';
import { hashPayload } from './canonical';
import {
  ApprovalActor,
  ApprovalError,
  ApprovalExecutor,
  ApprovalStore,
  DEFAULT_POLICIES,
  ExecutableRequest,
  PolicyRecord,
  POLICY_ALIASES,
  RequestRecord,
  SubmitInput,
  SubmitResult,
} from './types';
import type { ApprovalDecision } from '../../models/ApprovalRequest';

const MAX_RESULT_CHARS = 20_000;

export const policyKeyFor = (actionType: string): string => POLICY_ALIASES[actionType] ?? actionType;

/** True when this amount must go through a checker under this policy. */
export const policyRequiresApproval = (policy: PolicyRecord | null, amount?: string | number | null): boolean => {
  if (!policy || !policy.enabled) return false;
  if (policy.thresholdAmount === null || policy.thresholdAmount === undefined || policy.thresholdAmount === '') return true;
  // Unknown amount under an amount-based policy: be conservative.
  if (amount === null || amount === undefined || amount === '') return true;
  return new Decimal(amount).abs().gte(new Decimal(policy.thresholdAmount));
};

const jsonSafe = (value: unknown): unknown => {
  if (value === undefined) return null;
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return null;
    if (text.length <= MAX_RESULT_CHARS) return JSON.parse(text);
    const id = (value as { id?: unknown })?.id;
    return { truncated: true, size: text.length, ...(id !== undefined ? { id } : {}) };
  } catch {
    return { unserializable: true };
  }
};

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const normalizeAmount = (amount: SubmitInput['amount']): string | null => {
  if (amount === null || amount === undefined || amount === '') return null;
  try {
    return new Decimal(amount).toFixed(2);
  } catch {
    throw new ApprovalError(`Invalid amount: ${amount}`, 400);
  }
};

export interface DecisionOutcome {
  request: RequestRecord;
  executed: boolean;
  result?: unknown;
}

export class ApprovalService {
  private executors = new Map<string, ApprovalExecutor>();

  constructor(private store: ApprovalStore, private now: () => Date = () => new Date()) {}

  setStore(store: ApprovalStore): void {
    this.store = store;
  }

  registerExecutor<R>(actionType: string, executor: ApprovalExecutor<R>): void {
    this.executors.set(actionType, executor as ApprovalExecutor);
  }

  hasExecutor(actionType: string): boolean {
    return this.executors.has(actionType);
  }

  async resolvePolicy(actionType: string): Promise<PolicyRecord | null> {
    const key = policyKeyFor(actionType);
    return (await this.store.getPolicy(key)) ?? DEFAULT_POLICIES[key] ?? null;
  }

  async evaluate(actionType: string, amount?: string | number | null): Promise<{ required: boolean; policy: PolicyRecord | null }> {
    const policy = await this.resolvePolicy(actionType);
    return { required: policyRequiresApproval(policy, amount), policy };
  }

  async submitOrExecute<R = unknown>(input: SubmitInput): Promise<SubmitResult<R>> {
    const amount = normalizeAmount(input.amount);
    const { required, policy } = await this.evaluate(input.actionType, amount);
    if (required && policy) {
      return { executed: false, request: await this.createPendingRequest(input, policy) };
    }
    const executor = this.requireExecutor(input.actionType);
    const executable: ExecutableRequest = {
      id: null,
      actionType: input.actionType,
      entityType: input.entityType,
      entityId: String(input.entityId),
      fundId: input.fundId ?? null,
      amount,
      payload: input.payload,
      makerId: input.maker.id,
    };
    const result = await this.store.transaction((tx) =>
      executor(executable, { transaction: tx, actor: input.maker, makerId: input.maker.id, approverIds: [], approvalRequestId: null }),
    );
    return { executed: true, result: result as R };
  }

  /** Park an action for a checker (used directly by endpoint gates that keep their own execution path). */
  async createPendingRequest(input: SubmitInput, policy?: PolicyRecord): Promise<RequestRecord> {
    const effective = policy ?? (await this.resolvePolicy(input.actionType));
    if (!effective) throw new ApprovalError(`No approval policy for ${input.actionType}`, 400);
    if (!this.hasExecutor(input.actionType)) {
      throw new ApprovalError(`No executor registered for ${input.actionType}`, 500);
    }
    const entityId = String(input.entityId);
    const now = this.now();
    try {
      return await this.store.transaction(async (tx) => {
        const open = await this.store.findOpenRequest(input.actionType, input.entityType, entityId, tx);
        if (open) {
          if (open.expiresAt.getTime() > now.getTime()) {
            throw new ApprovalError('An approval request for this action is already pending', 409, { approvalRequestId: open.id });
          }
          open.status = 'expired';
          await this.store.saveRequest(open, tx);
        }
        const request = await this.store.createRequest(
          {
            actionType: input.actionType,
            policyKey: policyKeyFor(input.actionType),
            entityType: input.entityType,
            entityId,
            fundId: input.fundId ?? null,
            amount: normalizeAmount(input.amount),
            summary: input.summary.slice(0, 500),
            payload: input.payload,
            payloadHash: hashPayload(input.payload),
            makerId: input.maker.id,
            status: 'pending',
            requiredApprovals: Math.max(1, effective.requiredApprovals),
            approverRoles: [...effective.approverRoles],
            decisions: [],
            expiresAt: new Date(now.getTime() + effective.expiryHours * 3_600_000),
          },
          tx,
        );
        await this.store.audit(this.auditEntry(request, input.maker, 'create', 'Approval requested'), tx);
        return request;
      });
    } catch (error) {
      if ((error as { name?: string })?.name === 'SequelizeUniqueConstraintError') {
        throw new ApprovalError('An approval request for this action is already pending', 409);
      }
      throw error;
    }
  }

  async approve(id: number, actor: ApprovalActor, comment?: string | null): Promise<DecisionOutcome> {
    const outcome = await this.store.transaction(async (tx) => {
      const request = await this.lockPending(id, tx);
      if ('expired' in request) return request;
      this.assertChecker(request, actor);

      const currentHash = hashPayload(request.payload);
      const tampered = currentHash !== request.payloadHash
        || request.decisions.some((d) => d.decision === 'approved' && d.payloadHash !== request.payloadHash);
      if (tampered) {
        request.status = 'failed';
        request.executionError = 'Payload integrity check failed: the payload differs from the one submitted for approval';
        request.decidedAt = this.now();
        await this.store.saveRequest(request, tx);
        await this.store.audit(this.auditEntry(request, actor, 'reject', request.executionError), tx);
        return { request, executed: false } as DecisionOutcome;
      }

      request.decisions = [...request.decisions, this.decision(actor, 'approved', comment, request.payloadHash)];
      const approvals = request.decisions.filter((d) => d.decision === 'approved').length;
      if (approvals < request.requiredApprovals) {
        await this.store.saveRequest(request, tx);
        await this.store.audit(this.auditEntry(request, actor, 'approve', `Approval ${approvals}/${request.requiredApprovals}`, comment), tx);
        return { request, executed: false } as DecisionOutcome;
      }

      request.status = 'approved';
      request.decidedAt = this.now();
      const approverIds = request.decisions.filter((d) => d.decision === 'approved').map((d) => d.userId);
      let result: unknown;
      const executor = this.executors.get(request.actionType);
      try {
        if (!executor) throw new Error(`No executor registered for ${request.actionType}`);
        result = await this.store.savepoint(tx, (sp) =>
          executor(this.executable(request), {
            transaction: sp,
            actor,
            makerId: request.makerId,
            approverIds,
            approvalRequestId: request.id,
          }),
        );
        request.status = 'executed';
        request.executedAt = this.now();
        request.executionResult = jsonSafe(result);
      } catch (error) {
        request.status = 'failed';
        request.executionError = errorText(error);
      }
      await this.store.saveRequest(request, tx);
      await this.store.audit(this.auditEntry(request, actor, 'approve', `Approved and ${request.status}`, comment), tx);
      return { request, executed: request.status === 'executed', result } as DecisionOutcome;
    });
    if ('expired' in outcome) throw new ApprovalError('Approval request has expired', 409, { approvalRequestId: id });
    return outcome;
  }

  async reject(id: number, actor: ApprovalActor, comment?: string | null): Promise<DecisionOutcome> {
    const outcome = await this.store.transaction(async (tx) => {
      const request = await this.lockPending(id, tx);
      if ('expired' in request) return request;
      this.assertChecker(request, actor);
      request.decisions = [...request.decisions, this.decision(actor, 'rejected', comment, request.payloadHash)];
      request.status = 'rejected';
      request.decidedAt = this.now();
      await this.store.saveRequest(request, tx);
      await this.store.audit(this.auditEntry(request, actor, 'reject', 'Approval request rejected', comment), tx);
      return { request, executed: false } as DecisionOutcome;
    });
    if ('expired' in outcome) throw new ApprovalError('Approval request has expired', 409, { approvalRequestId: id });
    return outcome;
  }

  async cancel(id: number, actor: ApprovalActor, comment?: string | null): Promise<DecisionOutcome> {
    return this.store.transaction(async (tx) => {
      const request = await this.store.lockRequest(id, tx);
      if (!request) throw new ApprovalError('Approval request not found', 404);
      if (request.makerId !== actor.id && actor.role !== 'admin') {
        throw new ApprovalError('Only the requester or an admin can cancel this request', 403);
      }
      if (request.status !== 'pending') {
        throw new ApprovalError(`Approval request is ${request.status}`, 409, { status: request.status });
      }
      request.decisions = [...request.decisions, this.decision(actor, 'cancelled', comment, request.payloadHash)];
      request.status = 'cancelled';
      request.decidedAt = this.now();
      await this.store.saveRequest(request, tx);
      await this.store.audit(this.auditEntry(request, actor, 'update', 'Approval request cancelled', comment), tx);
      return { request, executed: false };
    });
  }

  /** Whether `actor` may decide this request now (drives the inbox). */
  canDecide(request: RequestRecord, actor: ApprovalActor): boolean {
    return request.status === 'pending'
      && request.expiresAt.getTime() > this.now().getTime()
      && request.makerId !== actor.id
      && request.approverRoles.includes(actor.role)
      && !request.decisions.some((d) => d.userId === actor.id);
  }

  private requireExecutor(actionType: string): ApprovalExecutor {
    const executor = this.executors.get(actionType);
    if (!executor) throw new ApprovalError(`No executor registered for ${actionType}`, 500);
    return executor;
  }

  /** Lock the row; an expired pending request is marked expired (committed) and reported. */
  private async lockPending(id: number, tx: unknown): Promise<RequestRecord | { expired: true }> {
    const request = await this.store.lockRequest(id, tx);
    if (!request) throw new ApprovalError('Approval request not found', 404);
    if (request.status !== 'pending') {
      throw new ApprovalError(`Approval request is already ${request.status}`, 409, { status: request.status });
    }
    if (request.expiresAt.getTime() <= this.now().getTime()) {
      request.status = 'expired';
      await this.store.saveRequest(request, tx);
      await this.store.audit(this.auditEntry(request, { id: request.makerId, role: 'system' }, 'update', 'Approval request expired'), tx);
      return { expired: true };
    }
    return request;
  }

  private assertChecker(request: RequestRecord, actor: ApprovalActor): void {
    if (request.makerId === actor.id) {
      throw new ApprovalError('The requester cannot approve or reject their own request', 403);
    }
    if (!request.approverRoles.includes(actor.role)) {
      throw new ApprovalError(`Role ${actor.role} cannot decide ${request.actionType} requests`, 403);
    }
    if (request.decisions.some((d) => d.userId === actor.id)) {
      throw new ApprovalError('You have already decided on this request', 409);
    }
  }

  private decision(actor: ApprovalActor, decision: ApprovalDecision['decision'], comment: string | null | undefined, payloadHash: string): ApprovalDecision {
    return {
      userId: actor.id,
      role: actor.role,
      decision,
      comment: comment ? String(comment).slice(0, 1000) : null,
      at: this.now().toISOString(),
      payloadHash,
    };
  }

  private executable(request: RequestRecord): ExecutableRequest {
    return {
      id: request.id,
      actionType: request.actionType,
      entityType: request.entityType,
      entityId: request.entityId,
      fundId: request.fundId ?? null,
      amount: request.amount ?? null,
      payload: request.payload,
      makerId: request.makerId,
    };
  }

  private auditEntry(request: RequestRecord, actor: ApprovalActor, action: 'create' | 'approve' | 'reject' | 'update', description: string, comment?: string | null) {
    return {
      entityType: 'approval_request',
      entityId: request.id,
      action,
      userId: actor.id,
      fundId: request.fundId ?? null,
      description: `${request.actionType}: ${description}`,
      metadata: {
        actionType: request.actionType,
        targetEntityType: request.entityType,
        targetEntityId: request.entityId,
        status: request.status,
        payloadHash: request.payloadHash,
        makerId: request.makerId,
        approverIds: request.decisions.filter((d) => d.decision === 'approved').map((d) => d.userId),
        ...(comment ? { comment: String(comment).slice(0, 1000) } : {}),
        ...(request.executionError ? { executionError: request.executionError } : {}),
      },
    };
  }
}
