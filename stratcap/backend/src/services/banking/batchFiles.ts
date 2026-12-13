import { AppError } from '../../middleware/errorHandler';
import AuditLog from '../../models/AuditLog';
import PaymentBatch from '../../models/PaymentBatch';
import { approvalService } from '../governance';
import { getStorageFor } from '../storage';
import { sha256 } from './paymentFile';
import type { Actor } from './wireChangeRules';
import { PAYMENT_RELEASE_ACTION } from './paymentBatchService';

/** Seconds a bank-file download link stays valid (BANK_FILE_URL_TTL_SECONDS, default 120, max 900). */
export function bankFileUrlTtl(): number {
  const n = Number(process.env.BANK_FILE_URL_TTL_SECONDS);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 900) : 120;
}

/** Bank files go only to the roles that may release payments (the policy's approver roles). */
export async function assertMayDownload(actor: Actor): Promise<void> {
  const policy = await approvalService.resolvePolicy(PAYMENT_RELEASE_ACTION);
  const roles = policy?.approverRoles?.length ? policy.approverRoles : ['admin', 'manager'];
  if (!roles.includes(actor.role)) throw new AppError('Only users who can release payments may download bank files', 403);
}

async function loadFileBatch(batchId: number): Promise<PaymentBatch> {
  const batch = await PaymentBatch.findByPk(batchId);
  if (!batch) throw new AppError('Payment batch not found', 404);
  if (!batch.fileStorageKey || !batch.fileSha256) throw new AppError('No bank file has been generated for this batch', 404);
  if (batch.status === 'cancelled') throw new AppError('The batch was cancelled; its file must not be sent', 409);
  return batch;
}

interface RequestMeta {
  ipAddress?: string;
  userAgent?: string;
}

async function auditDownload(actor: Actor, batch: PaymentBatch, via: string, meta: RequestMeta, extra: Record<string, unknown> = {}) {
  await AuditLog.createAuditEntry('payment_batch', batch.id, 'export', actor.id, {
    fundId: batch.fundId,
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    description: `Bank file ${batch.fileName} downloaded (${via})`,
    metadata: { paymentBatchId: batch.id, reference: batch.reference, fileSha256: batch.fileSha256, via, ...extra },
  });
}

export async function issueFileUrl(actor: Actor, batchId: number, meta: RequestMeta) {
  await assertMayDownload(actor);
  const batch = await loadFileBatch(batchId);
  const signed = await getStorageFor(batch.fileStorageDriver).getSignedDownloadUrl(batch.fileStorageKey!, {
    expiresInSeconds: bankFileUrlTtl(),
    downloadFilename: batch.fileName ?? `${batch.reference}.txt`,
    contentType: batch.fileContentType ?? 'application/octet-stream',
  });
  await auditDownload(actor, batch, 'signed_url', meta, { expiresAt: signed.expiresAt.toISOString() });
  return { url: signed.url, expiresAt: signed.expiresAt, fileName: batch.fileName, fileSha256: batch.fileSha256 };
}

/** Direct download; refuses to hand out bytes that no longer match the hash recorded at release. */
export async function readFile(actor: Actor, batchId: number, meta: RequestMeta) {
  await assertMayDownload(actor);
  const batch = await loadFileBatch(batchId);
  const content = await getStorageFor(batch.fileStorageDriver).getBuffer(batch.fileStorageKey!);
  if (sha256(content) !== batch.fileSha256) {
    throw new AppError('Stored bank file does not match the hash recorded at release; do not send it', 409);
  }
  await auditDownload(actor, batch, 'direct', meta);
  return { content, fileName: batch.fileName ?? `${batch.reference}.txt`, contentType: batch.fileContentType ?? 'application/octet-stream', sha256: batch.fileSha256! };
}
