import { Op, Transaction, UniqueConstraintError } from 'sequelize';
import sequelize from '../../db/database';
import { AppError } from '../../middleware/errorHandler';
import ApprovalRequest from '../../models/ApprovalRequest';
import InvestorBankAccount from '../../models/InvestorBankAccount';
import InvestorEntity from '../../models/InvestorEntity';
import User from '../../models/User';
import WireChangeRequest, { CallbackAttempt, ContactOnFile, OPEN_WIRE_CHANGE_STATUSES } from '../../models/WireChangeRequest';
import logger from '../../utils/logger';
import { approvalService } from '../governance';
import type { ExecutionContext, ExecutableRequest } from '../governance';
import {
  coolingOffUntil,
  encryptJson,
  maskedAccountView,
  sensitiveMasks,
  validateBankDetails,
} from './bankDetails';
import { notifyWireChange, WireChangeNoticeKind } from './wireChangeNotifications';
import {
  Actor,
  assertApproversIndependent,
  assertCanRecordCallback,
  assertCanResubmit,
  maskPhone,
  parseCallbackOutcome,
  resolveCallbackContact,
} from './wireChangeRules';

export const WIRE_CHANGE_ACTION = 'wire_instruction_change';

const masked = (tail?: string | null) => (tail ? `****${tail}` : null);

/** Emails and phones on file for the investor right now (snapshotted onto each request). */
export async function collectContactsOnFile(investor: InvestorEntity, transaction?: Transaction): Promise<ContactOnFile[]> {
  const contacts: ContactOnFile[] = [];
  const label = investor.primaryContact || investor.name;
  if (investor.primaryEmail) contacts.push({ id: 'investor:email', kind: 'email', label, value: investor.primaryEmail, source: 'investor record' });
  if (investor.primaryPhone) contacts.push({ id: 'investor:phone', kind: 'phone', label, value: investor.primaryPhone, source: 'investor record' });
  const extra = Array.isArray(investor.metadata?.contacts) ? investor.metadata!.contacts : [];
  extra.slice(0, 20).forEach((c: Record<string, unknown>, i: number) => {
    const name = typeof c?.name === 'string' ? c.name : `Contact ${i + 1}`;
    if (typeof c?.email === 'string' && c.email.includes('@')) contacts.push({ id: `contact:${i}:email`, kind: 'email', label: name, value: c.email, source: 'investor contacts' });
    if (typeof c?.phone === 'string' && /\d{4}/.test(c.phone)) contacts.push({ id: `contact:${i}:phone`, kind: 'phone', label: name, value: c.phone, source: 'investor contacts' });
  });
  const users = await User.findAll({ where: { investorEntityId: investor.id, isActive: true }, attributes: ['id', 'email', 'firstName', 'lastName'], transaction });
  users.forEach((u) => contacts.push({ id: `user:${u.id}`, kind: 'email', label: `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email, value: u.email, source: 'LP portal login' }));
  return contacts;
}

const accountSummary = (account: InvestorBankAccount | null) => (account
  ? { bankName: account.bankName, accountMasked: masked(account.accountLast4) ?? masked(account.ibanLast4) }
  : { bankName: '', accountMasked: null });

/** GP view. `forLp` hides who did what and the contact list (the LP sees status only). */
export function serializeWireChange(
  request: WireChangeRequest,
  accounts: { newAccount?: InvestorBankAccount | null; previousAccount?: InvestorBankAccount | null } = {},
  forLp = false,
) {
  const base = {
    id: request.id,
    investorEntityId: request.investorEntityId,
    currency: request.currency,
    status: request.status,
    reason: request.reason,
    requestSource: request.requestSource,
    newAccount: accounts.newAccount ? maskedAccountView(accounts.newAccount) : null,
    previousAccount: accounts.previousAccount ? maskedAccountView(accounts.previousAccount) : null,
    callbackVerified: Boolean(request.callbackVerifiedBy),
    rejectionReason: request.rejectionReason ?? null,
    activatedAt: request.activatedAt ?? null,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
  };
  if (forLp) return base;
  return {
    ...base,
    newBankAccountId: request.newBankAccountId,
    previousBankAccountId: request.previousBankAccountId ?? null,
    requestedBy: request.requestedBy,
    contactsOnFile: request.contactsOnFile,
    callbackAttempts: request.callbackAttempts,
    callbackVerifiedBy: request.callbackVerifiedBy ?? null,
    callbackVerifiedAt: request.callbackVerifiedAt ?? null,
    approvalRequestId: request.approvalRequestId ?? null,
    approvalError: request.approvalError ?? null,
    decidedBy: request.decidedBy ?? null,
    decidedAt: request.decidedAt ?? null,
  };
}

async function loadAccounts(request: WireChangeRequest, transaction?: Transaction) {
  const ids = [request.newBankAccountId, request.previousBankAccountId].filter(Boolean) as number[];
  const rows = await InvestorBankAccount.findAll({ where: { id: ids }, transaction });
  return {
    newAccount: rows.find((r) => r.id === request.newBankAccountId) ?? null,
    previousAccount: rows.find((r) => r.id === request.previousBankAccountId) ?? null,
  };
}

async function notify(kind: WireChangeNoticeKind, request: WireChangeRequest, account: InvestorBankAccount | null, actorId: number, transaction?: Transaction) {
  const investor = await InvestorEntity.findByPk(request.investorEntityId, { attributes: ['id', 'name'], transaction });
  const until = kind === 'activated' && account ? coolingOffUntil(account.activatedAt) : null;
  await notifyWireChange(kind, {
    requestId: request.id,
    investorEntityId: request.investorEntityId,
    investorName: investor?.name ?? 'Investor',
    currency: request.currency,
    ...accountSummary(account),
    contacts: request.contactsOnFile,
    actorId,
    coolingOffUntil: until ? until.toISOString() : null,
  }, transaction);
}

/**
 * Pick up decisions taken in the generic approvals inbox: a rejected approval rejects the change,
 * an expired/failed/cancelled one leaves it awaiting resubmission. Executed ones were already
 * applied by the executor in the approval's own transaction.
 */
export async function syncWithApproval(request: WireChangeRequest): Promise<WireChangeRequest> {
  if (request.status !== 'pending_approval' || !request.approvalRequestId) return request;
  const approval = await ApprovalRequest.findByPk(request.approvalRequestId);
  if (!approval || approval.status === 'pending' || approval.status === 'approved' || approval.status === 'executed') return request;
  if (approval.status === 'rejected') {
    const rejecter = [...(approval.decisions || [])].reverse().find((d) => d.decision === 'rejected');
    await sequelize.transaction(async (t) => {
      await request.update({
        status: 'rejected',
        decidedBy: rejecter?.userId ?? null,
        decidedAt: approval.decidedAt ?? new Date(),
        rejectionReason: rejecter?.comment || 'Rejected by approver',
      }, { transaction: t });
      await InvestorBankAccount.update({ status: 'rejected' }, { where: { id: request.newBankAccountId, status: 'pending_verification' }, transaction: t });
      const account = await InvestorBankAccount.findByPk(request.newBankAccountId, { transaction: t });
      await notify('rejected', request, account, rejecter?.userId ?? request.callbackVerifiedBy ?? request.requestedBy, t);
    });
    return request;
  }
  await request.update({
    status: 'approval_failed',
    approvalError: approval.executionError || `Approval request ${approval.status}`,
  });
  return request;
}

export async function getWireChange(id: number, options: { forLp?: boolean } = {}) {
  const request = await WireChangeRequest.findByPk(id);
  if (!request) throw new AppError('Wire change request not found', 404);
  await syncWithApproval(request);
  return { request, view: serializeWireChange(request, await loadAccounts(request), options.forLp) };
}

export async function listWireChanges(filter: { investorEntityId?: number; status?: string }, forLp = false) {
  const where: Record<string, unknown> = {};
  if (filter.investorEntityId) where.investorEntityId = filter.investorEntityId;
  if (filter.status) where.status = filter.status;
  const rows = await WireChangeRequest.findAll({ where, order: [['id', 'DESC']], limit: 500 });
  const out = [];
  for (const row of rows) {
    await syncWithApproval(row);
    out.push(serializeWireChange(row, await loadAccounts(row), forLp));
  }
  return out;
}

export async function listAccounts(filter: { investorEntityId?: number; status?: string; currency?: string }) {
  const where: Record<string, unknown> = {};
  if (filter.investorEntityId) where.investorEntityId = filter.investorEntityId;
  if (filter.status) where.status = filter.status;
  if (filter.currency) where.currency = filter.currency;
  const rows = await InvestorBankAccount.findAll({ where, order: [['investorEntityId', 'ASC'], ['id', 'DESC']], limit: 1000 });
  return rows.map((r) => maskedAccountView(r));
}

export async function getAccount(id: number) {
  const row = await InvestorBankAccount.findByPk(id);
  if (!row) throw new AppError('Bank account not found', 404);
  return maskedAccountView(row);
}

export interface CreateWireChangeInput {
  actor: Actor;
  investorEntityId: number;
  details: Record<string, unknown>;
  reason: unknown;
}

export async function createWireChangeRequest(input: CreateWireChangeInput) {
  const { actor } = input;
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 3 || reason.length > 1000) throw new AppError('reason is required (3-1000 characters)', 400);
  const details = validateBankDetails(input.details);
  const investor = await InvestorEntity.findByPk(input.investorEntityId);
  if (!investor) throw new AppError('Investor not found', 404);

  try {
    const result = await sequelize.transaction(async (t) => {
      const open = await WireChangeRequest.findOne({
        where: { investorEntityId: investor.id, currency: details.currency, status: { [Op.in]: OPEN_WIRE_CHANGE_STATUSES } },
        transaction: t,
      });
      if (open) throw new AppError(`A ${details.currency} wire change (#${open.id}) is already in progress for this investor`, 409);
      const previous = await InvestorBankAccount.findOne({
        where: { investorEntityId: investor.id, currency: details.currency, status: 'active' },
        transaction: t,
      });
      const contacts = await collectContactsOnFile(investor, t);
      // Verification is a callback to a phone already on file; without one the request could
      // never be verified and would only block payments to this investor. Refuse it up front.
      if (!contacts.some((c) => c.kind === 'phone')) {
        throw new AppError(
          actor.role === 'viewer'
            ? 'We cannot verify a change of bank details without a phone number on file. Please contact your fund administrator to add one, then submit the change again.'
            : 'No phone number on file for this investor, so the change cannot be verified by callback. Add a phone number to the investor record (primary phone or a contact), then submit the change again.',
          422,
        );
      }
      const account = await InvestorBankAccount.create({
        investorEntityId: investor.id,
        currency: details.currency,
        accountHolderName: details.accountHolderName,
        bankName: details.bankName,
        bankCountry: details.bankCountry,
        detailsEncrypted: encryptJson(details.sensitive),
        ...sensitiveMasks(details.sensitive),
        swiftBic: details.swiftBic,
        accountType: details.accountType,
        intermediaryBankName: details.intermediaryBankName,
        intermediaryBic: details.intermediaryBic,
        paymentRail: details.paymentRail,
        status: 'pending_verification',
        createdBy: actor.id,
      }, { transaction: t });
      const request = await WireChangeRequest.create({
        investorEntityId: investor.id,
        currency: details.currency,
        newBankAccountId: account.id,
        previousBankAccountId: previous?.id ?? null,
        requestedBy: actor.id,
        requestSource: actor.role === 'viewer' ? 'lp' : 'gp',
        reason,
        status: 'pending_callback',
        contactsOnFile: contacts,
        callbackAttempts: [],
      }, { transaction: t });
      await notify('requested', request, account, actor.id, t);
      return { request, account, previous };
    });
    return {
      request: serializeWireChange(result.request, { newAccount: result.account, previousAccount: result.previous }, actor.role === 'viewer'),
      warnings: [] as string[],
    };
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw new AppError('A wire change for this investor and currency is already in progress', 409);
    throw error;
  }
}

async function submitForApproval(request: WireChangeRequest, actor: Actor) {
  const [account, investor] = await Promise.all([
    InvestorBankAccount.findByPk(request.newBankAccountId),
    InvestorEntity.findByPk(request.investorEntityId, { attributes: ['id', 'name'] }),
  ]);
  if (!account) throw new AppError('New bank account not found', 404);
  const lastCallback = [...request.callbackAttempts].reverse().find((a) => a.outcome === 'confirmed');
  try {
    const outcome = await approvalService.submitOrExecute({
      actionType: WIRE_CHANGE_ACTION,
      entityType: 'wire_change_request',
      entityId: request.id,
      fundId: null,
      amount: null,
      summary: `Change ${request.currency} wire instructions for ${investor?.name ?? `investor ${request.investorEntityId}`} to ${account.bankName} ${masked(account.accountLast4) ?? masked(account.ibanLast4) ?? ''} (callback verified)`,
      payload: {
        wireChangeRequestId: request.id,
        investorEntityId: request.investorEntityId,
        investorName: investor?.name ?? null,
        currency: request.currency,
        newBankAccountId: request.newBankAccountId,
        previousBankAccountId: request.previousBankAccountId ?? null,
        paymentRail: account.paymentRail,
        bankName: account.bankName,
        bankCountry: account.bankCountry,
        accountHolderName: account.accountHolderName,
        accountMasked: masked(account.accountLast4),
        ibanMasked: masked(account.ibanLast4),
        requestedBy: request.requestedBy,
        requestSource: request.requestSource,
        reason: request.reason,
        callbackVerifiedBy: request.callbackVerifiedBy,
        callbackContact: lastCallback ? `${lastCallback.contactName} ${lastCallback.phoneMasked}` : null,
        callbackCalledAt: lastCallback?.calledAt ?? null,
      },
      maker: { id: actor.id, role: actor.role },
    });
    // With the policy switched off the executor runs at once and refuses (no independent approver),
    // so a change can never take effect without a checker.
    if (outcome.executed) {
      await request.reload();
      return;
    }
    await request.update({ status: 'pending_approval', approvalRequestId: outcome.request.id, approvalError: null });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await request.update({ status: 'approval_failed', approvalError: message });
    throw error;
  }
}

export interface RecordCallbackInput {
  actor: Actor;
  requestId: number;
  contactId: unknown;
  contactName: unknown;
  calledAt: unknown;
  outcome: unknown;
  notes?: unknown;
}

export async function recordCallback(input: RecordCallbackInput) {
  const outcome = parseCallbackOutcome(input.outcome);
  const contactName = typeof input.contactName === 'string' ? input.contactName.trim() : '';
  if (contactName.length < 2 || contactName.length > 140) throw new AppError('contactName (the person spoken to) is required', 400);
  const calledAt = input.calledAt ? new Date(String(input.calledAt)) : new Date();
  if (Number.isNaN(calledAt.getTime()) || calledAt.getTime() > Date.now() + 5 * 60_000) throw new AppError('calledAt must be a valid time, not in the future', 400);
  const notes = typeof input.notes === 'string' ? input.notes.slice(0, 1000) : null;

  const request = await sequelize.transaction(async (t) => {
    const row = await WireChangeRequest.findByPk(input.requestId, { transaction: t, lock: Transaction.LOCK.UPDATE });
    if (!row) throw new AppError('Wire change request not found', 404);
    assertCanRecordCallback(row, input.actor);
    if (calledAt.getTime() < new Date(row.createdAt).getTime()) throw new AppError('calledAt is before the request was made', 400);
    const contact = resolveCallbackContact(row, input.contactId);
    const attempt: CallbackAttempt = {
      recordedBy: input.actor.id,
      recordedAt: new Date().toISOString(),
      calledAt: calledAt.toISOString(),
      contactId: contact.id,
      contactName,
      phoneMasked: maskPhone(contact.value),
      outcome,
      notes,
    };
    const update: Record<string, unknown> = { callbackAttempts: [...row.callbackAttempts, attempt] };
    if (outcome === 'confirmed') {
      update.callbackVerifiedBy = input.actor.id;
      update.callbackVerifiedAt = new Date();
      update.status = 'pending_approval';
    } else if (outcome === 'denied') {
      update.status = 'rejected';
      update.decidedBy = input.actor.id;
      update.decidedAt = new Date();
      update.rejectionReason = 'Investor did not confirm the change on callback';
    }
    await row.update(update, { transaction: t });
    if (outcome === 'denied') {
      await InvestorBankAccount.update({ status: 'rejected' }, { where: { id: row.newBankAccountId, status: 'pending_verification' }, transaction: t });
      logger.warn('Wire change denied on callback: possible fraud attempt', { wireChangeRequestId: row.id, investorEntityId: row.investorEntityId });
      const account = await InvestorBankAccount.findByPk(row.newBankAccountId, { transaction: t });
      await notify('rejected', row, account, input.actor.id, t);
    }
    return row;
  });

  if (outcome === 'confirmed') {
    // The callback recorder is the maker, so approvalService forbids them from approving.
    await submitForApproval(request, input.actor);
  }
  return getWireChange(request.id);
}

export async function resubmitForApproval(actor: Actor, requestId: number) {
  const request = await WireChangeRequest.findByPk(requestId);
  if (!request) throw new AppError('Wire change request not found', 404);
  await syncWithApproval(request);
  if (request.status === 'pending_approval') throw new AppError('An approval request is already pending', 409);
  assertCanResubmit(request, actor);
  await submitForApproval(request, actor);
  return getWireChange(request.id);
}

export async function rejectWireChange(actor: Actor, requestId: number, reason: unknown) {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (text.length < 3) throw new AppError('reason is required', 400);
  const request = await sequelize.transaction(async (t) => {
    const row = await WireChangeRequest.findByPk(requestId, { transaction: t, lock: Transaction.LOCK.UPDATE });
    if (!row) throw new AppError('Wire change request not found', 404);
    if (!OPEN_WIRE_CHANGE_STATUSES.includes(row.status)) throw new AppError(`Request is already ${row.status}`, 409);
    await row.update({ status: 'rejected', decidedBy: actor.id, decidedAt: new Date(), rejectionReason: text.slice(0, 1000) }, { transaction: t });
    await InvestorBankAccount.update({ status: 'rejected' }, { where: { id: row.newBankAccountId, status: 'pending_verification' }, transaction: t });
    const account = await InvestorBankAccount.findByPk(row.newBankAccountId, { transaction: t });
    await notify('rejected', row, account, actor.id, t);
    return row;
  });
  if (request.approvalRequestId) {
    // Withdraw the parked approval; the executor would refuse a rejected request anyway.
    try {
      await approvalService.cancel(request.approvalRequestId, { id: actor.id, role: actor.role }, `Wire change rejected: ${text}`);
    } catch (error) {
      logger.info('Parked wire-change approval not cancelled', { approvalRequestId: request.approvalRequestId, error: (error as Error).message });
    }
  }
  return getWireChange(request.id);
}

/** Approval executor: activates the verified account, supersedes the old one, starts cooling-off. */
export async function executeWireChange(approval: ExecutableRequest, ctx: ExecutionContext) {
  const transaction = ctx.transaction as Transaction;
  const payload = approval.payload as Record<string, unknown>;
  const request = await WireChangeRequest.findByPk(Number(payload.wireChangeRequestId), { transaction, lock: Transaction.LOCK.UPDATE });
  if (!request) throw new Error('Wire change request not found');
  if (request.status !== 'pending_approval') throw new Error(`Wire change request is ${request.status}, not awaiting approval`);
  if (ctx.approvalRequestId === null || request.approvalRequestId !== ctx.approvalRequestId) {
    throw new Error('This approval does not belong to the current approval round of the wire change');
  }
  if (Number(payload.newBankAccountId) !== request.newBankAccountId || Number(payload.investorEntityId) !== request.investorEntityId) {
    throw new Error('Wire change changed since approval was requested');
  }
  assertApproversIndependent(request, ctx.approverIds);

  const account = await InvestorBankAccount.findByPk(request.newBankAccountId, { transaction, lock: Transaction.LOCK.UPDATE });
  if (!account || account.status !== 'pending_verification') throw new Error('The new bank account is no longer awaiting verification');
  const now = new Date();
  const previous = await InvestorBankAccount.findAll({
    where: { investorEntityId: request.investorEntityId, currency: request.currency, status: 'active' },
    transaction,
    lock: Transaction.LOCK.UPDATE,
  });
  for (const old of previous) {
    await old.update({ status: 'superseded', supersededAt: now, supersededById: account.id }, { transaction });
  }
  const lastCallback = [...request.callbackAttempts].reverse().find((a) => a.outcome === 'confirmed');
  await account.update({
    status: 'active',
    activatedAt: now,
    effectiveFrom: now,
    verification: {
      wireChangeRequestId: request.id,
      requestedBy: request.requestedBy,
      callbackRecordedBy: request.callbackVerifiedBy ?? undefined,
      callbackAt: lastCallback?.calledAt,
      callbackContactName: lastCallback?.contactName,
      callbackPhoneMasked: lastCallback?.phoneMasked,
      approvalRequestId: ctx.approvalRequestId,
      approverIds: ctx.approverIds,
    },
  }, { transaction });
  await request.update({ status: 'activated', activatedAt: now, decidedBy: ctx.actor.id, decidedAt: now, approvalError: null }, { transaction });
  await notify('activated', request, account, ctx.actor.id, transaction);
  const until = coolingOffUntil(now);
  return {
    wireChangeRequestId: request.id,
    bankAccountId: account.id,
    supersededAccountIds: previous.map((p) => p.id),
    coolingOffUntil: until ? until.toISOString() : null,
  };
}

let registered = false;
export function registerWireChangeExecutor(): void {
  if (registered) return;
  approvalService.registerExecutor(WIRE_CHANGE_ACTION, executeWireChange);
  registered = true;
}
