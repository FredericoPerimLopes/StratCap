import Fund from '../../models/Fund';
import InvestorEntity from '../../models/InvestorEntity';
import SubscriptionApplication from '../../models/SubscriptionApplication';
import SubscriptionSignature from '../../models/SubscriptionSignature';
import { Actor } from './access';
import { CapacityContext, loadCapacityContext } from './amounts';
import { fundInvestorRequirement, REQUIREMENT_LABEL } from './eligibility';
import { KYC_ITEMS, kycOutstanding } from './kyc';
import { completenessErrors, requiredDocumentTypes, SECTIONS } from './sections';
import { maskedData } from './sensitive';
import { LP_EDITABLE_STATUSES, TRANSITIONS } from './stateMachine';

export function signatureView(s: SubscriptionSignature) {
  return {
    id: s.id,
    role: s.role,
    provider: s.provider,
    signerUserId: s.signerUserId,
    signerName: s.signerName,
    signerTitle: s.signerTitle ?? null,
    signedAt: s.signedAt,
    ipAddress: s.ipAddress ?? null,
    userAgent: s.userAgent ?? null,
    documentSha256: s.documentSha256,
    dataHash: s.dataHash,
    consentVersion: s.consentVersion,
    status: s.status,
    invalidatedAt: s.invalidatedAt ?? null,
    invalidatedReason: s.invalidatedReason ?? null,
  };
}

/** Steps still missing or failing submission rules, per section. */
export function missingSections(app: SubscriptionApplication): Record<string, string[]> {
  const data = app.data || {};
  const investorType = data.profile?.investorType;
  const out: Record<string, string[]> = {};
  for (const section of SECTIONS) {
    const errs = completenessErrors(section, data[section], { investorType, hasTaxId: Boolean(app.taxIdEncrypted) });
    if (errs.length) out[section] = errs;
  }
  const have = new Set((app.documents || []).map((d) => d.docType));
  const docs = requiredDocumentTypes(investorType).filter((t) => !have.has(t));
  if (docs.length) out.documents = docs.map((t) => `Upload ${t.replace(/_/g, ' ')}`);
  return out;
}

export function allowedActions(app: SubscriptionApplication, actor: Actor, signatures: SubscriptionSignature[]): string[] {
  const lpSigned = signatures.some((s) => s.role === 'lp' && s.status === 'valid');
  const actions: string[] = [];
  const can = (to: string) => (TRANSITIONS[app.status] as readonly string[]).includes(to);
  if (!actor.isGp) {
    if ((LP_EDITABLE_STATUSES as readonly string[]).includes(app.status)) actions.push('edit', 'upload');
    if (can('submitted')) actions.push('submit');
    if (can('withdrawn')) actions.push('withdraw');
    if (app.status === 'approved' && !lpSigned) actions.push('sign');
    return actions;
  }
  if (!actor.canAct) return actions;
  if (can('under_review')) actions.push('start_review');
  if (['submitted', 'under_review', 'approved', 'changes_requested'].includes(app.status)) actions.push('comment');
  if (['submitted', 'under_review', 'approved'].includes(app.status)) actions.push('kyc');
  if (app.status === 'under_review' || app.status === 'approved') actions.push('allocate');
  if (can('changes_requested')) actions.push('request_changes');
  if (can('approved')) actions.push('approve');
  if (can('rejected')) actions.push('reject');
  if (can('withdrawn')) actions.push('withdraw');
  if (app.status === 'approved' && lpSigned) actions.push('countersign');
  return actions;
}

export function offeringView(fund: Fund | null, ctx: CapacityContext | null) {
  if (!fund) return null;
  const requirement = fundInvestorRequirement((fund as any).settings);
  return {
    fundId: fund.id,
    fundName: fund.name,
    fundCode: fund.code,
    currency: fund.currency,
    investorRequirement: requirement,
    investorRequirementLabel: REQUIREMENT_LABEL[requirement],
    minimumCommitment: ctx?.fundMinimum ?? null,
    hardCap: ctx?.hardCap ?? null,
    committed: ctx?.committed ?? null,
    shareClasses: ctx?.classes ?? [],
  };
}

export async function applicationView(app: SubscriptionApplication, actor: Actor, options: { detail?: boolean } = {}) {
  const [fund, investor, signatures] = await Promise.all([
    Fund.findByPk(app.fundId),
    InvestorEntity.findByPk(app.investorEntityId, { attributes: ['id', 'name', 'legalName', 'type', 'kycStatus', 'amlStatus'] }),
    SubscriptionSignature.findAll({ where: { applicationId: app.id }, order: [['signedAt', 'ASC'], ['id', 'ASC']] }),
  ]);
  const base = {
    id: app.id,
    status: app.status,
    fundId: app.fundId,
    fund: fund ? { id: fund.id, name: fund.name, code: fund.code, currency: fund.currency } : null,
    investorEntityId: app.investorEntityId,
    investor: investor ? { id: investor.id, name: investor.name, legalName: investor.legalName, kycStatus: investor.kycStatus, amlStatus: investor.amlStatus } : null,
    investorType: app.data?.profile?.investorType ?? null,
    investorClassId: app.investorClassId ?? null,
    requestedAmount: app.requestedAmount ?? null,
    currency: app.currency ?? fund?.currency ?? null,
    invitedEmail: actor.isGp ? app.invitedEmail ?? null : undefined,
    submittedAt: app.submittedAt ?? null,
    approvedAt: app.approvedAt ?? null,
    countersignedAt: app.countersignedAt ?? null,
    rejectionReason: app.rejectionReason ?? null,
    expiresAt: app.expiresAt ?? null,
    commitmentId: app.commitmentId ?? null,
    executedDocumentId: app.executedDocumentId ?? null,
    executedDocumentHash: app.executedDocumentHash ?? null,
    lpSigned: signatures.some((s) => s.role === 'lp' && s.status === 'valid'),
    gpSigned: signatures.some((s) => s.role === 'gp' && s.status === 'valid'),
    openComments: (app.sectionComments || []).filter((c) => !c.resolved).length,
    allowedActions: allowedActions(app, actor, signatures),
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
  };
  if (!options.detail) return base;
  const ctx = fund ? await loadCapacityContext(fund.id, app.investorClassId) : null;
  return {
    ...base,
    data: maskedData(app),
    documents: app.documents || [],
    requiredDocuments: requiredDocumentTypes(app.data?.profile?.investorType),
    missing: missingSections(app),
    sectionComments: app.sectionComments || [],
    statusHistory: app.statusHistory || [],
    signatures: signatures.map(signatureView),
    dataHash: app.dataHash ?? null,
    offering: offeringView(fund, ctx),
    ...(actor.isGp
      ? { kycChecklist: app.kycChecklist || {}, kycItems: KYC_ITEMS, kycOutstanding: kycOutstanding(app) }
      : {}),
  };
}
