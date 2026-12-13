import { Decimal } from 'decimal.js';
import type ExternalAccountMapping from '../../models/ExternalAccountMapping';
import { AccountingExportError, AccountingFileConnector, ExportEntry, ExportLine } from './types';

export interface SourceLine {
  lineNumber: number;
  glAccountId: number;
  glAccountNumber: string;
  glAccountName: string;
  debitAmount: string;
  creditAmount: string;
  functionalDebitAmount?: string | null;
  functionalCreditAmount?: string | null;
  description?: string | null;
}

export interface SourceEntry {
  id: number;
  entryNumber: string;
  entryDate: string | Date;
  description: string;
  reference?: string | null;
  status: 'posted' | 'reversed';
  currency?: string | null;
  functionalCurrency?: string | null;
  exchangeRate?: string | null;
  reversalOfEntryNumber?: string | null;
  lines: SourceLine[];
}

const to2 = (v: Decimal.Value) => new Decimal(v || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/**
 * GL lines carry 4 decimals; import files take 2. Round each line, then move any rounding residue
 * onto the largest line of each side so that side's total equals its exact total rounded to cents.
 */
export function roundBalanced(sides: Array<{ debit: Decimal.Value; credit: Decimal.Value }>, label: string): { rows: Array<{ debit: Decimal; credit: Decimal }>; adjustment: Decimal } {
  const nets = sides.map((s) => new Decimal(s.debit || 0).minus(s.credit || 0));
  if (!nets.reduce((sum, n) => sum.plus(n), new Decimal(0)).toDecimalPlaces(2).isZero()) {
    throw new AccountingExportError(`${label} does not balance`, 422);
  }
  const rows = nets.map((net) => (net.gte(0) ? { debit: to2(net), credit: new Decimal(0) } : { debit: new Decimal(0), credit: to2(net.abs()) }));
  let adjustment = new Decimal(0);
  for (const side of ['debit', 'credit'] as const) {
    const exact = to2(nets.filter((n) => (side === 'debit' ? n.gt(0) : n.lt(0))).reduce((sum, n) => sum.plus(n.abs()), new Decimal(0)));
    const rounded = rows.reduce((sum, r) => sum.plus(r[side]), new Decimal(0));
    const diff = exact.minus(rounded);
    if (diff.isZero()) continue;
    if (diff.abs().gt(new Decimal(0.005).times(rows.length).plus(0.0001))) {
      throw new AccountingExportError(`${label} cannot be rounded to cents without moving more than rounding`, 422);
    }
    const target = rows.reduce((best, r) => (r[side].gt(best[side]) ? r : best), rows[0]);
    target[side] = target[side].plus(diff);
    adjustment = adjustment.plus(diff.abs());
  }
  const residue = rows.reduce((sum, r) => sum.plus(r.debit).minus(r.credit), new Decimal(0));
  if (!residue.isZero()) throw new AccountingExportError(`${label} does not balance after rounding (${residue.toFixed(2)})`, 422);
  return { rows, adjustment };
}

export function describeUnmapped(
  entries: SourceEntry[],
  mappings: Map<number, ExternalAccountMapping>,
  connector: AccountingFileConnector,
) {
  const missing = new Map<number, { glAccountId: number; accountNumber: string; accountName: string; problem: string }>();
  for (const e of entries) {
    for (const l of e.lines) {
      if (missing.has(l.glAccountId)) continue;
      const m = mappings.get(l.glAccountId);
      let problem: string | null = null;
      if (!m) problem = 'no mapping';
      else if (connector.requiredMappingFields.includes('externalAccountCode') && !m.externalAccountCode) problem = 'external account code required';
      else if (connector.requiredMappingFields.includes('externalAccountName') && !m.externalAccountName) problem = 'external account name required';
      else if (connector.requiredMappingFields.includes('codeOrName') && !m.externalAccountCode && !m.externalAccountName) problem = 'external account code or name required';
      if (problem) missing.set(l.glAccountId, { glAccountId: l.glAccountId, accountNumber: l.glAccountNumber, accountName: l.glAccountName, problem });
    }
  }
  return Array.from(missing.values()).sort((a, b) => a.accountNumber.localeCompare(b.accountNumber));
}

export function buildExportEntries(
  entries: SourceEntry[],
  mappings: Map<number, ExternalAccountMapping>,
): { entries: ExportEntry[]; warnings: string[] } {
  const warnings: string[] = [];
  const out = entries.map((e) => {
    const label = `Journal entry ${e.entryNumber}`;
    const currency = String(e.currency || 'USD').toUpperCase();
    const functionalCurrency = String(e.functionalCurrency || currency).toUpperCase();
    const rate = new Decimal(e.exchangeRate || 1);
    const sorted = [...e.lines].sort((a, b) => a.lineNumber - b.lineNumber);
    const native = roundBalanced(sorted.map((l) => ({ debit: l.debitAmount, credit: l.creditAmount })), label);
    const functional = roundBalanced(
      sorted.map((l) => ({
        debit: l.functionalDebitAmount ?? new Decimal(l.debitAmount || 0).times(rate),
        credit: l.functionalCreditAmount ?? new Decimal(l.creditAmount || 0).times(rate),
      })),
      `${label} (functional)`,
    );
    if (!native.adjustment.isZero()) warnings.push(`${label}: ${native.adjustment.abs().toFixed(2)} cent rounding placed on its largest line`);
    if (!functional.adjustment.isZero() && currency !== functionalCurrency) {
      warnings.push(`${label}: ${functional.adjustment.abs().toFixed(2)} functional-currency rounding placed on its largest line`);
    }
    const lines: ExportLine[] = sorted.map((l, i) => {
      const m = mappings.get(l.glAccountId);
      return {
        lineNumber: l.lineNumber,
        glAccountId: l.glAccountId,
        glAccountNumber: l.glAccountNumber,
        glAccountName: l.glAccountName,
        externalAccountCode: m?.externalAccountCode ?? null,
        externalAccountName: m?.externalAccountName ?? null,
        taxCode: m?.taxCode ?? null,
        debit: native.rows[i].debit.toFixed(2),
        credit: native.rows[i].credit.toFixed(2),
        functionalDebit: functional.rows[i].debit.toFixed(2),
        functionalCredit: functional.rows[i].credit.toFixed(2),
        description: (l.description || e.description || '').replace(/\s+/g, ' ').trim(),
      };
    }).filter((l) => !(new Decimal(l.debit).isZero() && new Decimal(l.credit).isZero() && new Decimal(l.functionalDebit).isZero() && new Decimal(l.functionalCredit).isZero()));
    const date = e.entryDate instanceof Date ? e.entryDate.toISOString().slice(0, 10) : String(e.entryDate).slice(0, 10);
    return {
      journalEntryId: e.id,
      entryNumber: e.entryNumber,
      docNumber: `SC-JE-${e.id}`,
      date,
      description: (e.reversalOfEntryNumber && !/reversal/i.test(e.description) ? `Reversal of ${e.reversalOfEntryNumber}: ${e.description}` : e.description)
        .replace(/\s+/g, ' ').trim(),
      reference: e.reference ?? null,
      currency,
      functionalCurrency,
      exchangeRate: rate.toFixed(8).replace(/\.?0+$/, '') || '1',
      status: e.status,
      reversalOfEntryNumber: e.reversalOfEntryNumber ?? null,
      lines,
    };
  });
  return { entries: out, warnings };
}

/** Per-entry check on the rows as they will be written: debits equal credits, in the file's currency mode. */
export function assertEntriesBalance(entries: ExportEntry[], mode: 'native' | 'functional'): void {
  for (const e of entries) {
    const d = e.lines.reduce((s, l) => s.plus(mode === 'native' ? l.debit : l.functionalDebit), new Decimal(0));
    const c = e.lines.reduce((s, l) => s.plus(mode === 'native' ? l.credit : l.functionalCredit), new Decimal(0));
    if (!d.equals(c)) throw new AccountingExportError(`Journal entry ${e.entryNumber} would be written unbalanced (${d.toFixed(2)} / ${c.toFixed(2)})`, 500);
  }
}
