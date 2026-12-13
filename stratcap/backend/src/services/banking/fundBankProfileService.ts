import { Transaction } from 'sequelize';
import { AppError } from '../../middleware/errorHandler';
import Fund from '../../models/Fund';
import FundBankProfile, { FundBankProfileSecrets } from '../../models/FundBankProfile';
import { decryptJson, encryptJson } from './bankDetails';
import { checkIban, isCountryCode, isValidAbaRouting, isValidAccountNumber, isValidBic, maskValue, nachaText } from './validators';

const SECRET_FIELDS: (keyof FundBankProfileSecrets)[] = [
  'companyIdentification',
  'immediateOrigin',
  'odfiRoutingNumber',
  'odfiAccountNumber',
  'debtorIban',
  'debtorAccountNumber',
];

const str = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  const t = String(v).trim();
  return t === '' ? null : t;
};

export function serializeProfile(profile: FundBankProfile) {
  return {
    id: profile.id,
    fundId: profile.fundId,
    companyName: profile.companyName,
    originatorName: profile.originatorName,
    odfiBankName: profile.odfiBankName ?? null,
    companyEntryDescription: profile.companyEntryDescription,
    nachaOffsetEntry: profile.nachaOffsetEntry,
    debtorName: profile.debtorName ?? null,
    debtorBic: profile.debtorBic ?? null,
    debtorCountry: profile.debtorCountry ?? null,
    masked: profile.masks ?? {},
    updatedBy: profile.updatedBy ?? null,
    updatedAt: profile.updatedAt,
  };
}

export function profileSecrets(profile: Pick<FundBankProfile, 'secretsEncrypted'>): FundBankProfileSecrets {
  return decryptJson<FundBankProfileSecrets>(profile.secretsEncrypted) ?? {};
}

export async function listProfiles() {
  const rows = await FundBankProfile.findAll({ order: [['fundId', 'ASC']] });
  return rows.map(serializeProfile);
}

export async function getProfile(fundId: number, transaction?: Transaction): Promise<FundBankProfile | null> {
  return FundBankProfile.findOne({ where: { fundId }, transaction });
}

/**
 * Create or update. Sensitive fields left out of the body keep their stored value, so an admin
 * can change a name without re-entering account numbers they are never shown.
 */
export async function upsertProfile(fundId: number, body: Record<string, unknown>, userId: number) {
  const fund = await Fund.findByPk(fundId);
  if (!fund) throw new AppError('Fund not found', 404);
  const existing = await getProfile(fundId);
  const secrets: FundBankProfileSecrets = existing ? profileSecrets(existing) : {};
  for (const field of SECRET_FIELDS) {
    if (field in body) secrets[field] = str(body[field])?.replace(/\s+/g, field === 'immediateOrigin' ? ' ' : '') ?? null;
  }
  if (secrets.debtorIban) {
    const check = checkIban(secrets.debtorIban);
    if (!check.valid) throw new AppError(`debtorIban: ${check.reason}`, 400);
    secrets.debtorIban = check.iban;
  }

  const pick = (key: string, fallback: string | null | undefined) => (key in body ? str(body[key]) : fallback ?? null);
  const companyName = pick('companyName', existing?.companyName);
  const originatorName = pick('originatorName', existing?.originatorName);
  const odfiBankName = pick('odfiBankName', existing?.odfiBankName);
  const companyEntryDescription = pick('companyEntryDescription', existing?.companyEntryDescription) ?? 'DISTRIB';
  const debtorName = pick('debtorName', existing?.debtorName);
  const debtorBic = pick('debtorBic', existing?.debtorBic)?.toUpperCase() ?? null;
  const debtorCountry = pick('debtorCountry', existing?.debtorCountry)?.toUpperCase() ?? null;
  const nachaOffsetEntry = 'nachaOffsetEntry' in body ? body.nachaOffsetEntry === true || body.nachaOffsetEntry === 'true' : existing?.nachaOffsetEntry ?? false;

  const errors: string[] = [];
  if (!companyName || nachaText(companyName).length === 0 || companyName.length > 16) errors.push('companyName is required (max 16 characters, NACHA company name)');
  if (!originatorName || originatorName.length > 70) errors.push('originatorName is required (max 70 characters)');
  if (odfiBankName && odfiBankName.length > 23) errors.push('odfiBankName max 23 characters');
  if (companyEntryDescription.length > 10) errors.push('companyEntryDescription max 10 characters');
  if (debtorName && debtorName.length > 70) errors.push('debtorName max 70 characters');
  if (debtorBic && !isValidBic(debtorBic)) errors.push('debtorBic is not a valid BIC');
  if (debtorCountry && !isCountryCode(debtorCountry)) errors.push('debtorCountry must be an ISO country code');
  if (secrets.odfiRoutingNumber && !isValidAbaRouting(secrets.odfiRoutingNumber)) errors.push('odfiRoutingNumber is not a valid ABA routing number');
  if (secrets.odfiAccountNumber && !isValidAccountNumber(secrets.odfiAccountNumber, 17)) errors.push('odfiAccountNumber must be 4-17 letters/digits');
  if (secrets.debtorAccountNumber && !isValidAccountNumber(secrets.debtorAccountNumber, 34)) errors.push('debtorAccountNumber must be 4-34 letters/digits');
  if (secrets.companyIdentification && !/^[A-Za-z0-9 ]{1,10}$/.test(secrets.companyIdentification)) errors.push('companyIdentification must be at most 10 letters/digits');
  if (secrets.immediateOrigin && !/^(\d{9}|[0-9A-Za-z ]{10})$/.test(secrets.immediateOrigin)) errors.push('immediateOrigin must be 9 digits or 10 characters');
  if (nachaOffsetEntry && !secrets.odfiAccountNumber) errors.push('nachaOffsetEntry needs odfiAccountNumber');
  if (errors.length) throw new AppError(`Invalid fund bank profile: ${errors.join('; ')}`, 400);

  const masks = Object.fromEntries(SECRET_FIELDS.map((f) => [f, maskValue(secrets[f] ?? null)]));
  const values = {
    fundId,
    companyName: companyName!,
    originatorName: originatorName!,
    odfiBankName,
    companyEntryDescription,
    nachaOffsetEntry,
    debtorName,
    debtorBic,
    debtorCountry,
    secretsEncrypted: encryptJson(secrets),
    masks,
    updatedBy: userId,
  };
  const saved = existing ? await existing.update(values) : await FundBankProfile.create(values);
  return serializeProfile(saved);
}

/** Missing pieces for a given file format (empty array = ready). */
export function profileGaps(profile: FundBankProfile | null, format: 'nacha' | 'pain001'): string[] {
  if (!profile) return ['No fund bank profile is configured for this fund'];
  const s = profileSecrets(profile);
  const gaps: string[] = [];
  if (format === 'nacha') {
    if (!s.odfiRoutingNumber) gaps.push('odfiRoutingNumber');
    if (!s.companyIdentification) gaps.push('companyIdentification');
    if (!s.immediateOrigin) gaps.push('immediateOrigin');
    if (!profile.odfiBankName) gaps.push('odfiBankName');
  } else {
    if (!profile.debtorName && !profile.originatorName) gaps.push('debtorName');
    if (!s.debtorIban && !s.debtorAccountNumber) gaps.push('debtorIban or debtorAccountNumber');
  }
  return gaps;
}
