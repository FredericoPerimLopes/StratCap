import { AppError } from '../../middleware/errorHandler';
import type { CallbackOutcome, ContactOnFile, WireChangeStatus } from '../../models/WireChangeRequest';
import { CALLBACK_OUTCOMES } from '../../models/WireChangeRequest';

/**
 * Separation-of-duties rules for a change of wire instructions. Three distinct people must act:
 *
 *  1. the requester (the LP on the portal, or GP staff on the LP's behalf);
 *  2. a GP user who calls the LP back on a phone number that was on file before the request and
 *     records the outcome; this person may not be the requester (a rogue staff member cannot
 *     "verify" their own change) and becomes the maker of the approval request;
 *  3. an approver (four-eyes via approvalService), who may be neither the requester nor the
 *     callback recorder. approvalService already blocks maker == approver; the executor re-checks
 *     the requester.
 *
 * A compromised LP login therefore cannot redirect money (the callback goes to the real LP on a
 * number the attacker did not supply), and no single GP user can either.
 */

export const GP_ROLES = ['admin', 'manager', 'analyst'];
export const CALLBACK_ROLES = ['admin', 'manager', 'analyst'];

export interface WireChangeLike {
  id: number;
  status: WireChangeStatus;
  requestedBy: number;
  callbackVerifiedBy?: number | null;
  contactsOnFile: ContactOnFile[];
}

export interface Actor {
  id: number;
  role: string;
  investorEntityId?: number | null;
}

export function assertCanRecordCallback(request: WireChangeLike, actor: Actor): void {
  if (!CALLBACK_ROLES.includes(actor.role)) {
    throw new AppError('Only GP staff can record a callback verification', 403);
  }
  if (request.status !== 'pending_callback') {
    throw new AppError(`Callback can only be recorded while the request awaits callback (status ${request.status})`, 409);
  }
  if (request.requestedBy === actor.id) {
    throw new AppError('The person who submitted the change cannot also verify it by callback', 403);
  }
}

/** The number called must be a phone that was on file when the request was made. */
export function resolveCallbackContact(request: WireChangeLike, contactId: unknown): ContactOnFile {
  const id = typeof contactId === 'string' ? contactId : '';
  const contact = request.contactsOnFile.find((c) => c.id === id);
  if (!contact || contact.kind !== 'phone') {
    throw new AppError('contactId must be one of the phone numbers on file before the request (see contactsOnFile)', 400);
  }
  return contact;
}

export function parseCallbackOutcome(value: unknown): CallbackOutcome {
  if (typeof value === 'string' && (CALLBACK_OUTCOMES as readonly string[]).includes(value)) return value as CallbackOutcome;
  throw new AppError(`outcome must be one of ${CALLBACK_OUTCOMES.join(', ')}`, 400);
}

export function assertReadyForApproval(request: WireChangeLike): void {
  if (!['pending_approval', 'approval_failed'].includes(request.status)) {
    throw new AppError(`Request is ${request.status}; approval needs a successful callback first`, 409);
  }
  if (!request.callbackVerifiedBy) {
    throw new AppError('A successful callback verification must be recorded before approval', 409);
  }
}

/** Approvers must be independent of both the requester and the callback recorder. */
export function assertApproversIndependent(request: WireChangeLike, approverIds: number[]): void {
  if (!approverIds.length) {
    throw new AppError('A change of wire instructions always needs an independent approver', 403);
  }
  for (const approverId of approverIds) {
    if (approverId === request.requestedBy) {
      throw new AppError('The requester of a wire change cannot approve it', 403);
    }
    if (request.callbackVerifiedBy && approverId === request.callbackVerifiedBy) {
      throw new AppError('The person who recorded the callback cannot approve the wire change', 403);
    }
  }
}

/** Resubmitting a failed approval follows the callback rule: never the requester. */
export function assertCanResubmit(request: WireChangeLike, actor: Actor): void {
  if (!CALLBACK_ROLES.includes(actor.role)) throw new AppError('Only GP staff can resubmit for approval', 403);
  if (request.requestedBy === actor.id) throw new AppError('The requester cannot submit their own change for approval', 403);
  assertReadyForApproval(request);
}

/** LP users act only on their own investor entity. */
export function lpInvestorScope(actor: Actor, requested?: unknown): number {
  if (actor.role !== 'viewer') throw new AppError('LP endpoint', 403);
  if (!actor.investorEntityId) throw new AppError('Your login is not linked to an investor', 403);
  if (requested !== undefined && requested !== null && requested !== '' && Number(requested) !== Number(actor.investorEntityId)) {
    throw new AppError('You can only access your own bank instructions', 403);
  }
  return Number(actor.investorEntityId);
}

export const maskPhone = (phone: string): string => {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 4 ? `***-***-${digits.slice(-4)}` : '****';
};
