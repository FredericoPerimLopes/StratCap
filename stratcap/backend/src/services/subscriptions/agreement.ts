import crypto from 'crypto';
import Fund from '../../models/Fund';
import InvestorClass from '../../models/InvestorClass';
import SubscriptionApplication, { PreparedDocumentRef } from '../../models/SubscriptionApplication';
import { AgreementInput, renderSubscriptionAgreementPdf, sha256Hex } from '../esign';
import { getStorage, getStorageFor } from '../storage';
import { ACCREDITED_BASES, basisLabels, fundInvestorRequirement, INVESTOR_TYPES, QUALIFIED_PURCHASER_BASES, REQUIREMENT_LABEL } from './eligibility';
import { REPRESENTATIONS, SOURCES_OF_FUNDS } from './sections';
import { maskTaxId } from './sensitive';

const addressLine = (a: any): string =>
  a ? [a.line1, a.line2, a.city, a.state, a.postalCode, a.country].filter(Boolean).join(', ') : '-';

export function buildAgreementInput(app: SubscriptionApplication, fund: Fund, shareClassName: string | null, now = new Date()): AgreementInput {
  const d = app.data || {};
  const profile = d.profile || {};
  const tax = d.tax || {};
  const eligibility = d.eligibility || {};
  const typeKey = profile.investorType as keyof typeof INVESTOR_TYPES;
  const requirement = fundInvestorRequirement((fund as any).settings);
  const source = d.source_of_funds || {};
  return {
    applicationId: app.id,
    fund: { name: fund.name, code: fund.code, currency: fund.currency || app.currency || 'USD' },
    investor: {
      legalName: profile.legalName || '-',
      investorTypeLabel: INVESTOR_TYPES[typeKey]?.label || String(profile.investorType || '-'),
      jurisdiction: profile.jurisdiction || '-',
      address: addressLine(profile.address),
      email: profile.email || null,
      jointHolderName: profile.jointHolderName || null,
    },
    signatory: { name: profile.signatoryName || '-', title: profile.signatoryTitle || null },
    commitment: { amount: String(app.requestedAmount || '0'), currency: app.currency || fund.currency || 'USD', shareClassName },
    eligibility: {
      requirement: REQUIREMENT_LABEL[requirement],
      accredited: basisLabels(eligibility.accreditedBases, ACCREDITED_BASES),
      qualifiedPurchaser: basisLabels(eligibility.qualifiedPurchaserBases, QUALIFIED_PURCHASER_BASES),
    },
    representations: Object.entries(REPRESENTATIONS).map(([key, label]) => ({ label, accepted: d.representations?.[key] === true })),
    tax: {
      form: tax.form || '-',
      usPerson: Boolean(tax.usPerson),
      classification: tax.taxClassification || null,
      countryOfTaxResidence: tax.countryOfTaxResidence || null,
      taxIdMasked: tax.foreignTinNotIssued && !app.taxIdLast4 ? 'not issued by country of residence' : maskTaxId(app.taxIdLast4, tax.usPerson),
      treatyClaim: tax.treatyCountry ? `${tax.treatyCountry}${tax.treatyArticle ? `, article ${tax.treatyArticle}` : ''}${tax.treatyRate ? `, rate ${tax.treatyRate}` : ''}` : null,
    },
    beneficialOwners: (d.beneficial_owners?.owners || []).map((o: any) => ({
      name: o.name,
      ownershipPercent: String(o.ownershipPercent),
      country: o.country,
      controlPerson: Boolean(o.controlPerson),
    })),
    sourceOfFunds: source.source
      ? `${(SOURCES_OF_FUNDS as readonly string[]).includes(source.source) ? source.source.replace(/_/g, ' ') : source.source}`
        + `${source.originCountry ? ` (${source.originCountry})` : ''}: ${source.description || ''}`
      : '-',
    dataHash: app.dataHash || '',
    generatedAt: now,
  };
}

/**
 * The agreement signers see. Rendered once per data version and stored, so the LP and the GP hash
 * the same bytes; re-rendered only after the data changed.
 */
export async function ensurePreparedAgreement(app: SubscriptionApplication, actorId: number): Promise<{ ref: PreparedDocumentRef; bytes: Buffer; fresh: boolean }> {
  const current = app.preparedDocument;
  if (current && current.dataHash === app.dataHash) {
    const bytes = await getStorageFor(current.storageDriver).getBuffer(current.storageKey);
    return { ref: current, bytes, fresh: false };
  }
  const fund = await Fund.findByPk(app.fundId);
  if (!fund) throw new Error(`Fund ${app.fundId} not found`);
  const cls = app.investorClassId ? await InvestorClass.findByPk(app.investorClassId, { attributes: ['id', 'name', 'code'] }) : null;
  const bytes = await renderSubscriptionAgreementPdf(buildAgreementInput(app, fund, cls ? `${cls.name} (${cls.code})` : null));
  const storage = getStorage();
  const key = `subscriptions/${app.id}/${crypto.randomUUID()}-agreement.pdf`;
  await storage.put(key, bytes, { contentType: 'application/pdf' });
  const ref: PreparedDocumentRef = {
    storageDriver: storage.name,
    storageKey: key,
    sha256: sha256Hex(bytes),
    size: bytes.length,
    dataHash: app.dataHash || '',
    preparedAt: new Date().toISOString(),
    preparedBy: actorId,
  };
  app.preparedDocument = ref;
  return { ref, bytes, fresh: true };
}
