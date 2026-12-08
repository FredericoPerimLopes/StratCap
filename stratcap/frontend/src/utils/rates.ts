import { Decimal } from 'decimal.js';

export function percentToFraction(input: string): string {
  try {
    const value = new Decimal(input.trim());
    return value.isFinite() ? value.div(100).toFixed() : input;
  } catch {
    return input;
  }
}

export function fractionToPercent(input: string): string {
  try {
    const value = new Decimal(input.trim());
    return value.isFinite() ? value.times(100).toFixed() : input;
  } catch {
    return input;
  }
}
