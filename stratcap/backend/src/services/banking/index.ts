import { registerPaymentReleaseExecutor } from './paymentBatchService';
import { registerWireChangeExecutor } from './wireChangeService';

/** Register the approval executors once, at import, so the approvals inbox can execute them. */
registerWireChangeExecutor();
registerPaymentReleaseExecutor();

export * as wireChanges from './wireChangeService';
export * as paymentBatches from './paymentBatchService';
export * as fundBankProfiles from './fundBankProfileService';
export * as batchFiles from './batchFiles';
export { markInstructionSettled, markInstructionReturned } from './paymentSettlement';
