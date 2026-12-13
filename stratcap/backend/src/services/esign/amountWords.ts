import { Decimal } from 'decimal.js';

const ONES = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = ['', 'thousand', 'million', 'billion', 'trillion', 'quadrillion'];

function underThousand(n: number): string {
  const parts: string[] = [];
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds) parts.push(`${ONES[hundreds]} hundred`);
  if (rest) {
    if (rest < 20) parts.push(ONES[rest]);
    else parts.push(TENS[Math.floor(rest / 10)] + (rest % 10 ? `-${ONES[rest % 10]}` : ''));
  }
  return parts.join(' ');
}

/** Whole number in English words ("one million two hundred fifty thousand"). */
export function integerToWords(value: Decimal | string | number): string {
  let n = new Decimal(value).floor();
  if (n.isNegative()) throw new Error('Negative amounts cannot be written in words');
  if (n.isZero()) return 'zero';
  const groups: number[] = [];
  while (n.gt(0)) {
    groups.push(n.mod(1000).toNumber());
    n = n.divToInt(1000);
  }
  if (groups.length > SCALES.length) throw new Error('Amount too large to write in words');
  const words: string[] = [];
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    if (groups[i]) words.push(underThousand(groups[i]) + (SCALES[i] ? ` ${SCALES[i]}` : ''));
  }
  return words.join(' ');
}

/** "One Million Two Hundred Fifty Thousand and 50/100 US Dollars" style legal wording. */
export function amountInWords(amount: string, currency: string): string {
  const d = new Decimal(amount).toDecimalPlaces(2);
  const cents = d.minus(d.floor()).times(100).toNumber();
  const words = integerToWords(d)
    .split(' ')
    .map((w) => w.split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('-'))
    .join(' ');
  return `${words} and ${String(cents).padStart(2, '0')}/100 ${currency}`;
}
