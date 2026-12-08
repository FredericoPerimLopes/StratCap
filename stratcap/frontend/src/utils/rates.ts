import { Decimal } from 'decimal.js';

// Accepts numbers too: form libraries hand back type="number" inputs as numbers.
export function percentToFraction(input: string | number): string {
  try {
    const value = new Decimal(String(input).trim());
    return value.isFinite() ? value.div(100).toFixed() : String(input);
  } catch {
    return String(input);
  }
}

export function fractionToPercent(input: string | number): string {
  try {
    const value = new Decimal(String(input).trim());
    return value.isFinite() ? value.times(100).toFixed() : String(input);
  } catch {
    return String(input);
  }
}
