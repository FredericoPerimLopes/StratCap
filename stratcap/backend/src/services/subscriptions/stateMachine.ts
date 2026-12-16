import { StatusHistoryEntry, SubscriptionStatus, SUBSCRIPTION_STATUSES } from '../../models/SubscriptionApplication';
import { LIFECYCLES } from '../../models/lifecycles';
import { IllegalTransitionError } from '../../utils/stateMachine';

export { SUBSCRIPTION_STATUSES, IllegalTransitionError };
export type { SubscriptionStatus };

const machine = LIFECYCLES.SubscriptionApplication;

/** Legal transitions, declared in models/lifecycles.ts. Everything not listed is refused. */
export const TRANSITIONS = machine.transitions;

export const TERMINAL_STATUSES = machine.terminal;

/** States in which the investor may edit the application data. */
export const LP_EDITABLE_STATUSES: readonly SubscriptionStatus[] = ['invited', 'draft', 'changes_requested'];

export const canTransition = machine.can;

export const assertTransition = machine.assert;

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
