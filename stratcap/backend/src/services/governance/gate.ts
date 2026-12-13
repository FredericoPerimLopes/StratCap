import { Response } from 'express';
import type { AuthRequest } from '../../middleware/auth';
import logger from '../../utils/logger';
import { approvalService } from './index';
import { policyRequiresApproval } from './approvalService';
import type { GateInput } from './builtInActions';
import { ApprovalError } from './types';

/**
 * Drop-in maker-checker gate for an existing endpoint that keeps its own execution code:
 *
 *   if (await holdForApproval(req, res, 'journal_entry_post', () => journalEntryInput(id, 'post'))) return;
 *
 * Returns false (endpoint continues exactly as before) when the policy is off, the amount is
 * under the threshold, there is no signed-in user, or `build` returns null. Otherwise it records
 * a pending request, answers 202 `{ approvalRequired: true, approvalRequestId }` and returns true.
 * If the policy cannot be read the action is refused (503) rather than run unchecked.
 */
export async function holdForApproval(
  req: AuthRequest,
  res: Response,
  actionType: string | null,
  build: () => GateInput | null | Promise<GateInput | null>,
): Promise<boolean> {
  const user = req.user;
  if (!actionType || !user?.id) return false;
  try {
    const policy = await approvalService.resolvePolicy(actionType);
    if (!policy || !policy.enabled) return false;
    const input = await build();
    if (!input || !policyRequiresApproval(policy, input.amount ?? null)) return false;
    const request = await approvalService.createPendingRequest({ ...input, maker: { id: user.id, role: user.role } }, policy);
    res.status(202).json({
      success: true,
      approvalRequired: true,
      approvalRequestId: request.id,
      status: request.status,
      message: 'Submitted for approval; a second authorised user must approve before it takes effect',
    });
    return true;
  } catch (error) {
    if (error instanceof ApprovalError) {
      res.status(error.statusCode).json({ success: false, error: error.message, ...error.details });
      return true;
    }
    logger.error('Approval gate failed; refusing the action', {
      actionType,
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(503).json({ success: false, error: 'Approval policy check failed; the action was not performed' });
    return true;
  }
}
