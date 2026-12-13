/**
 * Bank identifier validation and bank-file text sanitising. Pure functions, no I/O.
 */

/** IBAN length per country (SWIFT IBAN registry). */
export const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27, BR: 29, BY: 28,
  CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18,
  FK: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22,
  IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20,
  LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MN: 20, MR: 27, MT: 31, MU: 30, NI: 28, NL: 18,
  NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, RU: 33, SA: 24, SC: 31,
  SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29,
  VA: 22, VG: 24, XK: 20, YE: 30,
};

/** Countries whose IBANs can receive SEPA credit transfers (EU/EEA plus CH, GB, MC, SM, VA, AD, GI). */
export const SEPA_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IS', 'IE', 'IT', 'LV',
  'LI', 'LT', 'LU', 'MT', 'MC', 'NL', 'NO', 'PL', 'PT', 'RO', 'SM', 'SK', 'SI', 'ES', 'SE', 'CH', 'GB',
  'VA', 'AD', 'GI',
]);

/** ISO 3166-1 alpha-2 (plus XK, used by banks for Kosovo). */
const ISO_COUNTRIES = new Set((
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
  + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR '
  + 'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP '
  + 'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT '
  + 'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW '
  + 'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG '
  + 'UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'
).split(' '));

export const isCountryCode = (value: unknown): boolean =>
  typeof value === 'string' && ISO_COUNTRIES.has(value.toUpperCase());

export const isCurrencyCode = (value: unknown): boolean => typeof value === 'string' && /^[A-Z]{3}$/.test(value);

const ABA_PREFIX = /^(0[1-9]|1[0-2]|2[1-9]|3[0-2]|6[1-9]|7[0-2]|80)/;

/** US ABA routing number: 9 digits, Federal Reserve prefix, 3-7-1 weighted checksum. */
export function isValidAbaRouting(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{9}$/.test(value) || !ABA_PREFIX.test(value)) return false;
  const d = value.split('').map(Number);
  const sum = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8]);
  return sum % 10 === 0;
}

/** The ninth digit of an ABA number, computed from its first eight. */
export function abaCheckDigit(first8: string): number {
  const d = first8.split('').map(Number);
  const sum = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5]);
  return (10 - (sum % 10)) % 10;
}

export const normalizeIban = (value: string): string => value.replace(/\s+/g, '').toUpperCase();

/** Mod-97 over the rearranged IBAN, computed in chunks (no big integers). */
function ibanMod97(iban: string): number {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    const digits = code >= 65 && code <= 90 ? String(code - 55) : ch;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder;
}

export type IbanCheck = { valid: true; iban: string; country: string } | { valid: false; reason: string };

export function checkIban(value: unknown): IbanCheck {
  if (typeof value !== 'string') return { valid: false, reason: 'IBAN is required' };
  const iban = normalizeIban(value);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(iban)) return { valid: false, reason: 'IBAN has invalid characters' };
  const country = iban.slice(0, 2);
  const expected = IBAN_LENGTHS[country];
  if (!expected) return { valid: false, reason: `IBAN country ${country} is not supported` };
  if (iban.length !== expected) return { valid: false, reason: `IBAN for ${country} must be ${expected} characters` };
  if (ibanMod97(iban) !== 1) return { valid: false, reason: 'IBAN check digits are wrong' };
  return { valid: true, iban, country };
}

export const isValidIban = (value: unknown): boolean => checkIban(value).valid;

/** ISO 9362 BIC: 4-letter institution, ISO country, 2-char location ('0' second char = test BIC), optional branch. */
export function isValidBic(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const bic = value.trim().toUpperCase();
  const match = /^([A-Z]{4})([A-Z]{2})([A-Z0-9]{2})([A-Z0-9]{3})?$/.exec(bic);
  if (!match) return false;
  if (!ISO_COUNTRIES.has(match[2])) return false;
  // Location code 'x0' marks a test & training BIC, never valid for live payments.
  return match[3][1] !== '0';
}

/** Domestic account number as carried in a NACHA DFI account field (max 17) or a pain.001 Othr/Id. */
export function isValidAccountNumber(value: unknown, maxLength = 17): boolean {
  return typeof value === 'string' && new RegExp(`^[A-Za-z0-9-]{4,${maxLength}}$`).test(value);
}

const TRANSLITERATE: Record<string, string> = {
  ß: 'ss', ẞ: 'SS', æ: 'ae', Æ: 'AE', ø: 'o', Ø: 'O', œ: 'oe', Œ: 'OE', đ: 'd', Đ: 'D', ł: 'l', Ł: 'L',
  þ: 'th', Þ: 'TH', ð: 'd', Ð: 'D', ı: 'i',
};

/** Strip accents and map common non-decomposable letters to ASCII. */
export function toAscii(value: unknown): string {
  return String(value ?? '')
    .replace(/[ßẞæÆøØœŒđĐłŁþÞðÐı]/g, (ch) => TRANSLITERATE[ch] ?? ch)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

/** NACHA alphameric field: upper case, conservative character set, space-padded / truncated by the caller. */
export function nachaText(value: unknown): string {
  return toAscii(value)
    .toUpperCase()
    .replace(/[^A-Z0-9 &,.'\-/()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * SEPA restricted Latin character set (EPC217-08): a-z A-Z 0-9 / - ? : ( ) . , ' + and space.
 * '&' becomes '+', anything else outside the set becomes a space.
 */
export function sepaText(value: unknown, maxLength: number): string {
  return toAscii(value)
    .replace(/&/g, '+')
    .replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim();
}

/** SEPA identifiers must not start or end with '/' nor contain '//'. */
export function sepaIdentifier(value: unknown, maxLength = 35): string {
  let id = sepaText(value, maxLength).replace(/ /g, '');
  id = id.replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
  return id.slice(0, maxLength);
}

export const last4 = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const compact = value.replace(/\s+/g, '');
  return compact.length <= 4 ? compact : compact.slice(-4);
};

export const maskValue = (value: string | null | undefined): string | null => {
  const tail = last4(value);
  return tail ? `****${tail}` : null;
};
