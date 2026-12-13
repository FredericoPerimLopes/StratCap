import { ApprovalService } from './approvalService';
import { registerBuiltInExecutors } from './builtInActions';
import { sequelizeApprovalStore } from './sequelizeStore';

/** Process-wide maker-checker service; see approvalService.ts for the contract and an example. */
export const approvalService = new ApprovalService(sequelizeApprovalStore);
registerBuiltInExecutors(approvalService);

export { ApprovalService, policyRequiresApproval, policyKeyFor } from './approvalService';
export type { DecisionOutcome } from './approvalService';
export * from './types';
export { appendAuditEntry, verifyAuditChain, computeAuditHash, GENESIS_HASH } from './auditChain';
export { hashPayload, maskSensitive, redactSensitive, canonicalJson } from './canonical';
