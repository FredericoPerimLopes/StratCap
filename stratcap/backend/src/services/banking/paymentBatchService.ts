import crypto from 'crypto';
import { Decimal } from 'decimal.js';
import { Op, Transaction, UniqueConstraintError } from 'sequelize';
import sequelize from '../../db/database';
import { AppError } from '../../middleware/errorHandler';
import ApprovalRequest from '../../models/ApprovalRequest';
import InvestorBankAccount from '../../models/InvestorBankAccount';
import PaymentBatch, { PAYMENT_FILE_FORMATS, PaymentBatchAttributes, PaymentFileFormat } from '../../models/PaymentBatch';
import PaymentInstruction from '../../models/PaymentInstruction';
import WireChangeRequest, { OPEN_WIRE_CHANGE_STATUSES } from '../../models/WireChangeRequest';
import logger from '../../utils/logger';
import { approvalService } from '../governance';
import type { ExecutableRequest, ExecutionContext } from '../governance';
import { coolingOffHours, decryptBankDetails, encryptJson, isInCoolingOff } from './bankDetails';
import { classifyPayables, Payable } from './classification';
import { getProfile, profileGaps, profileSecrets } from './fundBankProfileService';
import { adHocPayables, AdHocItem, capitalActivityPayables, PayableSet, waterfallPayables } from './payables';
import { generatePaymentFile, InstructionSnapshot, storePaymentFile } from './paymentFile';
import type { Actor } from './wireChangeRules';

export const PAYMENT_RELEASE_ACTION = 'payment_batch_release';

export class BankingError extends AppError {
  constructor(message: string, statusCode: number, public details: Record<string, unknown> = {}) {
    super(message, statusCode);
  }
}

export interface BatchRequest {
  sourceType: unknown;
  sourceId?: unknown;
  fundId?: unknown;
  currency?: unknown;
  items?: AdHocItem[];
  format: unknown;
  requestedExecutionDate?: unknown;
  description?: unknown;
  /** Pay accounts whose previous payment was returned anyway; needs overrideReason. */
  includePreviouslyReturned?: unknown;
  overrideReason?: unknown;
}

const positiveInt = (v: unknown, label: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new AppError(`Valid ${label} is required`, 400);
  return n;
};

const todayUtc = (): string => new Date().toISOString().slice(0, 10);

function parseRequest(body: BatchRequest) {
  const format = String(body.format ?? '') as PaymentFileFormat;
  if (!(PAYMENT_FILE_FORMATS as readonly string[]).includes(format)) throw new AppError(`format must be one of ${PAYMENT_FILE_FORMATS.join(', ')}`, 400);
  const date = body.requestedExecutionDate ? String(body.requestedExecutionDate) : todayUtc();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new AppError('requestedExecutionDate must be YYYY-MM-DD', 400);
  if (date < todayUtc()) throw new AppError('requestedExecutionDate cannot be in the past', 400);
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 140) : null;
  const allowPreviouslyReturned = body.includePreviouslyReturned === true;
  const overrideReason = typeof body.overrideReason === 'string' ? body.overrideReason.trim().slice(0, 500) : '';
  if (allowPreviouslyReturned && overrideReason.length < 10) {
    throw new AppError('overrideReason (at least 10 characters) is required to include payables whose previous payment was returned', 400);
  }
  return { format, date, description, allowPreviouslyReturned, overrideReason };
}

async function loadPayables(body: BatchRequest): Promise<PayableSet> {
  switch (body.sourceType) {
    case 'capital_activity':
      return capitalActivityPayables(positiveInt(body.sourceId, 'sourceId'));
    case 'waterfall_calculation':
      return waterfallPayables(positiveInt(body.sourceId, 'sourceId'));
    case 'ad_hoc': {
      const currency = String(body.currency ?? '').toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) throw new AppError('currency is required for ad-hoc batches', 400);
      return adHocPayables(positiveInt(body.fundId, 'fundId'), currency, body.items ?? []);
    }
    default:
      throw new AppError('sourceType must be capital_activity, waterfall_calculation or ad_hoc', 400);
  }
}

/** Active accounts that an earlier payment bounced off; a new verified account gets a new id. */
async function returnedAccountsOf(accountIds: number[], transaction?: Transaction): Promise<Map<number, string>> {
  if (!accountIds.length) return new Map();
  const rows = await PaymentInstruction.findAll({
    where: { bankAccountId: accountIds, status: 'returned' },
    attributes: ['bankAccountId', 'endToEndId', 'returnReasonCode', 'returnReason', 'returnedAt'],
    order: [['returnedAt', 'DESC']],
    transaction,
  });
  const out = new Map<number, string>();
  for (const r of rows) {
    if (r.bankAccountId == null || out.has(r.bankAccountId)) continue;
    const when = r.returnedAt ? ` on ${new Date(r.returnedAt).toISOString().slice(0, 10)}` : '';
    out.set(r.bankAccountId, `${r.endToEndId}${when}${r.returnReasonCode ? `, ${r.returnReasonCode}` : ''}`);
  }
  return out;
}

async function classify(set: PayableSet, format: PaymentFileFormat, transaction?: Transaction, allowPreviouslyReturned = false) {
  const investorIds = [...new Set(set.payables.map((p) => p.investorEntityId))];
  const keys = set.payables.map((p) => p.sourceKey);
  const [claims, accounts, openChanges] = await Promise.all([
    PaymentInstruction.findAll({ where: { sourceKey: keys, claimActive: true }, attributes: ['sourceKey', 'batchId'], transaction }),
    InvestorBankAccount.findAll({ where: { investorEntityId: investorIds, status: 'active' }, transaction }),
    WireChangeRequest.findAll({
      where: { investorEntityId: investorIds, status: { [Op.in]: OPEN_WIRE_CHANGE_STATUSES } },
      attributes: ['investorEntityId', 'currency'],
      transaction,
    }),
  ]);
  const returnedAccounts = await returnedAccountsOf(accounts.map((a) => a.id), transaction);
  return classifyPayables({
    returnedAccounts,
    allowPreviouslyReturned,
    payables: set.payables,
    activeAccounts: accounts.map((a) => ({ id: a.id, investorEntityId: a.investorEntityId, currency: a.currency, paymentRail: a.paymentRail, status: a.status, activatedAt: a.activatedAt ?? null })),
    format,
    currency: set.currency,
    liveClaims: new Map(claims.map((c) => [c.sourceKey, c.batchId])),
    pendingWireChanges: new Set(openChanges.map((c) => `${c.investorEntityId}:${c.currency}`)),
    now: new Date(),
    coolingOffHours: coolingOffHours(),
  });
}

export async function previewBatch(body: BatchRequest) {
  const { format, allowPreviouslyReturned } = parseRequest(body);
  const set = await loadPayables(body);
  if (format === 'nacha' && set.currency !== 'USD') throw new AppError('NACHA files carry USD only', 400);
  const { included, exceptions, overriddenReturns } = await classify(set, format, undefined, allowPreviouslyReturned);
  const total = included.reduce((s, i) => s.plus(i.payable.amount), new Decimal(0));
  return {
    fundId: set.fundId,
    currency: set.currency,
    label: set.label,
    format,
    totalAmount: total.toFixed(2),
    included: included.map((i) => ({
      investorEntityId: i.payable.investorEntityId,
      investorName: i.payable.investorName,
      amount: i.payable.amount,
      bankAccountId: i.account.id,
      paymentRail: i.account.paymentRail,
      ...(overriddenReturns.includes(i) ? { previousPaymentReturned: true } : {}),
    })),
    exceptions,
  };
}

const newReference = (): string => `PB${new Date().toISOString().slice(2, 10).replace(/-/g, '')}${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
const newEndToEndId = (): string => `SC${crypto.randomBytes(15).toString('hex').toUpperCase()}`;

export async function createBatch(actor: Actor, body: BatchRequest) {
  const { format, date, description, allowPreviouslyReturned, overrideReason } = parseRequest(body);
  const set = await loadPayables(body);
  if (format === 'nacha' && set.currency !== 'USD') throw new AppError('NACHA files carry USD only', 400);
  try {
    return await sequelize.transaction(async (t) => {
      const { included, exceptions, overriddenReturns } = await classify(set, format, t, allowPreviouslyReturned);
      if (!included.length) {
        const claimed = exceptions.filter((e) => e.reason === 'already_in_batch');
        if (claimed.length) {
          const batches = [...new Set(claimed.map((e) => e.existingBatchId))].join(', ');
          throw new BankingError(
            `${set.label}: ${claimed.length} payable(s) are already in live payment batch ${batches} and cannot be paid twice; nothing else is payable`,
            409,
            { exceptions },
          );
        }
        throw new BankingError(`Nothing in ${set.label} can be paid yet; see exceptions`, 422, { exceptions });
      }
      const total = included.reduce((s, i) => s.plus(i.payable.amount), new Decimal(0));
      const accounts = await InvestorBankAccount.findAll({ where: { id: included.map((i) => i.account.id) }, transaction: t });
      const accountMap = new Map(accounts.map((a) => [a.id, a]));
      const batch = await PaymentBatch.create({
        fundId: set.fundId,
        reference: newReference(),
        sourceType: body.sourceType as PaymentBatch['sourceType'],
        sourceId: body.sourceType === 'ad_hoc' ? null : Number(body.sourceId),
        format,
        currency: set.currency,
        status: 'draft',
        totalAmount: total.toFixed(2),
        instructionCount: included.length,
        exceptions,
        requestedExecutionDate: date,
        description: description || set.label,
        createdBy: actor.id,
        ...(overriddenReturns.length ? {
          metadata: {
            returnedOverride: {
              by: actor.id,
              at: new Date().toISOString(),
              reason: overrideReason,
              investorEntityIds: overriddenReturns.map((o) => o.payable.investorEntityId),
              bankAccountIds: overriddenReturns.map((o) => o.account.id),
            },
          },
        } : {}),
      }, { transaction: t });
      for (const { payable, account } of included) {
        const acct = accountMap.get(account.id)!;
        await PaymentInstruction.create({
          batchId: batch.id,
          fundId: set.fundId,
          investorEntityId: payable.investorEntityId,
          amount: new Decimal(payable.amount).toFixed(2),
          currency: set.currency,
          endToEndId: newEndToEndId(),
          status: 'pending',
          bankAccountId: account.id,
          sourceType: payable.sourceType,
          sourceId: payable.sourceId,
          sourceKey: payable.sourceKey,
          claimActive: true,
          sourceRefs: payable.sourceRefs,
          creditorName: acct.accountHolderName,
          paymentRail: acct.paymentRail,
          accountMasked: acct.accountLast4 ? `****${acct.accountLast4}` : acct.ibanLast4 ? `****${acct.ibanLast4}` : null,
          remittanceInfo: payable.remittanceInfo.slice(0, 140),
          metadata: { investorName: payable.investorName, investorType: payable.investorType ?? null, investorCountry: payable.investorCountry ?? null },
        }, { transaction: t });
      }
      return batch.id;
    }).then((id) => getBatch(id));
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      throw new AppError('One of these payables was just put into another payment batch; it cannot be paid twice', 409);
    }
    throw error;
  }
}

/** Mirror approval decisions taken in the generic inbox back onto the batch. */
export async function syncBatchApproval(batch: PaymentBatch): Promise<PaymentBatch> {
  if (batch.status !== 'pending_approval' || !batch.approvalRequestId) return batch;
  const approval = await ApprovalRequest.findByPk(batch.approvalRequestId);
  if (!approval || ['pending', 'approved', 'executed'].includes(approval.status)) return batch;
  const reason = approval.status === 'rejected'
    ? `Release rejected: ${[...(approval.decisions || [])].reverse().find((d) => d.decision === 'rejected')?.comment || 'no comment'}`
    : approval.executionError || `Approval request ${approval.status}`;
  await batch.update({ status: 'draft', lastApprovalError: reason });
  return batch;
}

export async function getBatch(id: number) {
  const batch = await PaymentBatch.findByPk(id);
  if (!batch) throw new AppError('Payment batch not found', 404);
  await syncBatchApproval(batch);
  const instructions = await PaymentInstruction.findAll({ where: { batchId: id }, order: [['id', 'ASC']] });
  const json = batch.toJSON() as unknown as Omit<PaymentBatchAttributes, 'fileStorageKey' | 'fileStorageDriver'>;
  return { ...json, hasFile: Boolean(batch.fileStorageKey), instructions: instructions.map((i) => i.toJSON()) };
}

export async function listBatches(filter: { fundId?: number; status?: string }) {
  const where: Record<string, unknown> = {};
  if (filter.fundId) where.fundId = filter.fundId;
  if (filter.status) where.status = filter.status;
  const rows = await PaymentBatch.findAll({ where, order: [['id', 'DESC']], limit: 500 });
  for (const row of rows) await syncBatchApproval(row);
  return rows.map((r) => ({ ...r.toJSON(), hasFile: Boolean(r.fileStorageKey) }));
}

/** Every account in the batch must still be the active, verified one, out of cooling-off, with no change in flight. */
async function assertAccountsCurrent(instructions: PaymentInstruction[], transaction?: Transaction) {
  const accounts = await InvestorBankAccount.findAll({
    where: { id: instructions.map((i) => i.bankAccountId) },
    transaction,
    lock: transaction ? Transaction.LOCK.UPDATE : undefined,
  });
  const map = new Map(accounts.map((a) => [a.id, a]));
  const open = await WireChangeRequest.findAll({
    where: { investorEntityId: instructions.map((i) => i.investorEntityId), status: { [Op.in]: OPEN_WIRE_CHANGE_STATUSES } },
    attributes: ['id', 'investorEntityId', 'currency'],
    transaction,
  });
  const problems: string[] = [];
  for (const ins of instructions) {
    const account = map.get(ins.bankAccountId);
    const who = `${(ins.metadata as any)?.investorName ?? `investor ${ins.investorEntityId}`} (instruction ${ins.id})`;
    if (!account || account.status !== 'active') {
      problems.push(`${who}: bank account ${ins.bankAccountId} is ${account?.status ?? 'missing'} - it was changed after the batch was drafted`);
    } else if (isInCoolingOff(account.activatedAt)) {
      problems.push(`${who}: bank account ${account.id} is in its cooling-off period`);
    } else if (open.some((o) => o.investorEntityId === ins.investorEntityId && o.currency === ins.currency)) {
      problems.push(`${who}: a wire change is in progress`);
    }
  }
  if (problems.length) {
    throw new BankingError(`Payment batch cannot be released: ${problems.join('; ')}. Cancel the batch and build a new one.`, 409, { problems });
  }
  return map;
}

export async function submitBatch(actor: Actor, batchId: number) {
  const batch = await PaymentBatch.findByPk(batchId);
  if (!batch) throw new AppError('Payment batch not found', 404);
  await syncBatchApproval(batch);
  if (batch.status !== 'draft') throw new AppError(`Only draft batches can be submitted (status ${batch.status})`, 409);
  const instructions = await PaymentInstruction.findAll({ where: { batchId, status: 'pending' }, order: [['id', 'ASC']] });
  if (!instructions.length) throw new AppError('The batch has no payable instructions', 409);
  await assertAccountsCurrent(instructions);
  const gaps = profileGaps(await getProfile(batch.fundId), batch.format);
  if (gaps.length) throw new BankingError(`Fund bank profile is incomplete for ${batch.format}: ${gaps.join(', ')}`, 409, { gaps });

  const outcome = await approvalService.submitOrExecute({
    actionType: PAYMENT_RELEASE_ACTION,
    entityType: 'payment_batch',
    entityId: batch.id,
    fundId: batch.fundId,
    amount: batch.totalAmount,
    summary: `Release ${batch.format.toUpperCase()} payment batch ${batch.reference}: ${instructions.length} payments, ${batch.currency} ${batch.totalAmount}`,
    payload: {
      paymentBatchId: batch.id,
      reference: batch.reference,
      fundId: batch.fundId,
      format: batch.format,
      currency: batch.currency,
      totalAmount: new Decimal(batch.totalAmount).toFixed(2),
      requestedExecutionDate: String(batch.requestedExecutionDate),
      createdBy: batch.createdBy,
      exceptionCount: (batch.exceptions || []).length,
      instructions: instructions.map((i) => ({
        id: i.id,
        investorEntityId: i.investorEntityId,
        creditor: i.creditorName,
        amount: new Decimal(i.amount).toFixed(2),
        bankAccountId: i.bankAccountId,
        accountMasked: i.accountMasked,
        paymentRail: i.paymentRail,
      })),
    },
    maker: { id: actor.id, role: actor.role },
  });
  if (!outcome.executed) {
    await batch.update({
      status: 'pending_approval',
      approvalRequestId: outcome.request.id,
      submittedBy: actor.id,
      submittedAt: new Date(),
      lastApprovalError: null,
    });
  }
  return getBatch(batch.id);
}

/** Approval executor: re-verify, snapshot account details, generate + store + hash the file. */
export async function executeRelease(approval: ExecutableRequest, ctx: ExecutionContext) {
  const transaction = ctx.transaction as Transaction;
  const payload = approval.payload as Record<string, any>;
  const batch = await PaymentBatch.findByPk(Number(payload.paymentBatchId), { transaction, lock: Transaction.LOCK.UPDATE });
  if (!batch) throw new Error('Payment batch not found');
  if (ctx.approvalRequestId === null || !ctx.approverIds.length) throw new Error('Releasing a payment batch always needs an approver');
  if (batch.status !== 'pending_approval' || batch.approvalRequestId !== ctx.approvalRequestId) {
    throw new Error(`Payment batch is ${batch.status} and not awaiting this approval`);
  }
  if (ctx.approverIds.includes(batch.createdBy)) throw new Error('The person who built the batch cannot approve its release');
  if (!new Decimal(batch.totalAmount).eq(new Decimal(payload.totalAmount))) throw new Error('Batch total changed since approval was requested');
  const instructions = await PaymentInstruction.findAll({ where: { batchId: batch.id, status: 'pending' }, order: [['id', 'ASC']], transaction, lock: Transaction.LOCK.UPDATE });
  const approved = (payload.instructions as Array<Record<string, any>>) ?? [];
  const same = approved.length === instructions.length && instructions.every((ins, idx) => {
    const a = approved[idx];
    return a && Number(a.id) === ins.id && Number(a.bankAccountId) === ins.bankAccountId && new Decimal(a.amount).eq(new Decimal(ins.amount));
  });
  if (!same) throw new Error('Batch instructions changed since approval was requested');

  const accounts = await assertAccountsCurrent(instructions, transaction);
  const profile = await getProfile(batch.fundId, transaction);
  const gaps = profileGaps(profile, batch.format);
  if (gaps.length) throw new Error(`Fund bank profile is incomplete: ${gaps.join(', ')}`);
  const takenAt = new Date();
  const items = instructions.map((instruction) => {
    const account = accounts.get(instruction.bankAccountId)!;
    const clear = decryptBankDetails(account);
    const meta = (instruction.metadata ?? {}) as Record<string, any>;
    const snapshot: InstructionSnapshot = {
      bankAccountId: account.id,
      accountHolderName: account.accountHolderName,
      bankName: account.bankName,
      bankCountry: account.bankCountry,
      paymentRail: account.paymentRail,
      accountType: account.accountType ?? null,
      accountNumber: clear.accountNumber,
      routingNumber: clear.routingNumber,
      iban: clear.iban,
      swiftBic: account.swiftBic ?? null,
      intermediaryBic: account.intermediaryBic ?? null,
      creditorCountry: meta.investorCountry ?? null,
      investorType: meta.investorType ?? null,
      takenAt: takenAt.toISOString(),
    };
    return { instruction, snapshot };
  });
  const file = generatePaymentFile(batch, profile!, profileSecrets(profile!), items, takenAt);
  const stored = await storePaymentFile(batch.fundId, batch.id, file);
  for (const { instruction, snapshot } of items) {
    await instruction.update({
      status: 'included',
      snapshotEncrypted: encryptJson(snapshot),
      snapshotTakenAt: takenAt,
      traceNumber: file.traceNumbers[String(instruction.id)] ?? null,
    }, { transaction });
  }
  await batch.update({
    status: 'released',
    releasedAt: takenAt,
    releasedBy: ctx.actor.id,
    fileStorageDriver: stored.driver,
    fileStorageKey: stored.key,
    fileName: file.fileName,
    fileSha256: file.sha256,
    fileSize: stored.size,
    fileContentType: file.contentType,
    lastApprovalError: null,
    metadata: { ...(batch.metadata ?? {}), file: file.summary, approval: { approvalRequestId: ctx.approvalRequestId, approverIds: ctx.approverIds, makerId: ctx.makerId } },
  }, { transaction });
  return { paymentBatchId: batch.id, fileName: file.fileName, fileSha256: file.sha256, totalAmount: file.totalAmount, summary: file.summary };
}

export async function markBatchSent(actor: Actor, batchId: number) {
  await sequelize.transaction(async (t) => {
    const batch = await PaymentBatch.findByPk(batchId, { transaction: t, lock: Transaction.LOCK.UPDATE });
    if (!batch) throw new AppError('Payment batch not found', 404);
    if (batch.status !== 'released') throw new AppError(`Only released batches can be marked sent (status ${batch.status})`, 409);
    await batch.update({ status: 'sent', sentAt: new Date(), sentBy: actor.id }, { transaction: t });
    await PaymentInstruction.update({ status: 'sent' }, { where: { batchId, status: 'included' }, transaction: t });
  });
  return getBatch(batchId);
}

export async function cancelBatch(actor: Actor, batchId: number, reason: unknown) {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (text.length < 3) throw new AppError('reason is required', 400);
  const batch = await sequelize.transaction(async (t) => {
    const row = await PaymentBatch.findByPk(batchId, { transaction: t, lock: Transaction.LOCK.UPDATE });
    if (!row) throw new AppError('Payment batch not found', 404);
    if (!['draft', 'pending_approval', 'released'].includes(row.status)) {
      throw new AppError(`A ${row.status} batch cannot be cancelled; returns are handled per instruction`, 409);
    }
    await row.update({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: actor.id, cancelReason: text.slice(0, 500) }, { transaction: t });
    // Releases the claims: the payables can go into a new batch under a new approval.
    await PaymentInstruction.update({ status: 'cancelled', claimActive: false }, { where: { batchId }, transaction: t });
    return row;
  });
  if (batch.approvalRequestId) {
    try {
      await approvalService.cancel(batch.approvalRequestId, { id: actor.id, role: actor.role }, `Batch cancelled: ${text}`);
    } catch (error) {
      logger.info('Parked batch approval not cancelled', { approvalRequestId: batch.approvalRequestId, error: (error as Error).message });
    }
  }
  return getBatch(batchId);
}

export type { Payable };

let registered = false;
export function registerPaymentReleaseExecutor(): void {
  if (registered) return;
  approvalService.registerExecutor(PAYMENT_RELEASE_ACTION, executeRelease);
  registered = true;
}
