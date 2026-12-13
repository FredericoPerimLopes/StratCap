import crypto from 'crypto';
import Joi from 'joi';
import sequelize from '../../db/database';
import DocumentModel from '../../models/Document';
import Fund from '../../models/Fund';
import InvestorEntity from '../../models/InvestorEntity';
import User from '../../models/User';
import SubscriptionApplication from '../../models/SubscriptionApplication';
import SubscriptionSignature from '../../models/SubscriptionSignature';
import { AppError } from '../../middleware/errorHandler';
import logger from '../../utils/logger';
import { checkLastXref, currentConsent, getSignatureProvider, SignatureEvidence, sha256Hex } from '../esign';
import { getStorage, getStorageFor } from '../storage';
import { Actor, loadScopedApplication, requireGpAction, requireLpOwner } from './access';
import { ensurePreparedAgreement } from './agreement';
import { ensureCommitmentForApplication } from './commitmentLink';
import { transition } from './common';
import { INVESTOR_TYPES } from './eligibility';
import { notifyInvestorUsers } from './notify';
import { decryptTaxId } from './sensitive';
import { signatureView } from './view';

const signSchema = Joi.object({
  password: Joi.string().min(1).max(256).required(),
  typedName: Joi.string().trim().min(2).max(255).required(),
  title: Joi.string().trim().max(120).allow('', null),
  consentAccepted: Joi.boolean().required(),
  consentVersion: Joi.string().max(32).required(),
  intentConfirmed: Joi.boolean().required(),
  documentSha256: Joi.string().trim().lowercase().pattern(/^[a-f0-9]{64}$/).required(),
  closingId: Joi.number().integer().positive(),
});

interface SignBody {
  password: string;
  typedName: string;
  title?: string;
  consentAccepted: boolean;
  consentVersion: string;
  intentConfirmed: boolean;
  documentSha256: string;
  closingId?: number;
}

export interface RequestMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
}

const gpFullName = (user: User) => `${user.firstName} ${user.lastName}`.trim();

function parseSign(body: unknown): SignBody {
  const { error, value } = signSchema.validate(body ?? {}, { abortEarly: false, stripUnknown: true });
  if (error) throw new AppError(error.details.map((d) => d.message.replace(/"/g, '')).join('; '), 400);
  return value;
}

const toEvidence = (s: SubscriptionSignature): SignatureEvidence => ({
  provider: s.provider,
  role: s.role,
  signerUserId: s.signerUserId,
  signerName: s.signerName,
  signerEmail: s.signerEmail ?? null,
  signerTitle: s.signerTitle ?? null,
  signedAt: new Date(s.signedAt),
  ipAddress: s.ipAddress ?? null,
  userAgent: s.userAgent ?? null,
  documentSha256: s.documentSha256,
  dataHash: s.dataHash,
  consentVersion: s.consentVersion,
  consentTextSha256: s.consentTextSha256,
  intentConfirmed: s.intentConfirmed,
  reauthenticated: s.reauthenticated,
});

async function validSignatures(appId: number, transaction?: any) {
  return SubscriptionSignature.findAll({ where: { applicationId: appId, status: 'valid' }, order: [['signedAt', 'ASC']], transaction });
}

/** What a signer needs: the document fingerprint, the disclosure and the name to type. */
export async function getSigningPackage(actor: Actor, id: number) {
  const { app, ref } = await sequelize.transaction(async (transaction) => {
    const row = await loadScopedApplication(actor, id, { transaction, lock: true });
    if (!['approved', 'countersigned'].includes(row.status)) {
      throw new AppError('The agreement is available once the application is approved', 409);
    }
    if (row.status === 'countersigned') return { app: row, ref: row.preparedDocument! };
    const prepared = await ensurePreparedAgreement(row, actor.id);
    if (prepared.fresh) await row.save({ transaction });
    return { app: row, ref: prepared.ref };
  });
  const signatures = await SubscriptionSignature.findAll({ where: { applicationId: app.id }, order: [['signedAt', 'ASC']] });
  const lpValid = signatures.find((s) => s.role === 'lp' && s.status === 'valid');
  const user = await User.findByPk(actor.id);
  return {
    applicationId: app.id,
    status: app.status,
    documentSha256: ref?.sha256 ?? null,
    documentSize: ref?.size ?? null,
    preparedAt: ref?.preparedAt ?? null,
    consent: currentConsent(),
    expectedSignatoryName: actor.isGp ? (user ? gpFullName(user) : null) : app.data?.profile?.signatoryName ?? null,
    signatoryTitle: actor.isGp ? null : app.data?.profile?.signatoryTitle ?? null,
    canSign: !actor.isGp && app.status === 'approved' && !lpValid,
    canCountersign: actor.canAct && app.status === 'approved' && !!lpValid,
    signatures: signatures.map(signatureView),
  };
}

export async function getAgreementPdf(actor: Actor, id: number): Promise<{ bytes: Buffer; filename: string }> {
  const app = await loadScopedApplication(actor, id);
  if (!app.preparedDocument) throw new AppError('Open the signing step to generate the agreement first', 409);
  const bytes = await getStorageFor(app.preparedDocument.storageDriver).getBuffer(app.preparedDocument.storageKey);
  return { bytes, filename: `subscription-agreement-${app.id}.pdf` };
}

/** Loads the stored agreement and checks it still matches the application data. */
async function currentAgreement(app: SubscriptionApplication) {
  const ref = app.preparedDocument;
  if (!ref || ref.dataHash !== app.dataHash) {
    throw new AppError('The agreement changed since it was prepared; reopen the signing step', 409);
  }
  const bytes = await getStorageFor(ref.storageDriver).getBuffer(ref.storageKey);
  if (sha256Hex(bytes) !== ref.sha256) throw new AppError('Stored agreement does not match its fingerprint', 500);
  return { ref, bytes };
}

async function reauthenticator(userId: number) {
  const user = await User.findByPk(userId);
  if (!user || !user.isActive) throw new AppError('User not found', 401);
  return { user, check: (password: string) => () => user.validatePassword(password) };
}

export async function signAsInvestor(actor: Actor, id: number, body: unknown, meta: RequestMeta) {
  const input = parseSign(body);
  const signature = await sequelize.transaction(async (transaction) => {
    const app = await loadScopedApplication(actor, id, { transaction, lock: true });
    requireLpOwner(actor, app);
    if (app.status !== 'approved') throw new AppError(`The agreement can be signed once approved (now ${app.status})`, 409);
    if ((await validSignatures(app.id, transaction)).some((s) => s.role === 'lp')) {
      throw new AppError('The agreement is already signed', 409);
    }
    const { bytes } = await currentAgreement(app);
    const { user, check } = await reauthenticator(actor.id);
    const evidence = await getSignatureProvider().captureSignature({
      role: 'lp',
      signer: { userId: user.id, email: user.email, title: app.data?.profile?.signatoryTitle || null },
      document: bytes,
      presentedDocumentSha256: input.documentSha256,
      dataHash: app.dataHash || '',
      expectedName: app.data?.profile?.signatoryName || '',
      typedName: input.typedName,
      consentAccepted: input.consentAccepted,
      consentVersion: input.consentVersion,
      intentConfirmed: input.intentConfirmed,
      reauthenticate: check(input.password),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    return SubscriptionSignature.create({ applicationId: app.id, ...evidence }, { transaction });
  });
  return signatureView(signature);
}

/**
 * GP countersignature: verifies the investor signature still covers the current data and
 * document, records the GP signature, creates the commitment through the existing path (at most
 * once), appends the signature certificate, stores the executed agreement and files it as an
 * investor document. A repeat call after success returns the same result.
 */
export async function countersign(actor: Actor, id: number, body: unknown, meta: RequestMeta) {
  requireGpAction(actor);
  const input = parseSign(body);
  const outcome = await sequelize.transaction(async (transaction) => {
    const app = await loadScopedApplication(actor, id, { transaction, lock: true });
    if (app.status === 'countersigned') return { app, alreadyCountersigned: true };
    if (app.status !== 'approved') throw new AppError(`Only approved applications can be countersigned (now ${app.status})`, 409);
    const { ref, bytes } = await currentAgreement(app);
    const lp = (await validSignatures(app.id, transaction)).find((s) => s.role === 'lp');
    if (!lp || lp.dataHash !== app.dataHash || lp.documentSha256 !== ref.sha256) {
      throw new AppError('The investor has not signed the current version of the agreement', 409);
    }
    const { user, check } = await reauthenticator(actor.id);
    const gpEvidence = await getSignatureProvider().captureSignature({
      role: 'gp',
      signer: { userId: user.id, email: user.email, title: input.title || null },
      document: bytes,
      presentedDocumentSha256: input.documentSha256,
      dataHash: app.dataHash || '',
      expectedName: gpFullName(user),
      typedName: input.typedName,
      consentAccepted: input.consentAccepted,
      consentVersion: input.consentVersion,
      intentConfirmed: input.intentConfirmed,
      reauthenticate: check(input.password),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    const { commitment } = await ensureCommitmentForApplication(app, { id: user.id, role: user.role }, { closingId: input.closingId });

    const fund = await Fund.findByPk(app.fundId, { transaction });
    const executed = await getSignatureProvider().finalize(bytes, [toEvidence(lp), gpEvidence], {
      applicationId: app.id,
      fundName: fund?.name || `Fund #${app.fundId}`,
      investorName: app.data?.profile?.legalName || `Investor #${app.investorEntityId}`,
      agreementSha256: ref.sha256,
    });
    const executedHash = sha256Hex(executed);
    const storage = getStorage();
    const key = `subscriptions/${app.id}/${crypto.randomUUID()}-executed.pdf`;
    await storage.put(key, executed, { contentType: 'application/pdf' });

    try {
      await SubscriptionSignature.create({ applicationId: app.id, ...gpEvidence }, { transaction });
      const documentId = crypto.randomUUID();
      const filename = `Executed subscription agreement - ${fund?.code || app.fundId} - #${app.id}.pdf`;
      // Shared with the investor exactly like other investor documents (accessLevel public + entity
      // scoping in DocumentService); GP staff see it in the document list.
      await DocumentModel.create({
        id: documentId,
        fileName: filename,
        originalName: filename,
        category: 'legal',
        entityType: 'investor',
        entityId: app.investorEntityId,
        fileSize: executed.length,
        mimeType: 'application/pdf',
        storagePath: `${storage.name}:${key}`,
        storageDriver: storage.name,
        storageKey: key,
        accessLevel: 'public',
        uploadedBy: actor.id,
        status: 'approved',
        version: 1,
        requiresApproval: false,
        tags: ['subscription', 'executed_agreement'],
        metadata: {
          type: 'pdf',
          storageProvider: storage.name,
          checksum: executedHash,
          uploadDate: new Date().toISOString(),
          auditTrail: [{ action: 'document_uploaded', performedBy: actor.id, timestamp: new Date(), details: { source: 'subscription_countersign', applicationId: app.id } }],
          userMetadata: { subscriptionApplicationId: app.id, commitmentId: commitment.id, executedSha256: executedHash },
        },
      } as any, { transaction });

      app.executedDocumentId = documentId;
      app.executedDocumentHash = executedHash;
      app.executedStorageDriver = storage.name;
      app.executedStorageKey = key;
      app.commitmentId = commitment.id;
      app.countersignedAt = gpEvidence.signedAt;
      transition(app, 'countersigned', actor.id, `Countersigned; commitment #${commitment.id}`);
      app.updatedBy = actor.id;
      await app.save({ transaction });
      await syncInvestorEntity(app, transaction);
    } catch (err) {
      await storage.delete(key).catch(() => undefined);
      throw err;
    }
    return { app, alreadyCountersigned: false };
  });
  const fund = await Fund.findByPk(outcome.app.fundId, { attributes: ['id', 'name'] });
  if (!outcome.alreadyCountersigned) {
    await notifyInvestorUsers(outcome.app, 'countersigned', actor.id, fund?.name || 'the fund');
  }
  return {
    applicationId: outcome.app.id,
    status: outcome.app.status,
    alreadyCountersigned: outcome.alreadyCountersigned,
    commitmentId: outcome.app.commitmentId,
    executedDocumentId: outcome.app.executedDocumentId,
    executedDocumentHash: outcome.app.executedDocumentHash,
  };
}

/** On execution the investor record takes the verified application data. */
async function syncInvestorEntity(app: SubscriptionApplication, transaction: any): Promise<void> {
  const investor = await InvestorEntity.findByPk(app.investorEntityId, { transaction });
  if (!investor) return;
  const d = app.data || {};
  const p = d.profile || {};
  const typeKey = p.investorType as keyof typeof INVESTOR_TYPES;
  if (p.legalName) investor.legalName = p.legalName;
  if (INVESTOR_TYPES[typeKey]) {
    investor.type = INVESTOR_TYPES[typeKey].entityType;
    investor.entityType = typeKey;
  }
  if (p.jurisdiction) investor.domicile = p.jurisdiction;
  if (p.address) {
    investor.address = [p.address.line1, p.address.line2].filter(Boolean).join(', ');
    investor.city = p.address.city;
    investor.state = p.address.state || undefined;
    investor.postalCode = p.address.postalCode;
    investor.country = p.address.country;
  }
  if (!investor.primaryEmail && p.email) investor.primaryEmail = p.email;
  investor.taxResidence = d.tax?.usPerson ? 'US' : d.tax?.countryOfTaxResidence || investor.taxResidence;
  investor.accreditedInvestor = Boolean(d.eligibility?.accredited);
  investor.qualifiedPurchaser = Boolean(d.eligibility?.qualifiedPurchaser);
  const taxId = decryptTaxId(app.taxIdEncrypted);
  if (taxId) investor.taxId = taxId; // InvestorEntity encrypts taxId itself.
  await investor.save({ transaction });
}

export async function openExecutedDocument(actor: Actor, id: number): Promise<{ bytes: Buffer; filename: string }> {
  const app = await loadScopedApplication(actor, id);
  if (app.status !== 'countersigned' || !app.executedStorageKey) throw new AppError('The agreement has not been executed yet', 404);
  const bytes = await getStorageFor(app.executedStorageDriver as any).getBuffer(app.executedStorageKey);
  return { bytes, filename: `executed-subscription-agreement-${app.id}.pdf` };
}

/** Re-hashes the stored executed document and the signed agreement it starts with. */
export async function verifyExecutedDocument(actor: Actor, id: number) {
  const app = await loadScopedApplication(actor, id);
  if (app.status !== 'countersigned' || !app.executedStorageKey) throw new AppError('The agreement has not been executed yet', 404);
  const bytes = await getStorageFor(app.executedStorageDriver as any).getBuffer(app.executedStorageKey);
  const computed = sha256Hex(bytes);
  const signatures = await SubscriptionSignature.findAll({ where: { applicationId: app.id, status: 'valid' }, order: [['signedAt', 'ASC']] });
  const agreementSize = app.preparedDocument?.size ?? 0;
  const agreementHash = agreementSize ? sha256Hex(bytes.subarray(0, agreementSize)) : null;
  const signedHash = app.preparedDocument?.sha256 ?? null;
  const structure = checkLastXref(bytes);
  const match = computed === app.executedDocumentHash;
  if (!match) logger.warn(`Subscription ${app.id}: executed document hash mismatch (stored ${app.executedDocumentHash}, computed ${computed})`);
  return {
    applicationId: app.id,
    match,
    storedSha256: app.executedDocumentHash,
    computedSha256: computed,
    agreementSha256: signedHash,
    agreementPrefixMatches: agreementHash !== null && agreementHash === signedHash,
    signaturesCoverAgreement: signatures.length >= 2 && signatures.every((s) => s.documentSha256 === signedHash),
    pdfStructureOk: structure.ok,
    size: bytes.length,
    verifiedAt: new Date().toISOString(),
    signatures: signatures.map(signatureView),
  };
}
