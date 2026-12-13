import { Op } from 'sequelize';
import { Readable } from 'stream';
import sequelize from '../../db/database';
import Fund from '../../models/Fund';
import DocumentModel from '../../models/Document';
import SubscriptionApplication, { ApplicationDocumentRef } from '../../models/SubscriptionApplication';
import { AppError } from '../../middleware/errorHandler';
import DocumentService from '../DocumentService';
import { getStorageFor } from '../storage';
import logger from '../../utils/logger';
import { Actor, loadScopedApplication, requireGpAction, requireLpOwner, scopeWhere } from './access';
import { checkCommitmentAmount, loadCapacityContext, parseAmount, resolveShareClass } from './amounts';
import { afterDataChange, expireIfDue, setDataSection, transition } from './common';
import { evaluateEligibility, fundInvestorRequirement } from './eligibility';
import { DOCUMENT_TYPES, isSection, SectionValidationError, taxFormFor, validateSection } from './sections';
import { encryptTaxId } from './sensitive';
import { LP_EDITABLE_STATUSES, SUBSCRIPTION_STATUSES } from './stateMachine';
import { applicationView, missingSections } from './view';

const documentService = new DocumentService();

function requireEditable(app: SubscriptionApplication): void {
  if (!(LP_EDITABLE_STATUSES as readonly string[]).includes(app.status)) {
    throw new AppError(`The application cannot be edited while ${app.status.replace('_', ' ')}`, 409);
  }
}

/** First LP edit of an invited application opens the draft. */
function openDraftIfInvited(app: SubscriptionApplication, actor: Actor): void {
  if (app.status === 'invited') transition(app, 'draft', actor.id, 'Investor started the application');
}

export async function listApplications(actor: Actor, filters: { status?: unknown; fundId?: unknown }) {
  const where: Record<string, any> = { ...(scopeWhere(actor) as object) };
  if (filters.status) {
    const statuses = String(filters.status).split(',').filter((s) => (SUBSCRIPTION_STATUSES as readonly string[]).includes(s));
    if (statuses.length) where.status = { [Op.in]: statuses };
  }
  if (filters.fundId) {
    const fundId = Number(filters.fundId);
    if (!Number.isInteger(fundId) || fundId <= 0) throw new AppError('fundId must be a positive integer', 400);
    where.fundId = fundId;
  }
  const rows = await SubscriptionApplication.findAll({ where, order: [['updatedAt', 'DESC'], ['id', 'DESC']], limit: 500 });
  for (const row of rows) await expireIfDue(row);
  return Promise.all(rows.map((row) => applicationView(row, actor)));
}

export async function getApplication(actor: Actor, id: number) {
  const app = await loadScopedApplication(actor, id);
  await expireIfDue(app);
  return applicationView(app, actor, { detail: true });
}

export async function saveSection(actor: Actor, id: number, section: string, payload: unknown) {
  if (!isSection(section)) throw new AppError(`Unknown section "${section}"`, 400);
  const saved = await sequelize.transaction(async (transaction) => {
    const app = await loadScopedApplication(actor, id, { transaction, lock: true });
    requireLpOwner(actor, app);
    if (await expireIfDue(app, transaction)) throw new AppError('The application has expired', 409);
    requireEditable(app);
    const data = app.data || {};
    const investorType = data.profile?.investorType;
    const value = validateSection(section, payload, { investorType });

    if (section === 'investment') {
      const ctx = await loadCapacityContext(app.fundId, value.investorClassId);
      const shareClass = resolveShareClass(value.investorClassId, ctx);
      const ctxForClass = shareClass.investorClassId && shareClass.investorClassId !== value.investorClassId
        ? await loadCapacityContext(app.fundId, shareClass.investorClassId)
        : ctx;
      const errors = [...(shareClass.error ? [shareClass.error] : []), ...checkCommitmentAmount(value.amount, ctxForClass)];
      if (errors.length) throw new SectionValidationError(section, errors);
      const amount = parseAmount(value.amount)!.toFixed(2);
      app.requestedAmount = amount;
      app.investorClassId = shareClass.investorClassId;
      app.currency = ctx.currency;
      setDataSection(app, 'investment', { amount, investorClassId: shareClass.investorClassId });
    } else if (section === 'eligibility') {
      const fund = await Fund.findByPk(app.fundId, { transaction });
      const result = evaluateEligibility(investorType, value, fundInvestorRequirement((fund as any)?.settings));
      if (!result.eligible) throw new SectionValidationError(section, result.errors);
      setDataSection(app, 'eligibility', { ...value, accredited: result.accredited, qualifiedPurchaser: result.qualifiedPurchaser });
    } else if (section === 'tax') {
      const { taxId, ...rest } = value;
      const previousUs = data.tax?.usPerson;
      if (taxId) {
        const enc = encryptTaxId(taxId);
        app.taxIdEncrypted = enc.encrypted;
        app.taxIdLast4 = enc.last4;
      } else if (previousUs !== undefined && previousUs !== rest.usPerson) {
        // A U.S. TIN is not a foreign TIN (and vice versa): switching residency drops the old one.
        app.taxIdEncrypted = null;
        app.taxIdLast4 = null;
      }
      setDataSection(app, 'tax', { ...rest, form: taxFormFor(rest.usPerson, investorType) });
    } else {
      setDataSection(app, section, value);
    }

    openDraftIfInvited(app, actor);
    app.updatedBy = actor.id;
    await afterDataChange(app, `Investor changed the ${section.replace('_', ' ')} section`, transaction);
    await app.save({ transaction });
    return app;
  });
  return applicationView(saved, actor, { detail: true });
}

export async function uploadApplicationDocument(
  actor: Actor,
  id: number,
  file: { buffer: Buffer; originalname: string } | undefined,
  docTypeRaw: unknown,
) {
  const docType = String(docTypeRaw || '');
  if (!(DOCUMENT_TYPES as readonly string[]).includes(docType)) {
    throw new AppError(`docType must be one of: ${DOCUMENT_TYPES.join(', ')}`, 400);
  }
  if (!file?.buffer) throw new AppError('Attach the file as multipart field "file"', 400);
  const pre = await loadScopedApplication(actor, id);
  requireLpOwner(actor, pre);
  requireEditable(pre);

  // Validates size, extension allowlist and magic bytes, then writes through the storage layer.
  const document = await documentService.uploadDocument({
    file: file.buffer,
    name: file.originalname,
    category: 'kyc',
    entityType: 'investor',
    entityId: pre.investorEntityId,
    uploadedBy: actor.id,
    accessLevel: 'confidential',
    tags: ['subscription', docType],
    metadata: { subscriptionApplicationId: pre.id, docType },
  });
  try {
    const saved = await sequelize.transaction(async (transaction) => {
      const app = await loadScopedApplication(actor, id, { transaction, lock: true });
      requireEditable(app);
      const ref: ApplicationDocumentRef = {
        documentId: document.id,
        docType,
        filename: document.originalName,
        size: document.size,
        checksum: document.checksum,
        uploadedBy: actor.id,
        uploadedAt: new Date().toISOString(),
      };
      app.documents = [...(app.documents || []), ref];
      openDraftIfInvited(app, actor);
      app.updatedBy = actor.id;
      await afterDataChange(app, 'Investor uploaded a document', transaction);
      await app.save({ transaction });
      return app;
    });
    return applicationView(saved, actor, { detail: true });
  } catch (err) {
    await documentService.deleteDocument(document.id, actor.id, 'subscription upload rolled back').catch(() => undefined);
    throw err;
  }
}

export async function removeApplicationDocument(actor: Actor, id: number, documentId: string) {
  const saved = await sequelize.transaction(async (transaction) => {
    const app = await loadScopedApplication(actor, id, { transaction, lock: true });
    requireLpOwner(actor, app);
    requireEditable(app);
    if (!(app.documents || []).some((d) => d.documentId === documentId)) throw new AppError('Document not found', 404);
    app.documents = (app.documents || []).filter((d) => d.documentId !== documentId);
    app.updatedBy = actor.id;
    await afterDataChange(app, 'Investor removed a document', transaction);
    await app.save({ transaction });
    return app;
  });
  await documentService.deleteDocument(documentId, actor.id, 'removed from subscription application')
    .catch((err) => logger.warn(`Subscription ${id}: archiving document ${documentId} failed: ${err.message}`));
  return applicationView(saved, actor, { detail: true });
}

/** Streams one of the application's KYC documents to anyone who may see the application. */
export async function openApplicationDocument(actor: Actor, id: number, documentId: string): Promise<{ stream: Readable; filename: string; mimeType: string }> {
  const app = await loadScopedApplication(actor, id);
  if (!(app.documents || []).some((d) => d.documentId === documentId)) throw new AppError('Document not found', 404);
  const row = await DocumentModel.findByPk(documentId);
  if (!row || !row.storageKey) throw new AppError('Document not found', 404);
  const stream = await getStorageFor(row.storageDriver as any).getStream(row.storageKey);
  return { stream, filename: row.originalName, mimeType: row.mimeType };
}

/** Full re-validation of every step against the current fund terms before the GP sees it. */
export async function submitApplication(actor: Actor, id: number) {
  const saved = await sequelize.transaction(async (transaction) => {
    const app = await loadScopedApplication(actor, id, { transaction, lock: true });
    requireLpOwner(actor, app);
    if (await expireIfDue(app, transaction)) throw new AppError('The application has expired', 409);
    if (!['draft', 'changes_requested'].includes(app.status)) {
      throw new AppError(`Cannot submit an application that is ${app.status.replace('_', ' ')}`, 409);
    }
    const missing = missingSections(app);
    const errors = Object.entries(missing).flatMap(([s, list]) => list.map((e) => `${s}: ${e}`));
    const data = app.data || {};
    const fund = await Fund.findByPk(app.fundId, { transaction });
    if (data.eligibility) {
      const result = evaluateEligibility(data.profile?.investorType, data.eligibility, fundInvestorRequirement((fund as any)?.settings));
      errors.push(...result.errors.map((e) => `eligibility: ${e}`));
    }
    if (data.investment) {
      const ctx = await loadCapacityContext(app.fundId, app.investorClassId);
      const shareClass = resolveShareClass(app.investorClassId, ctx);
      if (shareClass.error) errors.push(`investment: ${shareClass.error}`);
      errors.push(...checkCommitmentAmount(app.requestedAmount, ctx).map((e) => `investment: ${e}`));
    }
    if (errors.length) throw new SectionValidationError('submission', errors);
    transition(app, 'submitted', actor.id, app.status === 'changes_requested' ? 'Resubmitted after changes' : null);
    app.submittedAt = new Date();
    app.updatedBy = actor.id;
    await app.save({ transaction });
    return app;
  });
  return applicationView(saved, actor, { detail: true });
}

export async function withdrawApplication(actor: Actor, id: number, comment: unknown) {
  const saved = await sequelize.transaction(async (transaction) => {
    const app = await loadScopedApplication(actor, id, { transaction, lock: true });
    if (actor.isGp) requireGpAction(actor);
    else requireLpOwner(actor, app);
    transition(app, 'withdrawn', actor.id, comment ? String(comment).slice(0, 2000) : null);
    app.updatedBy = actor.id;
    await app.save({ transaction });
    return app;
  });
  return applicationView(saved, actor, { detail: true });
}
