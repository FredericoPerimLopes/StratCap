import { StatusHistoryEntry, SubscriptionStatus, SUBSCRIPTION_STATUSES } from '../../models/SubscriptionApplication';

export { SUBSCRIPTION_STATUSES };
export type { SubscriptionStatus };

/**
 * Legal transitions. Everything not listed is refused.
 *
 * invited → draft (LP opens it) | withdrawn | expired
 * draft → submitted | withdrawn | expired
 * submitted → under_review | withdrawn
 * under_review → changes_requested | approved | rejected
 * changes_requested → submitted | withdrawn | expired
 * approved → countersigned | changes_requested (GP reopens) | rejected | withdrawn
 * countersigned, rejected, withdrawn, expired: terminal.
 */
export const TRANSITIONS: Record<SubscriptionStatus, readonly SubscriptionStatus[]> = {
  invited: ['draft', 'withdrawn', 'expired'],
  draft: ['submitted', 'withdrawn', 'expired'],
  submitted: ['under_review', 'withdrawn'],
  under_review: ['changes_requested', 'approved', 'rejected'],
  changes_requested: ['submitted', 'withdrawn', 'expired'],
  approved: ['countersigned', 'changes_requested', 'rejected', 'withdrawn'],
  countersigned: [],
  rejected: [],
  withdrawn: [],
  expired: [],
};

export const TERMINAL_STATUSES: readonly SubscriptionStatus[] = ['countersigned', 'rejected', 'withdrawn', 'expired'];

/** States in which the investor may edit the application data. */
export const LP_EDITABLE_STATUSES: readonly SubscriptionStatus[] = ['invited', 'draft', 'changes_requested'];

export class IllegalTransitionError extends Error {
  readonly statusCode = 409;
  constructor(readonly from: SubscriptionStatus, readonly to: SubscriptionStatus) {
    super(`Cannot move a subscription from ${from} to ${to}`);
    this.name = 'IllegalTransitionError';
  }
}

export function canTransition(from: SubscriptionStatus, to: SubscriptionStatus): boolean {
  return (TRANSITIONS[from] || []).includes(to);
}

export function assertTransition(from: SubscriptionStatus, to: SubscriptionStatus): void {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to);
}

/** The new status history (input is not mutated). */
export function recordTransition(
  history: StatusHistoryEntry[] | null | undefined,
  from: SubscriptionStatus,
  to: SubscriptionStatus,
  by: number | null,
  comment?: string | null,
  at: Date = new Date(),
): StatusHistoryEntry[] {
  assertTransition(from, to);
  return [...(history || []), { from, to, by, at: at.toISOString(), comment: comment ?? null }];
}
