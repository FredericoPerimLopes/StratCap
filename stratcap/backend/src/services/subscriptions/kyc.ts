import Joi from 'joi';
import SubscriptionApplication from '../../models/SubscriptionApplication';
import { isEntityType } from './eligibility';

/**
 * Reviewer checklist. Screening items record that a screening was performed, by whom, its result
 * and the case reference in the screening tool; StratCap does not call a screening vendor.
 */
export const KYC_ITEMS = {
  documents_received: { label: 'KYC documents received and reviewed', screening: false, entityOnly: false },
  identity_verified: { label: 'Identity of the investor and its signatory verified', screening: false, entityOnly: false },
  beneficial_owners_verified: { label: 'Beneficial owners and control persons identified and verified', screening: false, entityOnly: true },
  sanctions_screening: { label: 'Sanctions screening performed (investor, signatory, beneficial owners)', screening: true, entityOnly: false },
  pep_screening: { label: 'Politically exposed person (PEP) screening performed', screening: true, entityOnly: false },
  source_of_funds_reviewed: { label: 'Source of funds reviewed', screening: false, entityOnly: false },
} as const;
export type KycItem = keyof typeof KYC_ITEMS;

export const SCREENING_RESULTS = ['clear', 'potential_match_cleared', 'match'] as const;

export const kycUpdateSchema = Joi.object({
  item: Joi.string().valid(...Object.keys(KYC_ITEMS)).required(),
  done: Joi.boolean().required(),
  result: Joi.when('item', {
    is: Joi.valid('sanctions_screening', 'pep_screening'),
    then: Joi.when('done', { is: true, then: Joi.string().valid(...SCREENING_RESULTS).required(), otherwise: Joi.any().strip() }),
    otherwise: Joi.any().strip(),
  }),
  reference: Joi.when('item', {
    is: Joi.valid('sanctions_screening', 'pep_screening'),
    then: Joi.when('done', { is: true, then: Joi.string().trim().min(2).max(255).required(), otherwise: Joi.any().strip() }),
    otherwise: Joi.string().trim().max(255).allow('', null),
  }),
  note: Joi.string().trim().max(2000).allow('', null),
});

export function applicableKycItems(investorType: string | undefined): KycItem[] {
  return (Object.keys(KYC_ITEMS) as KycItem[]).filter((k) => !KYC_ITEMS[k].entityOnly || isEntityType(investorType));
}

/** Items still open, plus any screening that ended in a confirmed match. */
export function kycOutstanding(app: Pick<SubscriptionApplication, 'kycChecklist' | 'data'>): string[] {
  const list = (app.kycChecklist || {}) as Record<string, any>;
  const out: string[] = [];
  for (const item of applicableKycItems(app.data?.profile?.investorType)) {
    const entry = list[item];
    if (!entry?.done) out.push(`${KYC_ITEMS[item].label}: not done`);
    else if (KYC_ITEMS[item].screening && entry.result === 'match') out.push(`${KYC_ITEMS[item].label}: confirmed match`);
  }
  return out;
}
