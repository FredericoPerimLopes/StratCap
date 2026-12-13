import { Decimal } from 'decimal.js';

/**
 * Investor types offered in the application, the InvestorEntity.type each maps to, and the
 * accredited-investor (Reg D Rule 501(a)) and qualified-purchaser (ICA 2(a)(51)) bases each may
 * claim. A basis is accepted only when the questionnaire answers meet its threshold.
 */
export const INVESTOR_TYPES = {
  individual: { label: 'Individual', entityType: 'individual', isEntity: false },
  joint: { label: 'Joint account (spouses / spousal equivalents)', entityType: 'individual', isEntity: false },
  trust: { label: 'Trust', entityType: 'trust', isEntity: true },
  corporation: { label: 'Corporation', entityType: 'institution', isEntity: true },
  partnership: { label: 'Partnership', entityType: 'institution', isEntity: true },
  llc: { label: 'Limited liability company', entityType: 'institution', isEntity: true },
  pension: { label: 'Pension / employee benefit plan', entityType: 'institution', isEntity: true },
  endowment: { label: 'Endowment / foundation (501(c)(3))', entityType: 'institution', isEntity: true },
  fund_of_funds: { label: 'Fund of funds', entityType: 'fund', isEntity: true },
} as const;
export type InvestorType = keyof typeof INVESTOR_TYPES;
export const INVESTOR_TYPE_KEYS = Object.keys(INVESTOR_TYPES) as InvestorType[];

export const isEntityType = (t: string | undefined): boolean => !!t && !!(INVESTOR_TYPES as any)[t]?.isEntity;

export interface QuestionnaireAnswers {
  accreditedBases?: string[];
  qualifiedPurchaserBases?: string[];
  /** Natural persons: net worth excluding primary residence. Individual alone or joint. */
  netWorth?: string | number | null;
  /** Individual income in each of the two most recent years. */
  incomeYear1?: string | number | null;
  incomeYear2?: string | number | null;
  jointIncomeYear1?: string | number | null;
  jointIncomeYear2?: string | number | null;
  /** Entities: total assets. */
  totalAssets?: string | number | null;
  /** "Investments" as defined in Rule 2a51-1, owned (and for entities, invested on a discretionary basis). */
  investmentsOwned?: string | number | null;
  /** Entity formed for the specific purpose of acquiring this interest. */
  formedForPurpose?: boolean | null;
  /** Professional licences held in good standing: series7, series65, series82. */
  licenses?: string[];
  /** Attestation that every equity owner is accredited / a qualified purchaser. */
  allOwnersAccredited?: boolean | null;
  allOwnersQualifiedPurchasers?: boolean | null;
  /** Trust directed by a sophisticated person (Rule 506(b)(2)(ii)). */
  sophisticatedTrustee?: boolean | null;
  /** Plan investment decisions made by a bank, insurer or registered adviser fiduciary. */
  fiduciaryDirected?: boolean | null;
  /** Registered investment adviser, bank, broker-dealer or insurance company. */
  regulatedInstitution?: boolean | null;
}

type Predicate = (a: QuestionnaireAnswers) => string | null;

const num = (v: unknown): Decimal | null => {
  if (v === null || v === undefined || v === '') return null;
  try {
    const d = new Decimal(v as Decimal.Value);
    return d.isFinite() ? d : null;
  } catch {
    return null;
  }
};
const atLeast = (field: keyof QuestionnaireAnswers, min: number, label: string): Predicate => (a) => {
  const v = num(a[field]);
  return v && v.gte(min) ? null : `${label} must be at least ${min.toLocaleString('en-US')}`;
};
const all = (...preds: Predicate[]): Predicate => (a) => preds.map((p) => p(a)).find(Boolean) || null;
const notFormedForPurpose: Predicate = (a) =>
  a.formedForPurpose === false ? null : 'Entity must confirm it was not formed for the purpose of this investment';
const isTrue = (field: keyof QuestionnaireAnswers, message: string): Predicate => (a) => (a[field] === true ? null : message);

const INDIVIDUALS: InvestorType[] = ['individual', 'joint'];
const ENTITIES: InvestorType[] = ['corporation', 'partnership', 'llc', 'fund_of_funds'];

interface Basis {
  label: string;
  types: InvestorType[];
  check: Predicate;
}

export const ACCREDITED_BASES: Record<string, Basis> = {
  income_200k: {
    label: 'Individual income over $200,000 in each of the last two years',
    types: ['individual'],
    check: all(atLeast('incomeYear1', 200000, 'Income (year 1)'), atLeast('incomeYear2', 200000, 'Income (year 2)')),
  },
  joint_income_300k: {
    label: 'Joint income with spouse over $300,000 in each of the last two years',
    types: INDIVIDUALS,
    check: all(atLeast('jointIncomeYear1', 300000, 'Joint income (year 1)'), atLeast('jointIncomeYear2', 300000, 'Joint income (year 2)')),
  },
  net_worth_1m: {
    label: 'Net worth over $1,000,000 excluding primary residence',
    types: INDIVIDUALS,
    check: atLeast('netWorth', 1000000, 'Net worth'),
  },
  licensed_professional: {
    label: 'Holder of a Series 7, 65 or 82 licence in good standing',
    types: ['individual'],
    check: (a) => ((a.licenses || []).some((l) => ['series7', 'series65', 'series82'].includes(l))
      ? null : 'A Series 7, 65 or 82 licence is required for this basis'),
  },
  entity_assets_5m: {
    label: 'Entity with total assets over $5,000,000 not formed to make this investment',
    types: [...ENTITIES, 'endowment'],
    check: all(atLeast('totalAssets', 5000000, 'Total assets'), notFormedForPurpose),
  },
  entity_investments_5m: {
    label: 'Entity owning investments over $5,000,000 not formed to make this investment',
    types: [...ENTITIES, 'trust', 'endowment', 'pension'],
    check: all(atLeast('investmentsOwned', 5000000, 'Investments owned'), notFormedForPurpose),
  },
  all_owners_accredited: {
    label: 'Entity in which all equity owners are accredited investors',
    types: [...ENTITIES, 'trust'],
    check: isTrue('allOwnersAccredited', 'Attest that every equity owner is an accredited investor'),
  },
  regulated_institution: {
    label: 'Bank, broker-dealer, insurance company or registered investment adviser',
    types: [...ENTITIES],
    check: isTrue('regulatedInstitution', 'Confirm the entity is a regulated institution'),
  },
  trust_5m_sophisticated: {
    label: 'Trust with assets over $5,000,000 directed by a sophisticated person',
    types: ['trust'],
    check: all(atLeast('totalAssets', 5000000, 'Trust assets'), notFormedForPurpose,
      isTrue('sophisticatedTrustee', 'Confirm the trust is directed by a sophisticated person')),
  },
  plan_assets_5m: {
    label: 'Employee benefit plan with assets over $5,000,000',
    types: ['pension'],
    check: atLeast('totalAssets', 5000000, 'Plan assets'),
  },
  plan_fiduciary_directed: {
    label: 'Plan whose investment decisions are made by a bank, insurer or registered adviser',
    types: ['pension'],
    check: isTrue('fiduciaryDirected', 'Confirm a qualifying plan fiduciary directs the investment'),
  },
};

export const QUALIFIED_PURCHASER_BASES: Record<string, Basis> = {
  natural_person_5m: {
    label: 'Natural person (alone or jointly with spouse) owning $5,000,000 or more in investments',
    types: INDIVIDUALS,
    check: atLeast('investmentsOwned', 5000000, 'Investments owned'),
  },
  family_company_5m: {
    label: 'Family-owned company owning $5,000,000 or more in investments',
    types: ['corporation', 'partnership', 'llc'],
    check: all(atLeast('investmentsOwned', 5000000, 'Investments owned'), notFormedForPurpose),
  },
  entity_investments_25m: {
    label: 'Person investing $25,000,000 or more on a discretionary basis',
    types: [...ENTITIES, 'pension', 'endowment', 'trust'],
    check: all(atLeast('investmentsOwned', 25000000, 'Investments owned'), notFormedForPurpose),
  },
  all_owners_qp: {
    label: 'Entity in which every owner is a qualified purchaser',
    types: [...ENTITIES, 'trust'],
    check: isTrue('allOwnersQualifiedPurchasers', 'Attest that every owner is a qualified purchaser'),
  },
};

export type InvestorRequirement = 'accredited' | 'qualified_purchaser' | 'none';

export const REQUIREMENT_LABEL: Record<InvestorRequirement, string> = {
  accredited: 'Accredited investors (Reg D Rule 506(b))',
  qualified_purchaser: 'Qualified purchasers that are also accredited investors (Section 3(c)(7))',
  none: 'No investor status restriction',
};

/** Fund.settings.investorRequirement, default accredited. */
export function fundInvestorRequirement(fundSettings: unknown): InvestorRequirement {
  const value = (fundSettings as any)?.investorRequirement;
  return value === 'qualified_purchaser' || value === 'none' ? value : 'accredited';
}

export interface EligibilityResult {
  eligible: boolean;
  errors: string[];
  accredited: boolean;
  qualifiedPurchaser: boolean;
}

/**
 * Every claimed basis must apply to the investor type and be supported by the answers; the fund's
 * requirement must then be met by the bases that survive.
 */
export function evaluateEligibility(
  investorType: string | undefined,
  answers: QuestionnaireAnswers | undefined,
  requirement: InvestorRequirement,
): EligibilityResult {
  const errors: string[] = [];
  if (!investorType || !(investorType in INVESTOR_TYPES)) {
    return { eligible: false, errors: ['Select the investor type before the questionnaire'], accredited: false, qualifiedPurchaser: false };
  }
  const type = investorType as InvestorType;
  const a = answers || {};
  const check = (codes: string[] | undefined, table: Record<string, Basis>, kind: string): number => {
    let valid = 0;
    for (const code of Array.from(new Set(codes || []))) {
      const basis = table[code];
      if (!basis) {
        errors.push(`Unknown ${kind} basis "${code}"`);
        continue;
      }
      if (!basis.types.includes(type)) {
        errors.push(`${kind} basis "${basis.label}" does not apply to a ${INVESTOR_TYPES[type].label.toLowerCase()} investor`);
        continue;
      }
      const problem = basis.check(a);
      if (problem) {
        errors.push(`${basis.label}: ${problem}`);
        continue;
      }
      valid += 1;
    }
    return valid;
  };
  const accredited = check(a.accreditedBases, ACCREDITED_BASES, 'Accredited investor') > 0;
  const qualifiedPurchaser = check(a.qualifiedPurchaserBases, QUALIFIED_PURCHASER_BASES, 'Qualified purchaser') > 0;
  if (requirement !== 'none' && !accredited) {
    errors.push('This fund accepts accredited investors only: claim at least one accredited investor basis your answers support');
  }
  if (requirement === 'qualified_purchaser' && !qualifiedPurchaser) {
    errors.push('This fund accepts qualified purchasers only: claim at least one qualified purchaser basis your answers support');
  }
  return { eligible: errors.length === 0, errors, accredited, qualifiedPurchaser };
}

export function basisLabels(codes: string[] | undefined, table: Record<string, Basis>): string[] {
  return (codes || []).map((c) => table[c]?.label).filter(Boolean) as string[];
}

/** Catalogue for the client: which bases each investor type may claim. */
export function eligibilityCatalogue() {
  const view = (table: Record<string, Basis>) =>
    Object.entries(table).map(([code, b]) => ({ code, label: b.label, investorTypes: b.types }));
  return {
    investorTypes: INVESTOR_TYPE_KEYS.map((key) => ({ key, label: INVESTOR_TYPES[key].label, isEntity: INVESTOR_TYPES[key].isEntity })),
    accreditedBases: view(ACCREDITED_BASES),
    qualifiedPurchaserBases: view(QUALIFIED_PURCHASER_BASES),
  };
}
